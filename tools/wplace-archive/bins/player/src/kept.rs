//! The map's picture kept between frames, so a frame redraws only what changed in it.
//!
//! Playback changes about 1% of the view a frame, and often nothing, yet the control bar's
//! playhead moves, so the canvas is drawn anew each frame. Filtering the pyramid for every
//! pixel each time was nine tenths of a frame's GPU time. While the view holds still, only
//! the pixels that filter a sample written since are drawn again.
//!
//! WebGL2's canvas keeps its pixels from frame to frame (`web.rs` asks for it), so `gl.rs`
//! draws those straight onto it, and what egui drew over the map a frame ago. WebGPU's is
//! empty each frame, so `gpu.rs` keeps a texture and copies it to the canvas; but a frame
//! whose view differs from the last one's (a moving camera, a heatmap counting on) draws
//! straight to the canvas, as the copy would only add to its cost. Fading flashes stay
//! partial on both backends by tracking only the stamped slot areas until they fade out.

use wpa_pyramid::PAGE;

use crate::flash::Slot;
use crate::gpu::{Area, View};
use crate::view::Frame;

/// Pixels of the drawing area to redraw: `[left, top, width, height]`.
pub type Patch = [u32; 4];

/// Redraws at most this many parts one by one; more of them redraw the whole picture.
const MAX_PARTS: usize = 256;
/// Extra screen pixels we will shade to merge two nearby dirty patches into one draw call.
const MERGE_OVERHEAD: u64 = 4096;
/// The most pixels one draw covers, about an eighth of a laptop's map. A graphics chip turns to
/// other windows between draws, not within one, so on a slow chip none may take long.
const MAX_DRAW: u32 = 1 << 17;
/// Pixels added around a part, for the GPU's f32 rounding other than this module's f64.
const SLACK: f64 = 1.0;
/// Ticks a flash fades over (`FLASH_TICKS` in `map.wgsl`).
const FLASH_TICKS: f32 = 25.0;
/// Ticks before the flash clock wraps (`FLASH_ROUND` in `map.wgsl`).
const FLASH_ROUND: f32 = 255.0;
/// Extra samples we will cover to merge two active flash areas on the same slot.
const FLASH_MERGE_SAMPLES: usize = 512;

/// How to draw a frame on a canvas that starts empty.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Redraw {
    /// Straight to the canvas.
    Direct,
    /// The whole picture into the texture, then copy it.
    Whole,
    /// These parts of the picture into the texture, then copy it all.
    Parts(Vec<Patch>),
}

#[derive(Default)]
pub struct Kept {
    /// When no pages or overlays draw, both backends can clear the map to this colour.
    pub(crate) clear: Option<[f32; 4]>,
    /// Whether `view` and `table` hold a frame already sent to the GPU.
    has_frame: bool,
    /// What the last frame drew with.
    view: View,
    table: Vec<u32>,
    /// What was written to the page slots since.
    written: Vec<(Slot, Area)>,
    /// Slot areas whose flash stamps were written since [`Kept::set`], and whether any are non-zero.
    pending_flash: Vec<(Slot, Area, bool)>,
    /// Active fading flash areas: `(slot, area, stamp_tick)`.
    flashing: Vec<(Slot, Area, f32)>,
    /// The view is the last frame's.
    still: bool,
    /// The texture, or the canvas, holds the frame, but for `parts`.
    drawn: bool,
    parts: Vec<Patch>,
    /// Where egui draws over the map on the canvas: in this frame, and in the last one drawn.
    covered: [Vec<Patch>; 2],
}

impl Kept {
    /// `area` of the page in `slot` was written.
    pub fn wrote(&mut self, slot: Slot, area: Area) {
        self.written.push((slot, area));
    }

    /// `area` of the flash stamps for `slot` was written; `active` is false when clearing to zero.
    pub fn flashed(&mut self, slot: Slot, area: Area, active: bool) {
        self.pending_flash.push((slot, area, active));
    }

    /// Something every pixel may draw from changed.
    pub fn spoil(&mut self) {
        self.drawn = false;
    }

    /// The next frame to draw is `frame`, with these uniforms. More frames may be set than
    /// are drawn: what each changed adds up until [`Kept::take`]. Returns `(view_changed,
    /// table_changed)` so callers can skip redundant uniform buffer writes.
    pub fn set(&mut self, frame: &Frame, view: &View, table: &[u32]) -> (bool, bool) {
        let view_changed = !self.has_frame || bytemuck::bytes_of(view) != bytemuck::bytes_of(&self.view);
        let table_changed = !self.has_frame || table != self.table.as_slice();
        if view_changed || table_changed {
            self.clear = view.clear_color(table);
        }
        let flash_changed = !self.has_frame || view.flash != self.view.flash;
        let same_base = self.has_frame && (!view_changed || view.eq_except_flash(&self.view));
        let pending_flash = std::mem::take(&mut self.pending_flash);
        self.has_frame = true;
        self.still = same_base && table.len() == self.table.len();
        self.drawn &= self.still;
        if self.drawn {
            let mut dirty = std::mem::take(&mut self.written);
            dirty.extend(pending_flash.iter().map(|(slot, area, _)| (*slot, area.clone())));
            if flash_changed {
                // Mark every active flash area (including ones finishing on this tick, or when
                // flashes turn off) so the final un-flashed pixels are always redrawn.
                dirty.extend(self.flashing.iter().map(|(slot, area, _)| (*slot, area.clone())));
            }
            self.mark(frame, table, &dirty);
            self.parts = coalesce(std::mem::take(&mut self.parts));
            let area: usize = self.parts.iter().map(|&[.., width, height]| width as usize * height as usize).sum();
            let [width, height] = picture_size(frame);
            self.drawn = self.parts.len() <= MAX_PARTS && area < width as usize * height as usize;
        } else {
            self.written.clear();
        }
        if view.flashes() {
            self.flashing.retain(|&(_, _, stamp)| (view.flash - stamp).rem_euclid(FLASH_ROUND) < FLASH_TICKS);
            for (slot, area, active) in pending_flash {
                if active {
                    merge_flash(&mut self.flashing, slot, area, view.flash);
                } else {
                    self.flashing.retain(|(s, a, _)| {
                        *s != slot
                            || a.rows.start < area.rows.start
                            || a.rows.end > area.rows.end
                            || a.columns.start < area.columns.start
                            || a.columns.end > area.columns.end
                    });
                }
            }
        } else {
            self.flashing.clear();
        }
        if view_changed {
            self.view = *view;
        }
        if table_changed {
            table.clone_into(&mut self.table);
        }
        (view_changed, table_changed)
    }

    /// Adds the pixels that draw from `dirty`, or from a page whose table entry is another now.
    fn mark(&mut self, frame: &Frame, table: &[u32], dirty: &[(Slot, Area)]) {
        let mut entries = table.iter().zip(&self.table);
        for grid in &frame.grids {
            for (row, column) in grid.rows.clone().flat_map(|row| grid.columns.clone().map(move |column| (row, column))) {
                let Some((&entry, &before)) = entries.next() else { return };
                let mut part = |columns: [i64; 2], rows: [i64; 2]| {
                    let [x, y] = [(0, column, columns), (1, row, rows)].map(|(axis, page, samples)| pixels(frame, axis, grid.level, page, samples));
                    if x[0] < x[1] && y[0] < y[1] {
                        self.parts.push([x[0], y[0], x[1] - x[0], y[1] - y[0]]);
                    }
                };
                let page = i64::from(PAGE);
                if entry != before {
                    part([0, page], [0, page]);
                    continue;
                }
                let (slot, up) = (entry & 0xffff, entry >> 16 & 0xff);
                let source = (usize::from(u32::from(grid.level) + up > 0), slot);
                for (_, area) in dirty.iter().filter(|(slot, _)| entry != 0 && *slot == source) {
                    // Within a stand-in `up` levels coarser, the page is one of its descendants.
                    let within = |page_at: i32, samples: &std::ops::Range<u32>| {
                        let origin = i64::from(page_at & ((1 << up) - 1)) * page;
                        [samples.start, samples.end].map(|sample| ((i64::from(sample) << up) - origin).clamp(0, page))
                    };
                    let (columns, rows) = (within(column, &area.columns), within(row, &area.rows));
                    if columns[0] < columns[1] && rows[0] < rows[1] {
                        part(columns, rows);
                    }
                }
            }
        }
    }

    /// How to draw the last frame set. The caller draws it so: the texture then holds it.
    pub fn take(&mut self) -> Redraw {
        let parts = std::mem::take(&mut self.parts);
        if !self.still && self.clear.is_none() {
            return Redraw::Direct;
        }
        if std::mem::replace(&mut self.drawn, true) { Redraw::Parts(coalesce(parts)) } else { Redraw::Whole }
    }
}

impl Kept {
    /// egui draws over `parts` of the map in this frame.
    pub fn cover(&mut self, parts: Vec<Patch>) {
        self.covered[0] = joined(parts);
    }

    /// The parts to draw again, on a canvas that kept the last frame; `None` for all of it.
    /// The caller draws them: the canvas then holds the last frame set.
    pub fn take_canvas(&mut self) -> Option<Vec<Patch>> {
        let mut parts = std::mem::take(&mut self.parts);
        // What egui drew there goes, and what it draws now starts from the bare map.
        let [now, last] = &mut self.covered;
        parts.extend(joined(last.iter().chain(&*now).copied()));
        last.clone_from(now);
        std::mem::replace(&mut self.drawn, true).then(|| coalesce(parts))
    }
}

/// Merge an active flash area into an existing entry on `slot` when their bounding union adds
/// at most [`FLASH_MERGE_SAMPLES`] extra samples, keeping the newer stamp so nothing drops early.
fn merge_flash(flashing: &mut Vec<(Slot, Area, f32)>, slot: Slot, mut area: Area, stamp: f32) {
    loop {
        let mut best: Option<(usize, usize)> = None;
        for (i, (other_slot, other, _)) in flashing.iter().enumerate() {
            if *other_slot != slot {
                continue;
            }
            let ux0 = other.columns.start.min(area.columns.start);
            let ux1 = other.columns.end.max(area.columns.end);
            let uy0 = other.rows.start.min(area.rows.start);
            let uy1 = other.rows.end.max(area.rows.end);
            let u_area = (ux1 - ux0) as usize * (uy1 - uy0) as usize;
            let extra = u_area.saturating_sub(other.samples() + area.samples());
            if extra <= FLASH_MERGE_SAMPLES && best.is_none_or(|(_, e)| extra < e) {
                best = Some((i, extra));
            }
        }
        let Some((idx, _)) = best else {
            flashing.push((slot, area, stamp));
            return;
        };
        let (_, other, _) = flashing.swap_remove(idx);
        area = Area {
            columns: other.columns.start.min(area.columns.start)..other.columns.end.max(area.columns.end),
            rows: other.rows.start.min(area.rows.start)..other.rows.end.max(area.rows.end),
        };
    }
}

/// Merge overlapping or nearby patches when their bounding union adds at most [`MERGE_OVERHEAD`]
/// extra pixels, avoiding duplicate shading across blended levels and trimming draw calls.
fn coalesce(parts: Vec<Patch>) -> Vec<Patch> {
    let mut merged: Vec<Patch> = Vec::with_capacity(parts.len().min(32));
    for mut p in parts {
        loop {
            let p_area = u64::from(p[2]) * u64::from(p[3]);
            let (px1, py1) = (p[0] + p[2], p[1] + p[3]);
            let mut best: Option<(usize, u64)> = None;
            for (i, &[x, y, w, h]) in merged.iter().enumerate() {
                let (ux0, uy0) = (x.min(p[0]), y.min(p[1]));
                let (ux1, uy1) = ((x + w).max(px1), (y + h).max(py1));
                let u_area = u64::from(ux1 - ux0) * u64::from(uy1 - uy0);
                let r_area = u64::from(w) * u64::from(h);
                let extra = u_area.saturating_sub(r_area + p_area);
                if extra <= MERGE_OVERHEAD && best.is_none_or(|(_, e)| extra < e) {
                    best = Some((i, extra));
                }
            }
            let Some((idx, _)) = best else {
                merged.push(p);
                break;
            };
            let [x, y, w, h] = merged.swap_remove(idx);
            let (ux0, uy0) = (x.min(p[0]), y.min(p[1]));
            let (ux1, uy1) = ((x + w).max(px1), (y + h).max(py1));
            p = [ux0, uy0, ux1 - ux0, uy1 - uy0];
        }
    }
    merged
}

/// `patch` in strips of at most [`MAX_DRAW`] pixels, each to draw on its own.
pub fn strips([left, top, width, height]: Patch) -> impl Iterator<Item = Patch> {
    let rows = (MAX_DRAW / width.max(1)).max(1);
    (0..height).step_by(rows as usize).map(move |y| [left, top + y, width, rows.min(height - y)])
}

/// `parts` with those that overlap joined: a tooltip's shadow, frame and text are one part.
fn joined(parts: impl IntoIterator<Item = Patch>) -> Vec<Patch> {
    let mut joined: Vec<Patch> = Vec::new();
    for [mut left, mut top, width, height] in parts {
        let (mut right, mut bottom) = (left + width, top + height);
        // One joined to it may reach another in turn.
        while let Some(i) = joined.iter().position(|&[x, y, w, h]| x < right && left < x + w && y < bottom && top < y + h) {
            let [x, y, w, h] = joined.swap_remove(i);
            (left, top, right, bottom) = (left.min(x), top.min(y), right.max(x + w), bottom.max(y + h));
        }
        joined.push([left, top, right - left, bottom - top]);
    }
    joined
}

/// The drawing area's size in whole pixels, as egui rounds its viewport.
pub fn picture_size(frame: &Frame) -> [u32; 2] {
    frame.size.map(|side| side.round() as u32)
}

/// The pixels along `axis` that filter any of samples `first..end` of the page at `page`
/// (unwrapped) of `level`. A sample reaches half a sample past its edges either way.
fn pixels(frame: &Frame, axis: usize, level: u8, page: i32, [first, end]: [i64; 2]) -> [u32; 2] {
    let stride = f64::from(1u32 << level);
    let corner = f64::from(page) * f64::from(PAGE);
    let at = |sample: f64| ((corner + sample) * stride - frame.reference[axis] - frame.origin[axis]) / frame.scale;
    let side = f64::from(picture_size(frame)[axis]);
    let from = (at(first as f64 - 0.5) - SLACK).floor().clamp(0.0, side);
    let to = (at(end as f64 + 0.5) + SLACK).ceil().clamp(0.0, side);
    [from as u32, to as u32]
}

#[cfg(test)]
mod tests {
    use wpa_pyramid::PageId;

    use super::*;
    use crate::camera::Camera;
    use crate::gpu::{Overlay, Uniforms, entry};
    use crate::theme::NIGHT;

    /// Flashes redraw only the stamped spots across fading ticks, skip identical ticks, mark one
    /// final patch on expiry (even across a hitch) and when turned off, then stay idle.
    #[test]
    fn flash_redraws_mark_only_stamped_spots_through_expiry() {
        let size = [400.0, 400.0];
        let page = PageId::new(0, 1036, 703);
        let frame = Frame::new(&Camera { center: [1_036_200.0, 703_200.0], zoom: 1.0 }, size);
        let table: Vec<u32> = frame.grids[0].pages().map(|p| if p == page { entry(3, 0) } else { 0 }).collect();
        let uniforms = Uniforms::new(false, &NIGHT);
        let view = |flash| uniforms.frame(&frame, &table, Overlay { flash, ..Overlay::default() }).view;
        let mut kept = Kept::default();

        // Prime the kept picture (first frame is Direct, second is Whole).
        kept.set(&frame, &view(0.0), &table);
        assert_eq!(kept.take(), Redraw::Direct);
        kept.set(&frame, &view(0.0), &table);
        assert_eq!(kept.take(), Redraw::Whole);

        // Stamp a 4×1 spot: only a tiny patch redraws, not the whole 400×400 screen.
        let spot = Area { columns: 100..104, rows: 200..201 };
        kept.flashed((0, 3), spot.clone(), true);
        kept.set(&frame, &view(10.0), &table);
        let Redraw::Parts(parts) = kept.take() else { panic!("expected partial redraw on flash start") };
        assert_eq!(parts.len(), 1);
        assert!(u64::from(parts[0][2]) * u64::from(parts[0][3]) < 1_000, "too large: {parts:?}");

        // Same flash tick: nothing changed on screen.
        kept.set(&frame, &view(10.0), &table);
        assert_eq!(kept.take(), Redraw::Parts(Vec::new()));

        // Next tick: fading spot redraws.
        kept.set(&frame, &view(11.0), &table);
        assert!(matches!(kept.take(), Redraw::Parts(p) if p.len() == 1));

        // Hitch past FLASH_TICKS (25): must still mark one final redraw, then stay idle.
        kept.set(&frame, &view(80.0), &table);
        assert!(matches!(kept.take(), Redraw::Parts(p) if p.len() == 1));
        kept.set(&frame, &view(81.0), &table);
        assert_eq!(kept.take(), Redraw::Parts(Vec::new()));

        // Turning flashes off mid-fade marks the active spot one last time, then stays idle.
        kept.flashed((0, 3), spot, true);
        kept.set(&frame, &view(90.0), &table);
        assert!(matches!(kept.take(), Redraw::Parts(p) if p.len() == 1));
        kept.set(&frame, &view(0.0), &table);
        assert!(matches!(kept.take(), Redraw::Parts(p) if p.len() == 1));
        kept.set(&frame, &view(0.0), &table);
        assert_eq!(kept.take(), Redraw::Parts(Vec::new()));
    }
}
