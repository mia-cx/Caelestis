//! How large an export's file will be, without making all of it.
//!
//! Its size is mostly a question of when things change: some frames draw thousands of pixels and
//! most draw none, and one pixel turning clear has a format draw everything around it again
//! ([`redraws`]). So a [`Meter`] first goes through every change in the range, which takes
//! little next to encoding, to learn how much each frame draws. Then it makes and encodes a
//! few frames as the export would, more likely the more they draw, and counts each for the
//! ones like it. Frames that draw again are picked and counted apart, as they cost far more.
//!
//! An MP4's frames go to the page ([`Samples`]), which encodes and counts them. Its encoder
//! spends on each frame what the ones before left it, so they come in unbroken stretches.

use std::collections::{BTreeMap, VecDeque};
use std::time::Duration;

use web_time::Instant;

use super::encode::redraws;
use super::plan::{FIRST_HOLD, Format, Rect, Time};
use super::{Exporter, Step};

/// Frames encoded at most: of those that draw only what changed, and of those that draw again.
const CHANGES: usize = 16;
const REDRAWS: usize = 8;
/// Stretches of a video encoded at most, a second each.
const STRETCHES: usize = 4;
/// How many unchanged pixels of the rectangle a frame covers cost as much as one it draws.
const UNCHANGED: u64 = 400;
/// About how many pixels change when the timestamp does.
const STAMP: u64 = 100;

/// The page's encoder writes a whole frame at the first change in each stretch of this many
/// seconds: mediabunny's default.
const KEY_SECONDS: f64 = 2.0;

/// Takes a video's frames to encode: its pixels as RGBA, whether it is encoded whole rather than
/// from the frame before, and how many frames like it its bytes count for.
pub struct Samples {
    pub frame: Box<dyn Fn(Vec<u8>, bool, f64)>,
    /// Whether the page has room for another.
    pub ready: Box<dyn Fn() -> bool>,
}

/// What became of a [`Meter::step`].
#[derive(Debug, PartialEq)]
pub enum Measure {
    Working,
    /// The file's size in bytes; for a video, once the page has every frame, none.
    Done(u64),
    Failed(String),
}

/// What a frame draws.
#[derive(Clone, Copy)]
struct Drawn {
    /// How many samples change.
    samples: u64,
    /// The rectangle of samples around them.
    rect: Rect,
    /// How many of them have the format draw unchanged pixels again.
    again: u64,
}

const NOTHING: Drawn = Drawn { samples: 0, rect: Rect { x: [u32::MAX, 0], y: [u32::MAX, 0] }, again: 0 };

impl Drawn {
    fn add(&mut self, other: Self) {
        self.samples += other.samples;
        self.again += other.again;
        let join = |a: [u32; 2], b: [u32; 2]| [a[0].min(b[0]), a[1].max(b[1])];
        self.rect = Rect { x: join(self.rect.x, other.rect.x), y: join(self.rect.y, other.rect.y) };
    }

    fn sample(&mut self, x: u32, y: u32, again: bool) {
        self.add(Self { samples: 1, rect: Rect { x: [x, x + 1], y: [y, y + 1] }, again: again.into() });
    }

    /// About how much it costs beside the others that draw again, or that don't.
    fn weight(&self) -> f64 {
        let around = self.rect.pixels() as f64;
        if self.again > 0 { around } else { self.samples as f64 + around / UNCHANGED as f64 }
    }
}

/// A frame to encode.
#[derive(Clone, Copy)]
struct Pick {
    frame: u64,
    again: bool,
    /// How many frames to go on for, this one included.
    run: u64,
    /// How many like it each of them counts for.
    counts: f64,
}

/// Where a [`Meter`] is.
enum Stage {
    First,
    /// Going through the changes, `Exporter::next` next.
    Changes,
    /// Encoding the picks: where in the frames before the first one it is, once started.
    Picks(VecDeque<Pick>, Option<u64>),
}

pub struct Meter {
    exporter: Exporter,
    /// Each frame that draws something, but for the first.
    frames: BTreeMap<u64, Drawn>,
    stage: Stage,
    bytes: f64,
    /// How many frames each sample's flash has left, for the frame before a pick.
    left: Vec<u8>,
    /// The frame each erased sample stops being white and clears on, unless it is painted first.
    clears: Vec<u32>,
    video: Option<Samples>,
    /// How many of a video's whole frames each pick stands for.
    keys: f64,
}

impl Meter {
    /// Measures the file `exporter`, not yet started, would write; `video` encodes an MP4's
    /// frames.
    pub fn new(exporter: Exporter, video: Option<Samples>) -> Self {
        let flashing = if exporter.flash.is_some() { exporter.base.len() / 4 } else { 0 };
        let (left, clears) = (vec![0; flashing], vec![0; flashing]);
        Self { exporter, frames: BTreeMap::new(), stage: Stage::First, bytes: 0.0, left, clears, video, keys: 0.0 }
    }

    /// Work on it for up to `budget`, though the frame being encoded can run past it. Call it
    /// again until it is done or failed.
    pub fn step(&mut self, budget: Duration) -> Measure {
        // A still is one frame: make it.
        if let Time::Moment { .. } = self.exporter.settings.time {
            return match self.exporter.step(budget) {
                Step::Working { .. } => Measure::Working,
                Step::Done(file) => Measure::Done(file.len() as u64),
                Step::Failed(error) => Measure::Failed(error),
            };
        }
        let began = Instant::now();
        while began.elapsed() < budget {
            match self.advance() {
                Ok(true) => {}
                Ok(false) => break,
                Err(error) => return Measure::Failed(error),
            }
            if matches!(&self.stage, Stage::Picks(picks, _) if picks.is_empty()) {
                return Measure::Done(self.bytes.round() as u64);
            }
        }
        Measure::Working
    }

    /// Take one step; `Ok(false)` while something it needs is loading.
    fn advance(&mut self) -> Result<bool, String> {
        if self.video.as_ref().is_some_and(|video| !(video.ready)()) {
            return Ok(false);
        }
        match &mut self.stage {
            Stage::First => {
                if !self.exporter.read(0)? {
                    return Ok(false);
                }
                self.exporter.compose(0);
                self.count(true, 1.0)?;
                self.exporter.next = 1;
                self.stage = Stage::Changes;
            }
            Stage::Changes => {
                let k = self.exporter.next;
                if k == self.exporter.settings.time.frames() {
                    let picks = self.pick();
                    self.keys = self.keys() / picks.len().max(1) as f64;
                    self.stage = Stage::Picks(picks, None);
                } else if self.changes(k)? {
                    self.exporter.next += 1;
                } else {
                    return Ok(false);
                }
            }
            Stage::Picks(picks, at) => {
                let Some(&Pick { frame, again, run, counts }) = picks.front() else { return Ok(true) };
                let lasts = self.exporter.flash.as_ref().map_or(0, |flash| flash.lasts());
                let k = *at.get_or_insert((frame - 1).saturating_sub(lasts.into()));
                if k == frame {
                    if !self.exporter.read(k)? {
                        return Ok(false);
                    }
                    self.exporter.compose(k);
                    picks.pop_front();
                    *at = (run > 1).then(|| {
                        picks.push_front(Pick { frame: frame + 1, again, run: run - 1, counts });
                        frame + 1
                    });
                    if self.frames.contains_key(&k) {
                        self.count(false, counts)?;
                    }
                    return Ok(true);
                }
                // The flashes under way on the frame before, then that frame.
                let first = k == (frame - 1).saturating_sub(lasts.into());
                if first {
                    self.left.fill(0);
                }
                if first || self.exporter.begins(k) {
                    if !self.exporter.read(k)? {
                        return Ok(false);
                    }
                } else {
                    let left = lasts - (frame - 1 - k) as u8;
                    if !self.exporter.changes(k, |i, _, _, flashes| if flashes { self.left[i] = left })? {
                        return Ok(false);
                    }
                }
                if k == frame - 1 {
                    if !self.exporter.read(k)? {
                        return Ok(false);
                    }
                    self.exporter.art();
                    if let Some(flash) = &mut self.exporter.flash {
                        flash.resume(&self.exporter.base, &self.left);
                    }
                    // A GIF draws again onto a cleared canvas.
                    let cleared = again && self.exporter.settings.format == Format::Gif;
                    if !cleared {
                        self.exporter.finish(k);
                    }
                    let encoder = self.exporter.encoder.as_mut().expect("a meter never finishes the file");
                    encoder.show((!cleared).then_some(&self.exporter.out));
                    *at = Some(frame);
                    if self.video.is_some() {
                        self.count(true, self.keys)?;
                    }
                    return Ok(true);
                }
                *at = Some(k + 1);
            }
        }
        Ok(true)
    }

    /// Encode the frame composed, a video's `whole` or from the last, for `counts` like it.
    fn count(&mut self, whole: bool, counts: f64) -> Result<(), String> {
        if let Some(video) = &self.video {
            (video.frame)(self.exporter.pixels.rgba(&self.exporter.out), whole, counts);
            return Ok(());
        }
        let encoder = self.exporter.encoder.as_mut().expect("a meter never finishes the file");
        let bytes = encoder.cost(&self.exporter.out).map_err(|error| format!("{error:#}"))?;
        self.bytes += bytes as f64 * counts;
        Ok(())
    }

    /// Note what the changes on frame `k` have it and those after it draw; `Ok(false)` while
    /// something it needs is loading.
    fn changes(&mut self, k: u64) -> Result<bool, String> {
        let settings = &self.exporter.settings;
        let area = Rect { x: [0, settings.samples().width()], y: [0, settings.samples().height()] };
        let (format, opaque) = (settings.format, self.exporter.basemap.is_some());
        let again = |from: u8, to: u8| !opaque && redraws(format, from, to);
        let minute = |k| settings.moment(k) / 60_000;
        let mut now = NOTHING;
        if settings.timestamp && minute(k) != minute(k - 1) {
            let below = Rect { x: [0, 1], y: [area.y[1], area.y[1] + 1] };
            now.add(Drawn { samples: STAMP, rect: below, again: 0 });
        }
        let (mut fading, mut clearing) = (NOTHING, NOTHING);
        let shades = self.exporter.fewest_shades();
        let flash = self.exporter.flash.as_ref();
        let (lasts, clears) = flash.map_or((0, 0), |flash| (flash.lasts(), flash.hides(shades)));
        if self.exporter.playing(k) != self.exporter.playing(k - 1) {
            // Another timelapse's samples can't be told from the last one's before both are read.
            if !self.exporter.read(k)? {
                return Ok(false);
            }
            now.add(Drawn { samples: area.pixels(), rect: area, again: 0 });
        } else {
            let done = self.exporter.changes(k, |i, from, to, flashes| {
                let (x, y) = (i as u32 % area.x[1], i as u32 / area.x[1]);
                // Painted before it cleared.
                if let Some(at) = self.clears.get_mut(i).filter(|at| u64::from(**at) > k) {
                    if let Some(drawn) = self.frames.get_mut(&u64::from(*at)) {
                        drawn.again = drawn.again.saturating_sub(1);
                    }
                    *at = 0;
                }
                if !flashes {
                    now.sample(x, y, again(from, to));
                } else if to == u8::MAX || clears == 0 {
                    fading.sample(x, y, false);
                } else {
                    // White until it clears.
                    now.sample(x, y, false);
                    clearing.sample(x, y, again(u8::MAX, to));
                    if again(u8::MAX, to) {
                        self.clears[i] = u32::try_from(k + u64::from(clears)).unwrap_or(0);
                    }
                }
            })?;
            if !done {
                return Ok(false);
            }
        }
        let last = self.exporter.frames;
        let mut add = |k: u64, mut drawn: Drawn| {
            if drawn.samples > 0 && k < last {
                if drawn.again > 0 && format == Format::Gif {
                    drawn.rect = area;
                }
                self.frames.entry(k).or_insert(NOTHING).add(drawn);
            }
        };
        add(k, now);
        add(k + u64::from(clears), clearing);
        (0..lasts).for_each(|after| add(k + u64::from(after), fading));
        Ok(true)
    }

    /// How many frames after the first a video encodes whole.
    fn keys(&self) -> f64 {
        let Time::Range { fps, .. } = self.exporter.settings.time else { return 0.0 };
        let Some((&first, _)) = self.frames.first_key_value() else { return 0.0 };
        let seconds = |k: u64| k as f64 / f64::from(fps);
        let held = (f64::from(FIRST_HOLD) - seconds(first)).max(0.0);
        let mut stretches: Vec<u64> =
            self.frames.keys().map(|&k| ((seconds(k) + held) / KEY_SECONDS) as u64).filter(|&n| n > 0).collect();
        stretches.dedup();
        stretches.len() as f64
    }

    /// The stretches of a video at `fps` to encode, in order.
    fn stretches(&self, fps: u64) -> Vec<Pick> {
        let mut stretches: Vec<(Pick, f64)> = Vec::new();
        for (&frame, drawn) in &self.frames {
            match stretches.last_mut() {
                Some((pick, weight)) if frame < pick.frame + fps => {
                    pick.run = frame - pick.frame + 1;
                    *weight += drawn.weight();
                }
                _ => stretches.push((Pick { frame, again: false, run: 1, counts: 1.0 }, drawn.weight())),
            }
        }
        let mut picks = choose(stretches, STRETCHES);
        picks.sort_unstable_by_key(|pick| pick.frame);
        picks
    }

    /// The frames to encode, in order.
    fn pick(&self) -> VecDeque<Pick> {
        if let (Some(_), Time::Range { fps, .. }) = (&self.video, self.exporter.settings.time) {
            return self.stretches(fps.into()).into();
        }
        let pick = |(&frame, drawn): (&u64, &Drawn)| {
            (Pick { frame, again: drawn.again > 0, run: 1, counts: 1.0 }, drawn.weight())
        };
        let (again, plain): (Vec<_>, Vec<_>) = self.frames.iter().map(pick).partition(|(pick, _)| pick.again);
        // What one kind leaves over, the other takes.
        let spare = |of: &[_], most: usize| most.saturating_sub(of.len());
        let most = [CHANGES + spare(&again, REDRAWS), REDRAWS + spare(&plain, CHANGES)];
        let mut picks = choose(plain, most[0]);
        picks.extend(choose(again, most[1]));
        picks.sort_unstable_by_key(|pick| pick.frame);
        picks.into()
    }
}

/// Up to `most` of these picks, each as likely as its weight: every one that weighs more than an
/// even share of them, and the rest at even steps of weight.
fn choose(mut rest: Vec<(Pick, f64)>, most: usize) -> Vec<Pick> {
    let mut picks = Vec::new();
    loop {
        let left = most - picks.len();
        if left == 0 || rest.is_empty() {
            return picks;
        }
        let share = rest.iter().map(|(_, weight)| weight).sum::<f64>() / left as f64;
        let (heavy, light): (Vec<_>, Vec<_>) = rest.into_iter().partition(|(_, weight)| *weight >= share);
        if heavy.is_empty() {
            let (mut passed, mut next) = (0.0, share / 2.0);
            picks.extend(light.into_iter().filter_map(|(pick, weight)| {
                passed += weight;
                (passed > next).then(|| {
                    next += share;
                    Pick { counts: share / weight, ..pick }
                })
            }));
            return picks;
        }
        picks.extend(heavy.into_iter().map(|(pick, _)| pick));
        rest = light;
    }
}
