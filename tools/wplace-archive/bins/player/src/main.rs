//! `wpa-player [<timelapse dir or URL>]` opens the player (default: `timelapse`).
//! `wpa-player <source> --frame out.png [--at start|end|<unix ms>] [--size 1600x900]`
//! renders one frame without a window.
//!
//! On the web the timelapse comes from the page's `?src=` (default: `timelapse`).

#[cfg(not(target_arch = "wasm32"))]
fn main() -> anyhow::Result<()> {
    use anyhow::Context;
    use wpa_player::headless::{self, At};

    let mut source = "timelapse".to_owned();
    let (mut frame, mut at, mut size) = (None, At::End, [1600, 900]);
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        let mut value = || args.next().with_context(|| format!("{arg} needs a value"));
        match arg.as_str() {
            "--frame" => frame = Some(value()?),
            "--at" => {
                at = match value()?.as_str() {
                    "start" => At::Start,
                    "end" => At::End,
                    ms => At::Ms(ms.parse().context("--at takes start, end or Unix milliseconds")?),
                }
            }
            "--size" => {
                let v = value()?;
                let (w, h) = v.split_once('x').context("--size is WIDTHxHEIGHT")?;
                size = [w.parse()?, h.parse()?];
            }
            _ => source = arg,
        }
    }
    if let Some(out) = frame {
        return headless::frame(&source, at, size, out.as_ref());
    }
    let options = eframe::NativeOptions {
        viewport: eframe::egui::ViewportBuilder::default()
            .with_title("Wplace timelapse")
            .with_inner_size([1280.0, 800.0]),
        ..Default::default()
    };
    eframe::run_native(
        "wpa-player",
        options,
        Box::new(move |cc| Ok(Box::new(wpa_player::app::PlayerApp::new(cc, &source)))),
    )
    .map_err(|e| anyhow::anyhow!("{e}"))
}

#[cfg(target_arch = "wasm32")]
fn main() {
    use wasm_bindgen::JsCast;

    std::panic::set_hook(Box::new(|info| show_error(&format!("The player crashed: {info}"))));
    let window = web_sys::window().expect("a browser window");
    let has_webgpu = js_sys::Reflect::has(&window.navigator(), &"gpu".into()).unwrap_or(false);
    if !has_webgpu {
        let origin = window.location().origin().unwrap_or_default();
        return show_error(&format!(
            "This player needs WebGPU, and this browser doesn't offer it here.\n\n\
             Browsers only allow WebGPU on https or localhost pages. To use {origin}, add it to \
             chrome://flags/#unsafely-treat-insecure-origin-as-secure and relaunch."
        ));
    }
    let source = window
        .location()
        .search()
        .ok()
        .and_then(|search| web_sys::UrlSearchParams::new_with_str(&search).ok())
        .and_then(|params| params.get("src"))
        .unwrap_or_else(|| "timelapse".to_owned());
    let canvas = window
        .document()
        .and_then(|document| document.get_element_by_id("player"))
        .and_then(|element| element.dyn_into::<web_sys::HtmlCanvasElement>().ok())
        .expect("a <canvas id=\"player\">");
    wasm_bindgen_futures::spawn_local(async move {
        let started = eframe::WebRunner::new()
            .start(
                canvas,
                eframe::WebOptions::default(),
                Box::new(move |cc| Ok(Box::new(wpa_player::app::PlayerApp::new(cc, &source)))),
            )
            .await;
        if let Err(error) = started {
            show_error(&format!("The player couldn't start: {error:?}"));
        }
    });
}

/// Replace the page with `message`, so a failure is never just a blank page.
#[cfg(target_arch = "wasm32")]
fn show_error(message: &str) {
    web_sys::console::error_1(&message.into());
    let Some(document) = web_sys::window().and_then(|window| window.document()) else { return };
    let (Some(body), Ok(text)) = (document.body(), document.create_element("pre")) else { return };
    text.set_text_content(Some(message));
    let _ = text.set_attribute(
        "style",
        "margin: 0; padding: 24px; color: #d8d8d8; font: 14px/1.5 ui-monospace, monospace; white-space: pre-wrap",
    );
    body.set_inner_html("");
    let _ = body.append_child(&text);
}
