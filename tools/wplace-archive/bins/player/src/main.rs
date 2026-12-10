//! `wpa-player [<timelapse dir or URL>...]` opens the player (default: `timelapse`). Several
//! timelapses play as one timeline, oldest first (see `wpa_player::chain`).
//! `wpa-player <sources> --frame out.png [--at start|end|<unix ms>] [--size 1600x900]`
//! renders one frame without a window.
//!
//! The web player starts from `wpa_player::web::start` instead (see `apps/timelapse`).

#[cfg(not(target_arch = "wasm32"))]
fn main() -> anyhow::Result<()> {
    use anyhow::Context;
    use wpa_player::headless::{self, At};

    let mut sources = Vec::new();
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
            _ => sources.push(arg),
        }
    }
    if sources.is_empty() {
        sources.push("timelapse".to_owned());
    }
    if let Some(out) = frame {
        return headless::frame(&sources, at, size, out.as_ref());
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
        Box::new(move |cc| Ok(Box::new(wpa_player::app::PlayerApp::new(cc, &sources)))),
    )
    .map_err(|e| anyhow::anyhow!("{e}"))
}

#[cfg(target_arch = "wasm32")]
fn main() {}
