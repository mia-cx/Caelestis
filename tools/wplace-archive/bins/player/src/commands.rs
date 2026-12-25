//! The one channel between the player and the page around it, through the wasm bindings
//! ([`crate::web`]): the page [sends](send) commands, which the app takes each frame once
//! playback has started; the app [reports](report) the [`View`] to the page's
//! [watcher](watch); and the page may put a [`Basemap`] under the map, [set the
//! theme](set_theme) and [style](set_style) and [hide the control bar](set_bar). The page draws the interface around the canvas from the view: layer
//! controls, the legend, credits.

use std::cell::{Cell, RefCell};
use std::rc::Rc;

use eframe::egui;
use crate::export::{Overlay, Video};
use crate::export::plan::Settings;
use wpa_codec::manifest::Provenance;

use crate::heat::{Layers, Legend};

pub use wpa_view::Place;

/// What the page asks of the player.
pub enum Command {
    /// Move the view to `place`: along MapLibre's `flyTo` curve when `animate`, else at once.
    FlyTo { place: Place, animate: bool },
    /// Jump to a time, in Unix milliseconds.
    Seek(f64),
    /// Go back to a time the playhead had, in Unix milliseconds: exactly there, where a seek
    /// lands on the nearest snapshot.
    ReturnTo(f64),
    /// Pause and choose a second moment from the available snapshots.
    StartComparison,
    /// Pin a second moment beside the playhead, or return to the single map.
    Compare(Option<Comparison>),
    /// Play on (in the direction it last played) or pause.
    SetPlaying(bool),
    /// Play at the speed of this many archive milliseconds per second, kept within the
    /// speeds the player plays (real time to a year a second).
    SetSpeed(f64),
    /// Loop the timeline between two times, Unix milliseconds, from the first
    /// ([`crate::playback::Playback::set_span`] says what's missing or outside means).
    Loop { from: Option<f64>, to: Option<f64> },
    /// Draw these layers over the timelapse.
    SetLayers(Layers),
    /// Chain the timelapses built from someone else's archive (a manifest with a `source`)
    /// before the archive's own, or leave them out.
    SetArchives(bool),
    /// Export a selection, cancelling any export under way ([`crate::export`]).
    Export(Export),
    /// Stop the export under way; its `done` hears [`CANCELLED`].
    CancelExport,
}

/// The pinned moment and where it appears. The timeline controls the other side.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Comparison {
    pub at: f64,
    pub split: f32,
    pub pinned_left: bool,
}

/// An export the page asked for, and how it hears back.
pub struct Export {
    pub settings: Settings,
    /// The street map under the selection, straight RGBA, a pixel a sample at the level.
    pub basemap: Option<Vec<u8>>,
    /// The street map's credit, laid at the bottom right after upscaling.
    pub credit: Option<Overlay>,
    /// The page's encoder, for a video.
    pub video: Option<Video>,
    /// Called with the frame times written and how many there are, as they are written.
    pub progress: Box<dyn Fn(u64, u64)>,
    /// Called once with the file, or why there is none.
    pub done: Box<dyn FnOnce(Result<Vec<u8>, String>)>,
}

/// What a cancelled export's `done` hears.
pub const CANCELLED: &str = "The export was cancelled.";

/// What the player shows, as the page reads it.
#[derive(Clone, Debug, PartialEq)]
pub struct View {
    /// Where the timelapses on the timeline are, oldest first: what an export reads.
    pub sources: Vec<String>,
    pub place: Place,
    /// The playback time and the newest moment published, in Unix milliseconds.
    pub t: f64,
    pub newest: f64,
    pub comparison: Option<Comparison>,
    /// The playback clock, Unix milliseconds: `t`, except while snapshots play, when `t` is
    /// the snapshot on screen and the clock runs on between them.
    pub clock: f64,
    /// The stretch of time the timeline shows, Unix milliseconds.
    pub window: [f64; 2],
    /// The span playback loops, Unix milliseconds, if it loops one.
    pub span: Option<[f64; 2]>,
    pub playing: bool,
    /// A playback menu extends above the bar into the map.
    pub popup: bool,
    /// Archive milliseconds per second of viewing.
    pub speed: f64,
    /// Whether pages in view are still loading.
    pub loading: bool,
    /// What is drawn over the timelapse, which keys change too.
    pub layers: Layers,
    /// How to read the heatmap on screen, if one is.
    pub legend: Option<Legend>,
    /// The archive on screen, while it is someone else's, to credit.
    pub credit: Option<Provenance>,
}

/// Shows the page's map under the timelapse at a [`Placement`], or hides it for `None`; it
/// shows through the canvas where nothing is painted.
pub type Basemap = Box<dyn Fn(Option<Placement>)>;

/// Where the basemap goes: `[left, top, width, height]` in CSS pixels from the canvas's top
/// left, and its `z-index`.
pub type Placement = ([f32; 4], usize);

type Watcher = Rc<dyn Fn(&View)>;
type Failed = Rc<dyn Fn(&str)>;

thread_local! {
    static QUEUE: RefCell<Vec<Command>> = const { RefCell::new(Vec::new()) };
    static WAKE: RefCell<Option<egui::Context>> = const { RefCell::new(None) };
    static WATCHER: RefCell<Option<Watcher>> = const { RefCell::new(None) };
    static FAILED: RefCell<Option<Failed>> = const { RefCell::new(None) };
    static LAST: RefCell<Option<View>> = const { RefCell::new(None) };
    static BASEMAP: RefCell<Option<Rc<Basemap>>> = const { RefCell::new(None) };
    static THEME: Cell<egui::Theme> = const { Cell::new(egui::Theme::Dark) };
    static FADE: Cell<f64> = const { Cell::new(0.0) };
    static BAR: Cell<bool> = const { Cell::new(true) };
    static PIXEL: Cell<bool> = const { Cell::new(false) };
    static FRAMES: Cell<u32> = const { Cell::new(0) };
}

/// Ask the player for `command`; commands run in the order sent.
pub fn send(command: Command) {
    QUEUE.with_borrow_mut(|queue| queue.push(command));
    wake();
}

/// A frame is about to be painted.
pub(crate) fn count_frame() {
    FRAMES.set(FRAMES.get().wrapping_add(1));
}

/// How many frames have been painted.
#[cfg(target_arch = "wasm32")]
pub(crate) fn frames() -> u32 {
    FRAMES.get()
}

/// The commands waiting, oldest first; the app takes them once playback has started.
pub(crate) fn drain() -> Vec<Command> {
    QUEUE.take()
}

/// Whether startup can fall back to deferred archives. Leave the opening seek and
/// other commands queued until there is a timeline to apply them to.
pub(crate) fn archives_requested() -> bool {
    QUEUE.with_borrow(|queue| {
        queue.iter().rev().find_map(|command| match command {
            Command::SetArchives(shown) => Some(*shown),
            _ => None,
        }) == Some(true)
    })
}

/// Wake the player's UI on `ctx` when a command arrives.
pub(crate) fn attach(ctx: &egui::Context) {
    WAKE.set(Some(ctx.clone()));
}

/// Ask the player for another frame.
pub(crate) fn wake() {
    WAKE.with_borrow(|ctx| ctx.as_ref().map(egui::Context::request_repaint));
}

/// Call `watcher` with the view each frame it changes, replacing any watcher before.
pub fn watch(watcher: impl Fn(&View) + 'static) {
    WATCHER.set(Some(Rc::new(watcher)));
}

/// Call `failed` with the message when the player can't start, as when no manifest loads.
pub fn on_failure(failed: impl Fn(&str) + 'static) {
    FAILED.set(Some(Rc::new(failed)));
}

/// Tell the page the player can't start, and why.
pub(crate) fn fail(message: &str) {
    let failed = FAILED.with_borrow(Clone::clone);
    match failed {
        Some(failed) => failed(message),
        None => eprintln!("wpa-player: {message}"),
    }
}

/// Whether time is moving in the last reported view.
pub(crate) fn playing() -> bool {
    LAST.with_borrow(|view| view.as_ref().is_some_and(|v| v.playing))
}

/// The view the player last reported, once playback has started.
pub fn view() -> Option<View> {
    LAST.with_borrow(Clone::clone)
}

/// Tell the watcher about `view`, if it changed.
pub(crate) fn report(view: View) {
    if LAST.with_borrow(|last| last.as_ref() == Some(&view)) {
        return;
    }
    LAST.set(Some(view.clone()));
    // Cloned out, so a watcher may call back in, even to replace itself.
    let watcher = WATCHER.with_borrow(Clone::clone);
    if let Some(watcher) = watcher {
        watcher(&view);
    }
}

/// Put `basemap` under the timelapse, or none; the one it replaces is hidden.
pub fn set_basemap(basemap: Option<Basemap>) {
    if let Some(previous) = BASEMAP.replace(basemap.map(Rc::new)) {
        previous(None);
    }
    wake();
}

/// The basemap the page gave, if any.
pub(crate) fn basemap() -> Option<Rc<Basemap>> {
    BASEMAP.with_borrow(Clone::clone)
}

/// Draw in `theme`'s colours ([`crate::theme`]): dark is night, light is day, fading to them
/// over `fade` seconds (0 switches at once). Unlike a [`Command`], it applies before
/// playback starts too.
pub fn set_theme(theme: egui::Theme, fade: f64) {
    THEME.set(theme);
    FADE.set(fade);
    wake();
}

/// The theme the page set; night until it sets one.
pub(crate) fn theme() -> egui::Theme {
    THEME.get()
}

/// How long the change to the theme the page last set fades, in seconds.
pub(crate) fn fade() -> f64 {
    FADE.get()
}

/// Show the control bar below the map, or hide it and give the map the whole canvas; its
/// keys work either way. Like the theme, it applies before playback starts too.
pub fn set_bar(shown: bool) {
    BAR.set(shown);
    wake();
}

/// Whether the control bar shows; it does until the page hides it.
pub(crate) fn bar() -> bool {
    BAR.get()
}

/// Draw the control bar in Wplace's pixel style, as the page draws its controls, or the
/// classic one ([`crate::theme`]). Like the theme, it applies before playback starts too.
pub fn set_style(pixel: bool) {
    PIXEL.set(pixel);
    wake();
}

/// Whether the control bar is in the pixel style; classic until the page picks it.
pub(crate) fn pixel() -> bool {
    PIXEL.get()
}
