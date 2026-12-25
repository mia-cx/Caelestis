//! Decoding segments off the thread that draws, a segment at a time per worker. The loader
//! keeps the segments waiting for a decoder and hands each free worker ([`free`]) the most
//! urgent one ([`decode`]), so what the view needs now never waits behind a queue.
//!
//! On the web each worker is a web worker running a second instance of this same wasm module,
//! handed over compiled, which calls [`open_segment`]: the WebP keyframe, the zstd events, and
//! what each event changes. A lossy keyframe (a mip's) decodes with the browser's own WebP decoder
//! where it has one (`webp.js`, which states how near it comes), and with image-webp
//! elsewhere, as every keyframe does natively. The decoder comes back as plain arrays,
//! transferred, and the main thread only copies them in ([`Decoder::from_flat`]), a bounded
//! amount a frame ([`settle`]). The pool starts with the player ([`start`]),
//! so the workers have instantiated the module by the time the first segment arrives. A worker that
//! can't start (its module fails to load, or the wasm to instantiate) fails every decode
//! waiting on the workers, and decoding moves to the page's thread, a segment a frame.
//!
//! Natively each decode runs on a thread of its own, as many at once as there are workers.

use std::sync::Arc;

use wpa_codec::Decoder;

/// Workers at most: decoding a view's pages in parallel without crowding out the page.
const MAX_WORKERS: usize = 4;

/// The workers to start: one fewer than the cores, between one and [`MAX_WORKERS`].
fn workers(cores: usize) -> usize {
    cores.saturating_sub(1).clamp(1, MAX_WORKERS)
}

#[cfg(not(target_arch = "wasm32"))]
mod native {
    use std::sync::LazyLock;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use super::*;

    static WORKERS: LazyLock<usize> =
        LazyLock::new(|| workers(std::thread::available_parallelism().map_or(2, usize::from)));
    /// Decodes running.
    static BUSY: AtomicUsize = AtomicUsize::new(0);

    /// Nothing to start natively: a decode spawns its thread.
    pub fn start() {}

    /// How many more segments may start decoding now.
    pub fn free() -> usize {
        WORKERS.saturating_sub(BUSY.load(Ordering::Acquire))
    }

    /// Decode a segment on a thread of its own and hand the decoder to `done` there.
    pub fn decode(
        bytes: Vec<u8>,
        palette: Arc<[[u8; 4]]>,
        done: impl FnOnce(anyhow::Result<Decoder>) + Send + 'static,
    ) {
        BUSY.fetch_add(1, Ordering::AcqRel);
        std::thread::spawn(move || {
            let decoder = wpa_codec::Parts::decode(&bytes, &palette).and_then(Decoder::from_parts);
            // Free before `done`, which may wake a loader to hand this worker the next.
            BUSY.fetch_sub(1, Ordering::AcqRel);
            done(decoder);
        });
    }
}

#[cfg(not(target_arch = "wasm32"))]
pub use native::{decode, free, start};

#[cfg(target_arch = "wasm32")]
mod web {
    use std::cell::RefCell;
    use std::collections::{HashMap, VecDeque};

    use js_sys::{Array, Float64Array, Uint8Array, Uint32Array};
    use js_sys::{Object, Reflect};
    use wasm_bindgen::prelude::*;
    use wpa_codec::{Flat, Parts};

    use super::*;

    /// Bytes of opened segments a frame copies in on the page's thread: about two
    /// colour pages, a few milliseconds.
    const SETTLE_BUDGET: usize = 8 << 20;

    #[wasm_bindgen(inline_js = r#"
export function cores() {
  return navigator.hardwareConcurrency || 2
}

// A module worker that loads this same wasm-bindgen module, from the snippet's own URL
// (snippets/<crate>/inline0.js beside wpa_player.js), around `module`, the wasm this page
// compiled, and decodes what it is sent. One that
// can't start says so with `failed`: its module didn't load (an error event), or the wasm
// didn't instantiate.
export function spawn(receive, module) {
  const glue = new URL('../../wpa_player.js', import.meta.url).href
  const source = `import init, { open_segment } from ${JSON.stringify(glue)}
let ready
onmessage = async ({ data: { module, id, bytes, palette } }) => {
  if (module) {
    ready = init({ module_or_path: module })
    ready.catch((error) => postMessage({ failed: true, error: String(error) }))
    return
  }
  try {
    await ready
    const { arrays, ...segment } = await open_segment(new Uint8Array(bytes), new Uint8Array(palette))
    postMessage({ id, arrays, ...segment }, arrays.map((array) => array.buffer))
  } catch (error) {
    postMessage({ id, error: String(error) })
  }
}`
  const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))
  const worker = new Worker(url, { type: 'module' })
  worker.onmessage = ({ data }) => receive(data)
  worker.onerror = (event) => receive({ failed: true, error: event.message || 'A decode worker failed to start.' })
  worker.postMessage({ module })
  return worker
}

export function terminate(worker) {
  worker.terminate()
}

export function post(worker, id, bytes, palette) {
  worker.postMessage({ id, bytes: bytes.buffer, palette: palette.buffer }, [bytes.buffer, palette.buffer])
}
"#)]
    extern "C" {
        fn cores() -> u32;
        #[wasm_bindgen(catch)]
        fn spawn(receive: &Closure<dyn FnMut(JsValue)>, module: &JsValue) -> Result<JsValue, JsValue>;
        fn post(worker: &JsValue, id: u32, bytes: Uint8Array, palette: Uint8Array);
        fn terminate(worker: &JsValue);
    }

    #[wasm_bindgen(module = "/src/webp.js")]
    extern "C" {
        /// A WebP image's RGBA pixels, straight alpha, from the browser's decoder, or
        /// `undefined` where it can't decode it.
        #[wasm_bindgen(js_name = decodeWebp)]
        async fn browser_webp(bytes: Uint8Array) -> JsValue;
    }

    /// The worker side: open a segment into `{ sample, start, arrays: [state, delta, events,
    /// runs] }`, a [`Flat`] whose arrays are to transfer back. `palette` is the manifest's,
    /// flattened.
    #[wasm_bindgen]
    pub async fn open_segment(bytes: Vec<u8>, palette: Vec<u8>) -> Result<Object, JsError> {
        let error = |e: anyhow::Error| JsError::new(&format!("{e:#}"));
        let rgba = match Parts::lossy_keyframe(&bytes).map_err(error)? {
            Some(webp) => browser_webp(Uint8Array::from(webp)).await.dyn_into::<Uint8Array>().ok(),
            None => None,
        };
        let parts = match rgba {
            Some(rgba) => Parts::decode_lossy(&bytes, rgba.to_vec()),
            None => {
                let palette: Vec<[u8; 4]> =
                    palette.chunks_exact(4).map(|c| [c[0], c[1], c[2], c[3]]).collect();
                Parts::decode(&bytes, &palette)
            }
        }
        .map_err(error)?;
        let flat = Decoder::from_parts(parts).map_err(error)?.into_flat();
        let arrays = Array::of4(
            &Uint8Array::from(&flat.state[..]),
            &Uint8Array::from(&flat.delta[..]),
            &Float64Array::from(&flat.events[..]),
            &Uint32Array::from(&flat.runs[..]),
        );
        let out = Object::new();
        let set = |key: &str, value: JsValue| Reflect::set(&out, &key.into(), &value).map(drop);
        set("sample", (flat.sample as u32).into())
            .and(set("start", flat.start_ms.into()))
            .and(set("arrays", arrays.into()))
            .map_err(|_| JsError::new("building the opened segment"))?;
        Ok(out)
    }

    type Done = Box<dyn FnOnce(anyhow::Result<Decoder>)>;

    /// The workers, and what waits on the one segment each is decoding.
    struct Pool {
        workers: Vec<JsValue>,
        id: u32,
        /// Each message out, by id: the worker decoding it, and who waits on it.
        pending: HashMap<u32, (usize, Done)>,
        /// Answers back from the workers, waiting for [`settle`].
        landed: VecDeque<(Done, JsValue)>,
        _receive: Closure<dyn FnMut(JsValue)>,
    }

    thread_local! {
        /// `None` until [`start`]; empty of workers if they couldn't start.
        static POOL: RefCell<Option<Pool>> = const { RefCell::new(None) };
    }

    /// Start the workers, if not already, so they load the module before the first segment.
    pub fn start() {
        POOL.with_borrow_mut(|pool| {
            pool.get_or_insert_with(Pool::start);
        });
    }

    /// How many more segments may start decoding now: a worker each without one, or one on
    /// this thread when no worker could start.
    pub fn free() -> usize {
        POOL.with_borrow_mut(|pool| {
            let pool = pool.get_or_insert_with(Pool::start);
            if pool.workers.is_empty() {
                return 1;
            }
            pool.workers.len().saturating_sub(pool.pending.len())
        })
    }

    /// Decode a segment in a free worker and hand the decoder to `done`, on this thread, once
    /// it is back. Where workers can't start, it decodes here.
    pub fn decode(
        bytes: Vec<u8>,
        palette: Arc<[[u8; 4]]>,
        done: impl FnOnce(anyhow::Result<Decoder>) + Send + 'static,
    ) {
        let mut done = Some(done);
        POOL.with_borrow_mut(|pool| {
            let pool = pool.get_or_insert_with(Pool::start);
            let busy: Vec<usize> = pool.pending.values().map(|(worker, _)| *worker).collect();
            let Some(worker) = (0..pool.workers.len()).find(|w| !busy.contains(w)) else {
                return;
            };
            pool.id = pool.id.wrapping_add(1);
            let flat: Vec<u8> = palette.iter().flatten().copied().collect();
            post(&pool.workers[worker], pool.id, Uint8Array::from(&bytes[..]), Uint8Array::from(&flat[..]));
            pool.pending.insert(pool.id, (worker, Box::new(done.take().expect("not sent yet"))));
        });
        if let Some(done) = done {
            done(Parts::decode(&bytes, &palette).and_then(Decoder::from_parts));
        }
    }

    impl Pool {
        fn start() -> Self {
            let receive = Closure::<dyn FnMut(JsValue)>::new(receive);
            let workers = (0..workers(cores() as usize))
                .map_while(|_| spawn(&receive, &wasm_bindgen::module()).ok())
                .collect();
            Self { workers, id: 0, pending: HashMap::new(), landed: VecDeque::new(), _receive: receive }
        }
    }

    /// A worker's answer: queue it for [`settle`], freeing the worker. A worker that failed
    /// stops them all: every decode waiting on them fails with its error, and the rest decode
    /// on this thread.
    fn receive(message: JsValue) {
        POOL.with_borrow_mut(|pool| {
            let pool = pool.as_mut()?;
            if field(&message, "failed").is_truthy() {
                pool.workers.drain(..).for_each(|worker| terminate(&worker));
                let failed = pool.pending.drain().map(|(_, (_, done))| (done, message.clone()));
                pool.landed.extend(failed);
                return Some(());
            }
            let id = field(&message, "id").as_f64().unwrap_or(-1.0) as u32;
            let (_, done) = pool.pending.remove(&id)?;
            pool.landed.push_back((done, message));
            Some(())
        });
    }

    /// Take in the decoders of the segments the workers sent back, oldest first, and hand each
    /// to whoever waits on it: at least one, and then as many as fit in [`SETTLE_BUDGET`]
    /// bytes, so many landing together spread over frames. The loader calls it each frame.
    pub fn settle() {
        let mut copied = 0;
        while copied == 0 || copied < SETTLE_BUDGET {
            let Some((done, message)) =
                POOL.with_borrow_mut(|pool| pool.as_mut()?.landed.pop_front())
            else {
                return;
            };
            let decoder = match field(&message, "error").as_string() {
                Some(error) => Err(anyhow::anyhow!(error)),
                None => {
                    let arrays = Array::from(&field(&message, "arrays"));
                    let number = |key| field(&message, key).as_f64().unwrap_or(0.0);
                    let flat = Flat {
                        start_ms: number("start"),
                        sample: number("sample") as usize,
                        state: arrays.get(0).unchecked_into::<Uint8Array>().to_vec(),
                        delta: arrays.get(1).unchecked_into::<Uint8Array>().to_vec(),
                        events: arrays.get(2).unchecked_into::<Float64Array>().to_vec(),
                        runs: arrays.get(3).unchecked_into::<Uint32Array>().to_vec(),
                    };
                    copied += flat.state.len() + flat.delta.len() + 4 * flat.runs.len();
                    Ok(Decoder::from_flat(flat))
                }
            };
            copied = copied.max(1);
            done(decoder);
        }
    }

    fn field(message: &JsValue, key: &str) -> JsValue {
        Reflect::get(message, &key.into()).unwrap_or(JsValue::UNDEFINED)
    }
}

#[cfg(target_arch = "wasm32")]
pub use web::{decode, free, open_segment, settle, start};
