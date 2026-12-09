//! The browser entry point. `apps/timelapse` builds this crate with wasm-bindgen and calls
//! [`start`] from its page.

use wasm_bindgen::prelude::*;

/// Play the timelapse at `source` (a URL path such as `/data`) on `canvas`. A crash after
/// starting is reported to `on_error` with its message; a failure to start rejects.
#[wasm_bindgen]
pub async fn start(
    canvas: web_sys::HtmlCanvasElement,
    source: String,
    on_error: js_sys::Function,
) -> Result<(), JsValue> {
    std::panic::set_hook(Box::new(move |info| {
        let _ = on_error.call1(&JsValue::NULL, &format!("The player crashed: {info}").into());
    }));
    eframe::WebRunner::new()
        .start(
            canvas,
            eframe::WebOptions::default(),
            Box::new(move |cc| Ok(Box::new(crate::app::PlayerApp::new(cc, &source)))),
        )
        .await
}
