//! `wpa-player [<timelapse dir or URL>...]` opens the player (default: `timelapse`). Several
//! timelapses play as one timeline, oldest first (see `wpa_player::chain`).
//! `wpa-player <sources> --frame out.png [--at start|end|<unix ms>] [--size 1600x900]
//! [--center X,Y --zoom Z] [--heat activity|contested] [--window day|week|month|all] [--grid]`
//! renders one frame without a window: fitted to the timelapse's tiles, or centred on canvas
//! pixel `X,Y` at `Z` screen pixels per canvas pixel, with the layers asked for over it.
//!
//! The web player starts from `wpa_player::web::start` instead (see `apps/timelapse`).

#[cfg(not(target_arch = "wasm32"))]
fn main() -> anyhow::Result<()> {
    use anyhow::{Context, bail};
    use wpa_player::camera::Camera;
    use wpa_player::headless::{self, At};
    use wpa_player::heat::{Heat, Layers, Window};

    let mut sources = Vec::new();
    let (mut frame, mut at, mut size) = (None, At::End, [1600, 900]);
    let (mut center, mut zoom, mut layers) = (None, None, Layers::default());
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
            "--center" => {
                let v = value()?;
                let (x, y) = v.split_once(',').context("--center is X,Y")?;
                center = Some([x.parse()?, y.parse()?]);
            }
            "--zoom" => zoom = Some(value()?.parse().context("--zoom takes screen pixels per canvas pixel")?),
            "--heat" => {
                layers.heat = Some(match value()?.as_str() {
                    "activity" => Heat::Activity,
                    "contested" => Heat::Contested,
                    _ => bail!("--heat takes activity or contested"),
                })
            }
            "--window" => {
                layers.window = match value()?.as_str() {
                    "day" => Window::Day,
                    "week" => Window::Week,
                    "month" => Window::Month,
                    "all" => Window::All,
                    _ => bail!("--window takes day, week, month or all"),
                }
            }
            "--grid" => layers.grid = true,
            _ => sources.push(arg),
        }
    }
    if sources.is_empty() {
        sources.push("timelapse".to_owned());
    }
    if let Some(out) = frame {
        let camera = match (center, zoom) {
            (Some(center), Some(zoom)) => Some(Camera { center, zoom }),
            (None, None) => None,
            _ => bail!("--center and --zoom go together"),
        };
        return headless::frame(&sources, at, camera, layers, size, out.as_ref());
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
        Box::new(move |cc| {
            let (slots, decoders) = (wpa_player::gpu::Slots::MAX, wpa_player::pages::MAX_DECODERS);
            Ok(Box::new(wpa_player::app::PlayerApp::new(cc, &sources, &[], slots, decoders)))
        }),
    )
    .map_err(|e| anyhow::anyhow!("{e}"))
}

#[cfg(target_arch = "wasm32")]
fn main() {}
