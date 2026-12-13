//! The browser entry point. `apps/timelapse` builds this crate with wasm-bindgen and calls
//! [`start`] from its page; the other bindings carry [`commands`] between the page and the
//! player.

use std::cell::{Cell, RefCell};

use wasm_bindgen::prelude::*;

use crate::commands::{self, Basemap, Command, Place, Placement, View};

thread_local! {
    /// eframe's element for views below the canvas, which the basemap goes in.
    static CONTAINER: RefCell<Option<web_sys::HtmlElement>> = const { RefCell::new(None) };
}

/// Move the view to `lat`/`lng` (degrees) at web-map zoom `zoom`, as in Wplace's links: along
/// MapLibre's `flyTo` curve when `animate`, else at once. Takes effect once the player draws.
#[wasm_bindgen(js_name = flyTo)]
pub fn fly_to(lat: f64, lng: f64, zoom: f64, animate: bool) {
    commands::send(Command::FlyTo { place: Place { lat, lng, zoom }, animate });
}

/// Jump to time `t`, in Unix milliseconds, kept within the timeline.
#[wasm_bindgen]
pub fn seek(t: f64) {
    commands::send(Command::Seek(t));
}

/// Play on, in the direction it last played, or pause.
#[wasm_bindgen(js_name = setPlaying)]
pub fn set_playing(playing: bool) {
    commands::send(Command::SetPlaying(playing));
}

/// Play at `speed` archive milliseconds per second of viewing, if the player offers it.
#[wasm_bindgen(js_name = setSpeed)]
pub fn set_speed(speed: f64) {
    commands::send(Command::SetSpeed(speed));
}

/// The view as last drawn, `undefined` until playback starts: `{ lat, lng, zoom, t, newest,
/// playing, speed, basemap }`, as [`View`].
#[wasm_bindgen]
pub fn view() -> JsValue {
    commands::view().map_or(JsValue::UNDEFINED, |view| to_js(&view))
}

/// Call `callback` with the view, as [`view`] returns it, each frame it changes; synchronously,
/// so a map following it draws in the same frame.
#[wasm_bindgen(js_name = onView)]
pub fn on_view(callback: js_sys::Function) {
    commands::watch(move |view| {
        let _ = callback.call1(&JsValue::NULL, &to_js(view));
    });
}

/// Put `element`, a web map following the view, under the timelapse, showing through
/// unpainted canvas, with `credit` (Markdown links in plain text) in the map's corner; or none.
/// The player sizes and places the element over its drawing area and hides it while the
/// basemap is toggled off.
#[wasm_bindgen(js_name = setBasemap)]
pub fn set_basemap(element: Option<web_sys::HtmlElement>, credit: String) {
    let Some(element) = element else { return commands::set_basemap(None) };
    let placed = Cell::new(None);
    let place = move |at: Option<Placement>| {
        if placed.replace(Some(at)) == Some(at) {
            return;
        }
        let style = match at {
            None => "display: none".to_owned(),
            Some(([left, top, width, height], z)) => format!(
                "position: absolute; left: {left}px; top: {top}px; width: {width}px; height: {height}px; z-index: {z}; pointer-events: none"
            ),
        };
        let _ = element.set_attribute("style", &style);
        CONTAINER.with_borrow(|container| {
            if let Some(container) = container
                && element.parent_element().as_ref() != Some(container)
            {
                let _ = container.append_child(&element);
            }
        });
    };
    commands::set_basemap(Some(Basemap { place: Box::new(place), credit }));
}

/// Level-0 tile `x`/`y` at the playback time: resolves to its RGBA, 1000 × 1000 pixels row
/// by row, once its pages have loaded; all transparent where nothing is painted.
#[wasm_bindgen]
pub fn tile(x: u16, y: u16) -> js_sys::Promise {
    js_sys::Promise::new(&mut |resolve, _reject| {
        let done = move |rgba: Vec<u8>| {
            let _ = resolve.call1(&JsValue::NULL, &js_sys::Uint8Array::from(rgba.as_slice()));
        };
        commands::send(Command::Tile { x, y, done: Box::new(done) });
    })
}

/// `view` as a plain object.
fn to_js(view: &View) -> JsValue {
    let object = js_sys::Object::new();
    let fields = [
        ("lat", view.place.lat.into()),
        ("lng", view.place.lng.into()),
        ("zoom", view.place.zoom.into()),
        ("t", view.t.into()),
        ("newest", view.newest.into()),
        ("playing", view.playing.into()),
        ("speed", view.speed.into()),
        ("basemap", view.basemap.into()),
    ];
    for (key, value) in fields {
        let _ = js_sys::Reflect::set(&object, &key.into(), &value);
    }
    object.into()
}

/// Play the timelapses at `sources` (URL paths such as `/data`), oldest first, as one
/// timeline on `canvas`; one that holds no timelapse is left out. A crash after
/// starting is reported to `on_error` with its message; a failure to start rejects.
#[wasm_bindgen]
pub async fn start(
    canvas: web_sys::HtmlCanvasElement,
    sources: Vec<String>,
    on_error: js_sys::Function,
) -> Result<(), JsValue> {
    std::panic::set_hook(Box::new(move |info| {
        let _ = on_error.call1(&JsValue::NULL, &format!("The player crashed: {info}").into());
    }));
    eframe::WebRunner::new()
        .start(
            canvas,
            eframe::WebOptions::default(),
            Box::new(move |cc| {
                CONTAINER.set(cc.embedded_views().container().ok());
                Ok(Box::new(crate::app::PlayerApp::new(cc, &sources)))
            }),
        )
        .await
}
