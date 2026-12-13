//! The browser entry point. `apps/timelapse` builds this crate with wasm-bindgen and calls
//! [`start`] from its page.

use wasm_bindgen::prelude::*;

use crate::commands::{self, FlyTo};

/// Move the view to `lat`/`lng` (degrees) at web-map zoom `zoom`, as in Wplace's links: along
/// MapLibre's `flyTo` curve when `animate`, else at once. Takes effect once the player draws.
#[wasm_bindgen(js_name = flyTo)]
pub fn fly_to(lat: f64, lng: f64, zoom: f64, animate: bool) {
    commands::fly_to(FlyTo {
        lat,
        lng,
        zoom,
        animate,
    });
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
        let _ = on_error.call1(
            &JsValue::NULL,
            &format!("The player crashed: {info}").into(),
        );
    }));
    eframe::WebRunner::new()
        .start(
            canvas,
            eframe::WebOptions::default(),
            Box::new(move |cc| Ok(Box::new(crate::app::PlayerApp::new(cc, &sources)))),
        )
        .await
}
