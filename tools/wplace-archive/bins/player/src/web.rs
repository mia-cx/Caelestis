//! The browser entry point. `apps/museum` builds this crate with wasm-bindgen and calls
//! [`start`] from its page; the other bindings carry [`commands`] between the page and the
//! player.

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::ops::Range;

use eframe::egui;
use eframe::egui_wgpu::{WgpuSetup, WgpuSetupCreateNew, WgpuSetupExisting};
use wasm_bindgen::prelude::*;

use crate::commands::{self, Command, Export, Place, Placement, View};
use crate::export::measure::{Measure, Meter, Samples};
use crate::export::{Exporter, Overlay, Source, Video};
use crate::export::plan::{self, Settings};
use crate::gpu::Slots;
use crate::heat::{Heat, Layers, Window};
use crate::loader::{Fetched, Loader};
use crate::pages::{MAX_DECODERS, decoder_budget};
use crate::theme;

thread_local! {
    /// eframe's element for views below the canvas, which the basemap goes in.
    static CONTAINER: RefCell<Option<web_sys::HtmlElement>> = const { RefCell::new(None) };
    /// Requests the page made ahead of the player ([`prime`]).
    static PRIMED: RefCell<HashMap<Request, js_sys::Promise>> = RefCell::default();
    /// The queue frames are drawn through, with WebGPU ([`finished`]).
    static QUEUE: RefCell<Option<wgpu::Queue>> = const { RefCell::new(None) };
}

/// A request by URL and byte range.
type Request = (String, Option<Range<u64>>);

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

/// Go back to `t`, a time the playhead had, in Unix milliseconds: exactly there, even between
/// two snapshots, where [`seek`] lands on the nearest.
#[wasm_bindgen(js_name = returnTo)]
pub fn return_to(t: f64) {
    commands::send(Command::ReturnTo(t));
}

/// Pause and compare the playhead with another available moment.
#[wasm_bindgen(js_name = startComparison)]
pub fn start_comparison() {
    commands::send(Command::StartComparison);
}

/// Keep one side of the map at `at` (Unix milliseconds). Omit it to stop comparing.
#[wasm_bindgen]
pub fn compare(at: Option<f64>, split: f32, pinned_left: bool) {
    let comparison = at.filter(|t| t.is_finite() && split.is_finite()).map(|at| commands::Comparison {
        at,
        split: split.clamp(0.0, 1.0),
        pinned_left,
    });
    commands::send(Command::Compare(comparison));
}

/// Play on, in the direction it last played, or pause.
#[wasm_bindgen(js_name = setPlaying)]
pub fn set_playing(playing: bool) {
    commands::send(Command::SetPlaying(playing));
}

/// Play at `speed` archive milliseconds per second of viewing, from real time to a year a second.
#[wasm_bindgen(js_name = setSpeed)]
pub fn set_speed(speed: f64) {
    commands::send(Command::SetSpeed(speed));
}

/// Loop playback between `from` and `to`, Unix milliseconds, starting from `from`: at either
/// end it holds a moment and starts over, and seeks stay inside. Without `to` it ends at the
/// newest moment; without `from`, a day before `to`. Both are kept within the timeline.
#[wasm_bindgen(js_name = loopSpan)]
pub fn loop_span(from: Option<f64>, to: Option<f64>) {
    commands::send(Command::Loop { from, to });
}

/// Play the timelapses built from someone else's archive before the archive's own, or leave
/// them out of the timeline. They're in until this leaves them out, but for those [`start`]
/// was given as `later`, which are out until this shows them.
#[wasm_bindgen(js_name = setArchives)]
pub fn set_archives(shown: bool) {
    commands::send(Command::SetArchives(shown));
}

/// Draw these layers over the timelapse: `heat` `"activity"`, `"contested"` or anything else
/// for none; `window` `"day"`, `"week"`, `"month"` or `"all"` (another leaves the layers as
/// they are); `opacity` from 0 to 1; the tile grid; and `art`, the timelapse's own opacity
/// from 0 to 1.
#[wasm_bindgen(js_name = setLayers)]
pub fn set_layers(heat: Option<String>, window: &str, opacity: f32, grid: bool, art: f32, flash: bool) {
    let heat = match heat.as_deref() {
        Some("activity") => Some(Heat::Activity),
        Some("contested") => Some(Heat::Contested),
        _ => None,
    };
    let Some(window) = Window::ALL.into_iter().find(|w| window_name(*w) == window) else { return };
    let [opacity, art] = [opacity, art].map(|v| v.clamp(0.0, 1.0));
    commands::send(Command::SetLayers(Layers { heat, window, opacity, grid, art, flash }));
}

/// Draw in the `"day"` or `"night"` theme's colours (another name is night): the map's
/// background, which the page's street map shares, the heat ramp and the control bar;
/// fading to them over `fade_ms` milliseconds, or at once for 0.
#[wasm_bindgen(js_name = setTheme)]
pub fn set_theme(theme: &str, fade_ms: f64) {
    commands::set_theme(look(theme), fade_ms.max(0.0) / 1000.0);
}

/// Draw the control bar in the `"pixel"` style, Wplace's, or the classic one (any other name).
#[wasm_bindgen(js_name = setStyle)]
pub fn set_style(style: &str) {
    commands::set_style(style == "pixel");
}

/// Show the control bar below the map, or hide it and give the map the whole canvas.
#[wasm_bindgen(js_name = setBar)]
pub fn set_bar(shown: bool) {
    commands::set_bar(shown);
}

/// The `"day"` or `"night"` theme's heat ramp, low to high, as CSS hex colours in sRGB; the
/// player blends between them in linear light (CSS `in srgb-linear`).
#[wasm_bindgen]
pub fn ramp(theme: &str) -> Vec<String> {
    let ramp = theme::palette(look(theme)).ramp;
    ramp.iter().map(|[r, g, b, _]| format!("#{r:02x}{g:02x}{b:02x}")).collect()
}

/// egui's theme for a theme as the page names it: day is light, anything else night (dark).
fn look(theme: &str) -> egui::Theme {
    if theme == "day" { egui::Theme::Light } else { egui::Theme::Dark }
}

/// The view as last drawn, `undefined` until playback starts, as [`View`]: `{ sources, lat, lng, zoom,
/// t, newest, comparison, window: [from, to], span: [from, to] | null, playing, speed, loading, layers: { heat, window, opacity, grid, art, flash }, legend, credit
/// }`, with `heat` and `window` named as [`set_layers`] takes them; `legend` `null` or `{
/// title, low, high, top, perPixel, since }`: what the ramp measures, the values at its ends
/// as labelled, the top's value, and for contested when counting began (Unix milliseconds) or
/// `null`; and `credit` `null` or, while someone else's archive plays, `{ name, url,
/// maintainer, maintainerUrl, note }`.
#[wasm_bindgen]
pub fn view() -> JsValue {
    commands::view().map_or(JsValue::UNDEFINED, |view| to_js(&view))
}

/// How many frames the player has drawn, for the page to pace them.
#[wasm_bindgen]
pub fn frames() -> u32 {
    commands::frames()
}

/// Whether the page finds that frames take this machine longer than a screen shows them.
#[wasm_bindgen(js_name = setSlow)]
pub fn set_slow(slow: bool) {
    crate::turn::set_slow(slow);
}

/// Resolves once the graphics chip has finished every frame drawn so far with WebGPU;
/// `undefined` with WebGL2, whose context the page asks itself.
#[wasm_bindgen]
pub fn finished() -> Option<js_sys::Promise> {
    let queue = QUEUE.with_borrow(Clone::clone)?;
    Some(js_sys::Promise::new(&mut |resolve, _| {
        let resolve = Resolve(resolve);
        queue.on_submitted_work_done(move || resolve.call(true));
    }))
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
/// unpainted canvas; or, for `undefined`, none, hiding the one before. The player sizes and
/// places the element over its drawing area.
#[wasm_bindgen(js_name = setBasemap)]
pub fn set_basemap(element: Option<web_sys::HtmlElement>) {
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
    commands::set_basemap(Some(Box::new(place)));
}

/// Export settings, as the page writes them: `{ area: { x: [from, to], y: [from, to] },
/// format: "png" | "webp" | "apng" | "gif" | "awebp" | "mp4", level, scale, timestamp, time }`,
/// the area in canvas pixels and `time` either `{ at }` or `{ from, to, fps, timing: { seconds } | {
/// speed } }` in Unix milliseconds ([`Settings`]).
fn settings(value: &JsValue) -> Result<Settings, JsError> {
    let json = js_sys::JSON::stringify(value).map_err(|_| JsError::new("the settings aren't JSON"))?;
    serde_json::from_str(&String::from(json)).map_err(|e| JsError::new(&format!("the settings don't read: {e}")))
}

/// What exporting with `settings` (as [`exportArea`](export_area) takes them) gives: `{
/// samples: { x: [from, to], y: [from, to] }, levels: [{ level, width, height }], scales, fps,
/// width, height, frames, seconds, error }`: the samples exported at the level, its edges
/// rounded outward; the levels and upscales on offer for the area and format, with each
/// level's size; the frame rates on
/// offer; the output's size including the timestamp and `credit_height` rows of credits;
/// its frame times before identical frames merge; about how long it plays; and why it can't be exported, or `null`.
#[wasm_bindgen(js_name = exportPlan)]
pub fn export_plan(settings: JsValue, credit_height: Option<u32>) -> Result<JsValue, JsError> {
    let settings = self::settings(&settings)?;
    let credit_height = credit_height.unwrap_or_default();
    let area = settings.area.on_canvas();
    let levels: js_sys::Array = plan::levels(area, settings.format)
        .map(|level| {
            let at = area.at_level(level);
            object([("level", level.into()), ("width", at.width().into()), ("height", at.height().into())])
        })
        .collect();
    let scales: js_sys::Array = plan::scales(settings.samples(), settings.format).map(JsValue::from).collect();
    let fps: js_sys::Array = settings.format.rates().iter().copied().map(JsValue::from).collect();
    let [width, height] = settings.size(credit_height);
    let samples = settings.samples();
    let pair = |[a, b]: [u32; 2]| js_sys::Array::of2(&a.into(), &b.into()).into();
    Ok(object([
        ("samples", object([("x", pair(samples.x)), ("y", pair(samples.y))])),
        ("levels", levels.into()),
        ("scales", scales.into()),
        ("fps", fps.into()),
        ("width", width.into()),
        ("height", height.into()),
        ("frames", (settings.frames() as f64).into()),
        ("seconds", settings.seconds().into()),
        ("error", settings.check(credit_height).err().map_or(JsValue::NULL, JsValue::from)),
    ]))
}

/// Export the selection as `settings` describe it (see [`settings`]): resolves to the file's
/// bytes, or rejects with why there are none, [`CANCELLED`](commands::CANCELLED) if
/// [`cancel_export`] stopped it. `basemap` is the street map under the selection, straight
/// RGBA a pixel a sample at the level; `credit` an RGBA image `credit_width` pixels wide laid
/// below the art and optional timestamp. `on_progress` hears the frame times written and how many there are.
/// Starting another export cancels this one.
///
/// An MP4 resolves to no bytes: the page encodes it. `on_frame` hears each distinct frame as
/// RGBA, when it starts and how long it lasts in milliseconds, and the export waits while
/// `is_ready` returns false.
#[wasm_bindgen(js_name = exportArea)]
pub fn export_area(
    settings: JsValue,
    basemap: Option<Vec<u8>>,
    credit: Option<Vec<u8>>,
    credit_width: u32,
    on_progress: js_sys::Function,
    on_frame: Option<js_sys::Function>,
    is_ready: Option<js_sys::Function>,
) -> Result<js_sys::Promise, JsError> {
    let settings = self::settings(&settings)?;
    let mut video = on_frame.zip(is_ready).map(|(on_frame, is_ready)| Video {
        frame: Box::new(move |rgba, starts, lasts| {
            let rgba = js_sys::Uint8Array::from(rgba.as_slice());
            let _ = on_frame.call3(&JsValue::NULL, &rgba, &(starts as f64).into(), &lasts.into());
        }),
        // A page whose encoder failed isn't waited for: it cancels the export.
        ready: Box::new(move || is_ready.call0(&JsValue::NULL).is_ok_and(|ready| ready.is_truthy())),
    });
    let mut basemap = basemap;
    let mut credit = overlay(credit, credit_width);
    Ok(js_sys::Promise::new(&mut |resolve, reject| {
        let progress = {
            let on_progress = on_progress.clone();
            move |frame: u64, of: u64| {
                let _ = on_progress.call2(&JsValue::NULL, &(frame as f64).into(), &(of as f64).into());
            }
        };
        let done = move |result: Result<Vec<u8>, String>| {
            let _ = match result {
                Ok(file) => resolve.call1(&JsValue::NULL, &js_sys::Uint8Array::from(file.as_slice())),
                Err(error) => reject.call1(&JsValue::NULL, &js_sys::Error::new(&error)),
            };
        };
        commands::send(Command::Export(Export {
            settings: settings.clone(),
            basemap: basemap.take(),
            credit: credit.take(),
            video: video.take(),
            progress: Box::new(progress),
            done: Box::new(done),
        }));
    }))
}

/// A credit banner of `rgba` pixels, `width` a row.
fn overlay(rgba: Option<Vec<u8>>, width: u32) -> Option<Overlay> {
    let rgba = rgba.filter(|_| width > 0)?;
    Some(Overlay { size: [width, (rgba.len() / 4) as u32 / width], rgba })
}

/// Measure the file [`export_area`] would make of the same `settings`, `basemap` and `credit`
/// from the timelapses at `sources` ([`View::sources`]): about its size in bytes, or an error
/// saying why there is none. It works without pause but to let its fetches land, so it belongs
/// in a worker, which the page ends to stop it.
///
/// An MP4 comes to 0 once the page has every frame to encode. `on_frame` hears each as RGBA,
/// whether to encode it whole rather than from the one before, and how many frames its bytes
/// count for, while `is_ready` returns true.
#[wasm_bindgen(js_name = measureFile)]
pub async fn measure_file(
    settings: JsValue,
    sources: Vec<String>,
    basemap: Option<Vec<u8>>,
    credit: Option<Vec<u8>>,
    credit_width: u32,
    on_frame: Option<js_sys::Function>,
    is_ready: Option<js_sys::Function>,
) -> Result<f64, JsError> {
    let settings = self::settings(&settings)?;
    let video = on_frame.zip(is_ready).map(|(on_frame, is_ready)| Samples {
        frame: Box::new(move |rgba, whole, counts| {
            let rgba = js_sys::Uint8Array::from(rgba.as_slice());
            let _ = on_frame.call3(&JsValue::NULL, &rgba, &whole.into(), &counts.into());
        }),
        ready: Box::new(move || is_ready.call0(&JsValue::NULL).is_ok_and(|ready| ready.is_truthy())),
    });
    let mut chain = Vec::with_capacity(sources.len());
    for base in sources {
        let mut loader = Loader::new(&base, || {});
        loader.manifest();
        let manifest = loop {
            let manifest = loader.drain().into_iter().find_map(|fetched| match fetched {
                Fetched::Manifest(manifest) => Some(manifest),
                _ => None,
            });
            if let Some(manifest) = manifest {
                break manifest.map_err(|error| JsError::new(&format!("{error:#}")))?;
            }
            tick().await;
        };
        chain.push(Source { base, manifest: manifest.ok_or_else(|| JsError::new("The timelapse is gone."))? });
    }
    let exporter = Exporter::new(settings, chain, basemap, overlay(credit, credit_width), || {});
    let mut meter = Meter::new(exporter.map_err(|error| JsError::new(&error))?, video);
    loop {
        match meter.step(MEASURE_FOR) {
            Measure::Working => tick().await,
            Measure::Done(bytes) => return Ok(bytes as f64),
            Measure::Failed(error) => return Err(JsError::new(&error)),
        }
    }
}

/// How long a measurement works before it lets what it fetched land.
const MEASURE_FOR: std::time::Duration = std::time::Duration::from_millis(25);

#[wasm_bindgen(inline_js = "export const tick = () => new Promise((done) => setTimeout(done))")]
extern "C" {
    /// Lets the browser do what waits: finished fetches and decodes come in.
    async fn tick();
}

/// Stop the export under way, if any; its promise rejects.
#[wasm_bindgen(js_name = cancelExport)]
pub fn cancel_export() {
    commands::send(Command::CancelExport);
}

/// `window` as [`set_layers`] names it.
fn window_name(window: Window) -> &'static str {
    match window {
        Window::Day => "day",
        Window::Week => "week",
        Window::Month => "month",
        Window::All => "all",
    }
}

/// A plain object of `fields`.
fn object<const N: usize>(fields: [(&str, JsValue); N]) -> JsValue {
    let object = js_sys::Object::new();
    for (key, value) in fields {
        let _ = js_sys::Reflect::set(&object, &key.into(), &value);
    }
    object.into()
}

/// `view` as a plain object, as [`view`] describes it.
fn to_js(view: &View) -> JsValue {
    let Layers { heat, window, opacity, grid, art, flash } = view.layers;
    let heat = match heat {
        Some(Heat::Activity) => "activity".into(),
        Some(Heat::Contested) => "contested".into(),
        None => JsValue::NULL,
    };
    let layers = object([
        ("heat", heat),
        ("window", window_name(window).into()),
        ("opacity", opacity.into()),
        ("grid", grid.into()),
        ("art", art.into()),
        ("flash", flash.into()),
    ]);
    let legend = view.legend.map_or(JsValue::NULL, |legend| {
        object([
            ("title", legend.title().into()),
            ("low", legend.label(0.0).into()),
            ("high", legend.label(1.0).into()),
            ("top", legend.top.into()),
            ("perPixel", legend.per_pixel.into()),
            ("since", legend.since_ms.map_or(JsValue::NULL, |ms| (ms as f64).into())),
        ])
    });
    let credit = view.credit.as_ref().map_or(JsValue::NULL, |source| {
        object([
            ("name", source.name.as_str().into()),
            ("url", source.url.as_str().into()),
            ("maintainer", source.maintainer.as_str().into()),
            ("maintainerUrl", source.maintainer_url.as_str().into()),
            ("note", source.note.as_str().into()),
        ])
    });
    let pair = |[from, to]: [f64; 2]| -> JsValue { js_sys::Array::of2(&from.into(), &to.into()).into() };
    object([
        ("sources", view.sources.iter().map(JsValue::from).collect::<js_sys::Array>().into()),
        ("lat", view.place.lat.into()),
        ("lng", view.place.lng.into()),
        ("zoom", view.place.zoom.into()),
        ("t", view.t.into()),
        ("comparison", view.comparison.map_or(JsValue::NULL, |pin| object([
            ("at", pin.at.into()),
            ("pinnedLeft", pin.pinned_left.into()),
        ]))),
        ("newest", view.newest.into()),
        ("clock", view.clock.into()),
        ("window", pair(view.window)),
        ("span", view.span.map_or(JsValue::NULL, pair)),
        ("playing", view.playing.into()),
        ("popup", view.popup.into()),
        ("speed", view.speed.into()),
        ("loading", view.loading.into()),
        ("layers", layers),
        ("legend", legend),
        ("credit", credit),
    ])
}

/// Hand the player a request the page made ahead of it: `bytes` resolves to the body of
/// `url`, or of its bytes `start` to `end` (exclusive), as a `Uint8Array`, or to `null` when
/// there is none, and rejects with why it failed. The player's first request for the same
/// takes it instead of fetching.
#[wasm_bindgen]
pub fn prime(url: String, start: Option<f64>, end: Option<f64>, bytes: js_sys::Promise) {
    let range = start.zip(end).map(|(start, end)| start as u64..end as u64);
    PRIMED.with_borrow_mut(|primed| primed.insert((url, range), bytes));
}

/// What the page fetched ahead for `url`, or `range` of it ([`prime`]), taken: the bytes,
/// `None` when there are none.
pub(crate) fn primed(
    url: &str,
    range: &Option<Range<u64>>,
) -> Option<impl Future<Output = anyhow::Result<Option<Vec<u8>>>> + use<>> {
    let promise = PRIMED.with_borrow_mut(|primed| primed.remove(&(url.to_owned(), range.clone())))?;
    Some(async move {
        let value = wasm_bindgen_futures::JsFuture::from(promise).await.map_err(|error| {
            let message = error.dyn_into::<js_sys::Error>().map_or_else(|e| format!("{e:?}"), |e| e.message().into());
            anyhow::anyhow!("{message}")
        })?;
        Ok((!value.is_null()).then(|| value.unchecked_into::<js_sys::Uint8Array>().to_vec()))
    })
}

/// A canvas can't switch context types. Get the device before claiming the canvas so even
/// a browser that offers an adapter but refuses the device can still use WebGL2.
async fn webgpu(canvas: &web_sys::HtmlCanvasElement, setup: &WgpuSetupCreateNew) -> Option<WgpuSetupExisting> {
    let instance = wgpu::Instance::new(wgpu::InstanceDescriptor {
        backends: wgpu::Backends::BROWSER_WEBGPU,
        ..wgpu::InstanceDescriptor::new_without_display_handle()
    });
    let adapter = instance
        .request_adapter(&wgpu::RequestAdapterOptions {
            power_preference: setup.power_preference,
            ..Default::default()
        })
        .await
        .ok()?;
    let (device, queue) = adapter.request_device(&(setup.device_descriptor)(&adapter)).await.ok()?;
    // A browser that can't make the device still resolves with one, already lost, and may
    // report the loss in a later task.
    let lost = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    device.set_device_lost_callback({
        let lost = lost.clone();
        move |_, _| lost.store(true, std::sync::atomic::Ordering::Relaxed)
    });
    let works = round_trip(&device).await;
    if !works || lost.load(std::sync::atomic::Ordering::Relaxed) || !matches!(canvas.get_context("webgpu"), Ok(Some(_))) {
        device.destroy();
        return None;
    }
    Some(WgpuSetupExisting { instance, adapter, device, queue })
}

/// Makes `canvas`'s WebGL2 context, which eframe then gets back: without the multisampling,
/// depth and stencil buffers a context has by default, which the player never uses, and
/// keeping its pixels between frames. If the
/// browser loses it, the map stops ([`crate::gl::LOST`]) and the page says so.
fn claim_webgl2(canvas: &web_sys::HtmlCanvasElement) {
    let attributes = web_sys::WebGlContextAttributes::new();
    attributes.set_antialias(false);
    attributes.set_depth(false);
    attributes.set_stencil(false);
    // The map redraws only what changed while its view holds still (`kept.rs`).
    attributes.set_preserve_drawing_buffer(true);
    // Without WebGL2 eframe's own request fails too, and says so.
    let _ = canvas.get_context_with_context_options("webgl2", &attributes);
    let lost = wasm_bindgen::closure::Closure::<dyn FnMut()>::new(|| {
        crate::gl::LOST.set(true);
        // Playing on would only decode and draw for nothing.
        set_playing(false);
        crate::commands::fail("The browser stopped the map's graphics. Reload the page to see it again.");
    });
    let _ = canvas.add_event_listener_with_callback("webglcontextlost", lost.as_ref().unchecked_ref());
    // The listener lives as long as the page.
    lost.forget();
}

/// A promise's `resolve`, which wgpu wants `Send`; this wasm build has a single thread.
struct Resolve(js_sys::Function);
// SAFETY: without wasm atomics nothing runs on another thread.
unsafe impl Send for Resolve {}
impl Resolve {
    fn call(self, value: bool) {
        let _ = self.0.call1(&JsValue::NULL, &value.into());
    }
}

/// Whether `device` maps a small buffer: a lost device can't, and the mapping completes
/// only after the GPU process has answered, so a loss it reported first has arrived too.
async fn round_trip(device: &wgpu::Device) -> bool {
    let probe = device.create_buffer(&wgpu::BufferDescriptor {
        label: Some("device probe"),
        size: wgpu::MAP_ALIGNMENT,
        usage: wgpu::BufferUsages::MAP_READ,
        mapped_at_creation: false,
    });
    let mapped = js_sys::Promise::new(&mut |resolve, _| {
        let resolve = Resolve(resolve);
        probe.map_async(wgpu::MapMode::Read, .., move |result| resolve.call(result.is_ok()));
    });
    wasm_bindgen_futures::JsFuture::from(mapped).await.is_ok_and(|mapped| mapped.is_truthy())
}

#[wasm_bindgen(inline_js = "export const device_memory = () => navigator.deviceMemory")]
extern "C" {
    /// The machine's memory in gigabytes, rounded, where the browser says.
    fn device_memory() -> Option<f64>;
}

/// What the screen and the machine leave the player: slot pools for it in physical pixels, the largest
/// drawing area the player can get, and the bytes of decoders for its size in points. Both
/// cover at least `canvas`: zooming the page out lowers the pixel ratio but not the screen's
/// size in CSS pixels. For a screen the browser won't name, the most of each.
fn for_screen(canvas: &web_sys::HtmlCanvasElement) -> (Slots, usize) {
    let window = web_sys::window().expect("the player runs in a window");
    let ratio = window.device_pixel_ratio();
    let Ok(screen) = window.screen().and_then(|screen| Ok([screen.width()?, screen.height()?])) else {
        return (Slots::MAX, MAX_DECODERS);
    };
    let shown = [canvas.client_width(), canvas.client_height()];
    let points = [0, 1].map(|axis| f64::from(screen[axis].max(shown[axis])));
    (Slots::for_screen(points.map(|points| points * ratio)), decoder_budget(points, device_memory()))
}

/// Play the timelapses at `sources` (URL paths such as `/data`), oldest first, as one
/// timeline on `canvas`; one that holds no timelapse is left out. `later` are timelapses
/// built from someone else's archive, fetched only once [`set_archives`] shows them. A crash,
/// or no timelapse to play (as when no manifest loads), is reported to `on_error` with its
/// message; a failure to start the page's canvas with either WebGPU or WebGL2 rejects.
#[wasm_bindgen]
pub async fn start(
    canvas: web_sys::HtmlCanvasElement,
    sources: Vec<String>,
    later: Vec<String>,
    on_error: js_sys::Function,
) -> Result<(), JsValue> {
    let failed = on_error.clone();
    crate::commands::on_failure(move |message| {
        let _ = failed.call1(&JsValue::NULL, &message.into());
    });
    std::panic::set_hook(Box::new(move |info| {
        let _ = on_error.call1(&JsValue::NULL, &format!("The player crashed: {info}").into());
    }));
    // The decode workers load their module while the manifests and indexes come in.
    crate::decode::start();
    let mut options = eframe::WebOptions::default();
    if let Some(gpu) = webgpu(&canvas, &WgpuSetupCreateNew::without_display_handle()).await {
        options.renderer = eframe::Renderer::Wgpu;
        QUEUE.set(Some(gpu.queue.clone()));
        options.wgpu_options.wgpu_setup = WgpuSetup::Existing(gpu);
    } else {
        claim_webgl2(&canvas);
        options.renderer = eframe::Renderer::Glow;
        options.webgl_context_option = eframe::WebGlContextOption::WebGl2;
    }
    let (slots, decoders) = for_screen(&canvas);
    eframe::WebRunner::new()
        .start(
            canvas,
            options,
            Box::new(move |cc| {
                CONTAINER.set(cc.embedded_views().container().ok());
                Ok(Box::new(crate::app::PlayerApp::new(cc, &sources, &later, slots, decoders)))
            }),
        )
        .await
        .map_err(|error| format!("no graphics: {}", error.as_string().unwrap_or_else(|| format!("{error:?}"))).into())
}
