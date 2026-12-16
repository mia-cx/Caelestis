//! The one channel between the player and the page around it, through the wasm bindings
//! ([`crate::web`]): the page [sends](send) commands, which the app takes each frame once
//! playback has started; the app [reports](report) the [`View`] to the page's
//! [watcher](watch); and the page may put a [`Basemap`] under the map, [set the
//! theme](set_theme) and [hide the control bar](set_bar). The page draws the interface around the canvas from the view: layer
//! controls, the legend, credits.

use std::cell::{Cell, RefCell};
use std::rc::Rc;

use eframe::egui;
use wpa_pyramid::{CANVAS, PAGE};

use crate::camera::Camera;
use crate::export::Overlay;
use crate::export::plan::Settings;
use wpa_codec::manifest::Provenance;

use crate::heat::{Layers, Legend};

/// A web map's tile side in CSS pixels at its zoom levels. A Wplace tile is slippy tile 11/x/y,
/// so at web-map zoom 11 one tile (one page, [`PAGE`] canvas pixels) spans this many.
const MAP_TILE: f64 = 512.0;
const TILE_ZOOM: f64 = 11.0;

/// A view of the map as a web map names it, as in Wplace's own links: `lat`/`lng` in degrees
/// at the centre, and a web-map `zoom` level.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Place {
    pub lat: f64,
    pub lng: f64,
    pub zoom: f64,
}

impl Place {
    /// The camera showing this place, with `ppp` physical pixels per CSS pixel; the app keeps
    /// it within its limits.
    pub fn camera(&self, ppp: f64) -> Camera {
        let canvas = f64::from(CANVAS);
        let x = (self.lng + 180.0) / 360.0 * canvas;
        let y = (1.0 - self.lat.to_radians().tan().asinh() / std::f64::consts::PI) / 2.0 * canvas;
        let zoom = ppp * MAP_TILE * (self.zoom - TILE_ZOOM).exp2() / f64::from(PAGE);
        Camera { center: [x, y.clamp(0.0, canvas)], zoom }
    }

    /// The place `camera` shows, with `ppp` physical pixels per CSS pixel: the inverse of
    /// [`Place::camera`], with `lng` in `-180..180`.
    pub fn of(camera: &Camera, ppp: f64) -> Self {
        let canvas = f64::from(CANVAS);
        let [x, y] = camera.wrapped().center;
        let lat = (std::f64::consts::PI * (1.0 - 2.0 * y / canvas)).sinh().atan().to_degrees();
        let zoom = TILE_ZOOM + (camera.zoom * f64::from(PAGE) / (ppp * MAP_TILE)).log2();
        Self { lat, lng: x / canvas * 360.0 - 180.0, zoom }
    }
}

/// What the page asks of the player.
pub enum Command {
    /// Move the view to `place`: along MapLibre's `flyTo` curve when `animate`, else at once.
    FlyTo { place: Place, animate: bool },
    /// Jump to a time, in Unix milliseconds.
    Seek(f64),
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

/// An export the page asked for, and how it hears back.
pub struct Export {
    pub settings: Settings,
    /// The street map under the selection, straight RGBA, a pixel a sample at the level.
    pub basemap: Option<Vec<u8>>,
    /// The street map's credit, laid at the bottom right after upscaling.
    pub credit: Option<Overlay>,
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
    pub place: Place,
    /// The playback time and the newest moment published, in Unix milliseconds.
    pub t: f64,
    pub newest: f64,
    /// The playback clock, Unix milliseconds: `t`, except while snapshots play, when `t` is
    /// the snapshot on screen and the clock runs on between them.
    pub clock: f64,
    /// The stretch of time the timeline shows, Unix milliseconds.
    pub window: [f64; 2],
    /// The span playback loops, Unix milliseconds, if it loops one.
    pub span: Option<[f64; 2]>,
    pub playing: bool,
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
    /// The span of the timeline played from someone else's archive, Unix milliseconds, while
    /// one is chained: what an export of any moment in it must credit.
    pub archived: Option<[f64; 2]>,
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
}

/// Ask the player for `command`; commands run in the order sent.
pub fn send(command: Command) {
    QUEUE.with_borrow_mut(|queue| queue.push(command));
    wake();
}

/// The commands waiting, oldest first; the app takes them once playback has started.
pub(crate) fn drain() -> Vec<Command> {
    QUEUE.take()
}

/// Wake the player's UI on `ctx` when a command arrives.
pub(crate) fn attach(ctx: &egui::Context) {
    WAKE.set(Some(ctx.clone()));
}

fn wake() {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_place_lands_on_its_wplace_tile() {
        // Paris is in slippy tile 11/1037/704, so in Wplace tile (1037, 704).
        let camera = Place { lat: 48.8566, lng: 2.3522, zoom: 11.0 }.camera(1.0);
        let tile = camera.center.map(|v| (v / f64::from(PAGE)).floor());
        assert_eq!(tile, [1037.0, 704.0]);
    }

    #[test]
    fn at_zoom_eleven_a_tile_spans_a_web_map_tile() {
        let camera = Place { lat: 0.0, lng: 0.0, zoom: 11.0 }.camera(2.0);
        assert!((camera.zoom * f64::from(PAGE) - 2.0 * MAP_TILE).abs() < 1e-9);
    }

    /// The page reads back the place it set, so a link's view survives a reload, and the
    /// basemap lands where the player looks.
    #[test]
    fn a_camera_names_the_place_that_made_it() {
        for (place, ppp) in [
            (Place { lat: 52.53627, lng: 13.44727, zoom: 12.0 }, 1.0),
            (Place { lat: -33.8568, lng: 151.2153, zoom: 16.5 }, 2.0),
            (Place { lat: 64.1, lng: -21.9, zoom: 3.25 }, 1.5),
        ] {
            let back = Place::of(&place.camera(ppp), ppp);
            assert!((back.lat - place.lat).abs() < 1e-9, "{back:?} for {place:?}");
            assert!((back.lng - place.lng).abs() < 1e-9, "{back:?} for {place:?}");
            assert!((back.zoom - place.zoom).abs() < 1e-9, "{back:?} for {place:?}");
        }
    }

    /// A camera panned past the antimeridian still names a longitude a web map takes.
    #[test]
    fn past_the_antimeridian_the_longitude_wraps() {
        let canvas = f64::from(CANVAS);
        let camera = Camera { center: [canvas + canvas / 4.0, canvas / 2.0], zoom: 0.01 };
        let place = Place::of(&camera, 1.0);
        assert!((place.lng - -90.0).abs() < 1e-9 && place.lat.abs() < 1e-9, "{place:?}");
    }
}
