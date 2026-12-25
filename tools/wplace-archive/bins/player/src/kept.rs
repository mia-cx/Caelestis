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
//! whose view differs from the last one's (a moving camera, a fading flash, a heatmap
//! counting on) draws straight to the canvas, as the copy would only add to its cost.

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
    /// The view is the last frame's.
    still: bool,
    /// The texture, or the canvas, holds the frame, but for `parts`.
    drawn: bool,
    /// Keep a slow opening or interrupted redraw in strips even if a
    /// short frame between uploads briefly lifts the page's pacing.
    spreading: bool,
    parts: Vec<Patch>,
    /// Where egui draws over the map on the canvas: in this frame, and in the last one drawn.
    covered: [Vec<Patch>; 2],
}

impl Kept {
    /// `area` of the page in `slot` was written.
    pub fn wrote(&mut self, slot: Slot, area: Area) {
        self.written.push((slot, area));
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
        self.has_frame = true;
        self.still = !view.flashes() && !view_changed && table.len() == self.table.len();
        self.drawn &= self.still;
        if self.drawn {
            self.mark(frame, table);
            let area: usize = self.parts.iter().map(|&[.., width, height]| width as usize * height as usize).sum();
            let [width, height] = picture_size(frame);
            if self.parts.len() > MAX_PARTS || area >= width as usize * height as usize {
                self.parts.clear();
                self.parts.push([0, 0, width, height]);
            }
        }
        self.written.clear();
        if view_changed {
            self.view = *view;
        }
        if table_changed {
            table.clone_into(&mut self.table);
        }
        (view_changed, table_changed)
    }

    /// Adds the pixels that draw from what was written, or from a page whose table entry is
    /// another now.
    fn mark(&mut self, frame: &Frame, table: &[u32]) {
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
                for (_, area) in self.written.iter().filter(|(slot, _)| entry != 0 && *slot == source) {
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

    /// The parts to draw in this frame. On a slow machine no more than a few strips' worth
    /// ([`crate::turn::strips`]), the rest in the frames after: a page landing, even while it
    /// plays, then never makes one long frame. Small changes go first, so a large one coming in
    /// holds up no playback. New writes add to the rest. A change of view invalidates the
    /// picture, so a moving camera never shows strips from different views.
    fn take_parts(&mut self) -> Vec<Patch> {
        let parts = std::mem::take(&mut self.parts);
        if self.clear.is_some() {
            self.spreading |= crate::turn::slow();
            return parts;
        }
        let spreading = std::mem::take(&mut self.spreading);
        if !self.drawn || !(spreading || crate::turn::slow()) {
            return parts;
        }
        let (draw, rest) = within(coalesce(parts), u64::from(crate::turn::strips() * MAX_DRAW / 2));
        if !rest.is_empty() {
            self.spreading = true;
            crate::commands::wake();
        }
        self.parts = rest;
        draw
    }

    /// How to draw the last frame set, keeping unfinished parts for the next turn.
    pub fn take(&mut self) -> Redraw {
        if !self.still && self.clear.is_none() {
            return Redraw::Direct;
        }
        let parts = self.take_parts();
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
        let mut parts = self.take_parts();
        // What egui drew there goes, and what it draws now starts from the bare map.
        let [now, last] = &mut self.covered;
        parts.extend(joined(last.iter().chain(&*now).copied()));
        last.clone_from(now);
        std::mem::replace(&mut self.drawn, true).then(|| coalesce(parts))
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

/// `parts` split into what `pixels` pay for, smallest first, and what is left. Always some, so
/// they come to an end. What is left of a part stays whole: on a large screen, splitting it all
/// at once could trip [`MAX_PARTS`] and start the redraw over every frame.
fn within(mut parts: Vec<Patch>, mut pixels: u64) -> (Vec<Patch>, Vec<Patch>) {
    let area = |[.., width, height]: Patch| u64::from(width) * u64::from(height);
    parts.sort_by_key(|&part| area(part));
    let (mut draw, mut rest) = (Vec::new(), Vec::new());
    for part @ [x, y, width, height] in parts {
        let affordable = (pixels / u64::from(width.max(1))).min(u64::from(height)) as u32;
        let rows = if draw.is_empty() { affordable.max(1) } else { affordable };
        if rows > 0 {
            draw.push([x, y, width, rows]);
        }
        if rows < height {
            rest.push([x, y + rows, width, height - rows]);
        }
        pixels = pixels.saturating_sub(area(part));
    }
    (draw, rest)
}

/// `patch` in strips of at most [`MAX_DRAW`] pixels, each to draw on its own.
pub fn strips([left, top, width, height]: Patch) -> impl Iterator<Item = Patch> {
    let rows = strip_height(width);
    (0..height).step_by(rows as usize).map(move |y| [left, top + y, width, rows.min(height - y)])
}

fn strip_height(width: u32) -> u32 {
    let limit = if crate::turn::slow() { MAX_DRAW / 2 } else { MAX_DRAW };
    (limit / width.max(1)).max(1)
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
    use super::*;

    /// A page landing during playback redraws the whole view over frames that each cost the
    /// same, while what plays meanwhile is on screen in the frame it changes.
    #[test]
    fn a_large_redraw_takes_many_small_frames_and_small_changes_none() {
        const VIEW: Patch = [0, 0, 1366, 692];
        const PIXELS: u64 = 1 << 17;
        let area = |parts: &[Patch]| parts.iter().map(|&[.., w, h]| u64::from(w) * u64::from(h)).sum::<u64>();
        let mut rows = vec![false; VIEW[3] as usize];
        let (mut parts, mut frames) = (vec![VIEW], 0);
        while !parts.is_empty() {
            let playing = [100 + frames, 300, 20, 20];
            parts.push(playing);
            let (draw, rest) = within(parts, PIXELS);
            assert!(draw.contains(&playing), "frame {frames}");
            assert!(area(&draw) <= PIXELS, "frame {frames}: {draw:?}");
            for [x, y, width, height] in draw {
                if (x, width) == (VIEW[0], VIEW[2]) {
                    rows[y as usize..(y + height) as usize].fill(true);
                }
            }
            (parts, frames) = (rest, frames + 1);
        }
        assert!(rows.into_iter().all(|drawn| drawn));
        assert_eq!(frames, 8, "945,272 pixels, about 130,000 a frame");
    }

    /// Wider than it can pay for, a part still draws a row a frame.
    #[test]
    fn a_redraw_always_moves_on() {
        assert_eq!(within(vec![[0, 0, 4_000, 2]], 10), (vec![[0, 0, 4_000, 1]], vec![[0, 1, 4_000, 1]]));
    }
}
