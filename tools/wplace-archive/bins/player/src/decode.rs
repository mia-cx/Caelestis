//! Decoding segments in web workers, so the page's one thread only draws. Each worker runs
//! a second instance of this same wasm module and calls [`decode_parts`]: the WebP keyframe
//! and the zstd events, the costly half of opening a segment. The decoded buffers come back
//! transferred, not copied, and the main thread builds the [`Decoder`] from them
//! ([`Decoder::from_parts`]), which only parses the events, a bounded amount a frame
//! ([`settle`]). A request counts as in flight until its segments are built, so the player
//! keeps drawing frames, and settling, meanwhile.
//!
//! A worker that can't start (its module fails to load, or the wasm to instantiate) fails
//! every decode waiting on the workers, and decoding moves to the page's thread.

use std::cell::RefCell;
use std::collections::{HashMap, VecDeque};

use js_sys::{Object, Reflect, Uint8Array};
use wasm_bindgen::prelude::*;
use wpa_codec::{Decoder, Parts};

/// Workers at most: decoding a view's pages in parallel without crowding out the page.
const MAX_WORKERS: u32 = 4;
/// Bytes of decoded segments a frame copies in and opens on the page's thread: about two
/// colour pages, a few milliseconds.
const SETTLE_BUDGET: usize = 8 << 20;

#[wasm_bindgen(inline_js = r#"
export function cores() {
  return navigator.hardwareConcurrency || 2
}

// A module worker that loads this same wasm-bindgen module, from the snippet's own URL
// (snippets/<crate>/inline0.js beside wpa_player.js), and decodes what it is sent. One that
// can't start says so with `failed`: its module didn't load (an error event), or the wasm
// didn't instantiate.
export function spawn(receive) {
  const glue = new URL('../../wpa_player.js', import.meta.url).href
  const source = `import init, { decode_parts } from ${JSON.stringify(glue)}
const ready = init()
ready.catch((error) => postMessage({ failed: true, error: String(error) }))
onmessage = async ({ data: { id, bytes, palette } }) => {
  try {
    await ready
    const { sample, keyframe, events } = decode_parts(new Uint8Array(bytes), new Uint8Array(palette))
    postMessage({ id, sample, keyframe: keyframe.buffer, events: events.buffer }, [keyframe.buffer, events.buffer])
  } catch (error) {
    postMessage({ id, error: String(error) })
  }
}`
  const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))
  const worker = new Worker(url, { type: 'module' })
  worker.onmessage = ({ data }) => receive(data)
  worker.onerror = (event) => receive({ failed: true, error: event.message || 'A decode worker failed to start.' })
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
    fn spawn(receive: &Closure<dyn FnMut(JsValue)>) -> Result<JsValue, JsValue>;
    fn post(worker: &JsValue, id: u32, bytes: Uint8Array, palette: Uint8Array);
    fn terminate(worker: &JsValue);
}

/// The worker side: decode a segment's keyframe and events into `{sample, keyframe, events}`,
/// the last two as byte arrays to transfer back. `palette` is the manifest's, flattened.
#[wasm_bindgen]
pub fn decode_parts(bytes: &[u8], palette: &[u8]) -> Result<Object, JsError> {
    let palette: Vec<[u8; 4]> = palette
        .chunks_exact(4)
        .map(|c| [c[0], c[1], c[2], c[3]])
        .collect();
    let parts = Parts::decode(bytes, &palette).map_err(|e| JsError::new(&format!("{e:#}")))?;
    let out = Object::new();
    let set = |key: &str, value: JsValue| Reflect::set(&out, &key.into(), &value).map(drop);
    set("sample", (parts.sample as u32).into())
        .and(set("keyframe", Uint8Array::from(&parts.keyframe[..]).into()))
        .and(set("events", Uint8Array::from(&parts.events[..]).into()))
        .map_err(|_| JsError::new("building the decoded parts"))?;
    Ok(out)
}

type Done = Box<dyn FnOnce(anyhow::Result<Decoder>)>;

/// The workers, and what waits on each message sent to them.
struct Pool {
    workers: Vec<JsValue>,
    next: usize,
    id: u32,
    pending: HashMap<u32, Done>,
    /// Answers back from the workers, waiting for [`settle`].
    landed: VecDeque<(Done, JsValue)>,
    _receive: Closure<dyn FnMut(JsValue)>,
}

thread_local! {
    /// `None` until the first decode; empty of workers if they couldn't start.
    static POOL: RefCell<Option<Pool>> = const { RefCell::new(None) };
}

/// Decode a segment in a worker and hand the decoder to `done`, on this thread, once it is
/// back. Where workers can't start, it decodes here.
pub fn decode(bytes: &[u8], palette: &[[u8; 4]], done: impl FnOnce(anyhow::Result<Decoder>) + 'static) {
    let mut done = Some(done);
    POOL.with_borrow_mut(|pool| {
        let pool = pool.get_or_insert_with(Pool::start);
        let Some(worker) = pool.workers.get(pool.next % pool.workers.len().max(1)) else {
            return;
        };
        pool.next += 1;
        pool.id = pool.id.wrapping_add(1);
        let flat: Vec<u8> = palette.iter().flatten().copied().collect();
        post(worker, pool.id, Uint8Array::from(bytes), Uint8Array::from(&flat[..]));
        pool.pending.insert(pool.id, Box::new(done.take().expect("not sent yet")));
    });
    if let Some(done) = done {
        done(Parts::decode(bytes, palette).and_then(Decoder::from_parts));
    }
}

impl Pool {
    fn start() -> Self {
        let receive = Closure::<dyn FnMut(JsValue)>::new(receive);
        let workers = (0..cores().saturating_sub(1).clamp(1, MAX_WORKERS))
            .map_while(|_| spawn(&receive).ok())
            .collect();
        Self { workers, next: 0, id: 0, pending: HashMap::new(), landed: VecDeque::new(), _receive: receive }
    }
}

/// A worker's answer: queue it for [`settle`]. A worker that failed stops them all: every
/// decode waiting on them fails with its error, and the rest decode on this thread.
fn receive(message: JsValue) {
    POOL.with_borrow_mut(|pool| {
        let pool = pool.as_mut()?;
        if field(&message, "failed").is_truthy() {
            pool.workers.drain(..).for_each(|worker| terminate(&worker));
            let failed = pool.pending.drain().map(|(_, done)| (done, message.clone()));
            pool.landed.extend(failed);
            return Some(());
        }
        let id = field(&message, "id").as_f64().unwrap_or(-1.0) as u32;
        let done = pool.pending.remove(&id)?;
        pool.landed.push_back((done, message));
        Some(())
    });
}

/// Build the decoders of the segments the workers sent back, oldest first, and hand each to
/// whoever waits on it: at least one, and then as many as fit in [`SETTLE_BUDGET`] bytes, so
/// many landing together spread over frames. The loader calls it each frame.
pub fn settle() {
    let mut copied = 0;
    while copied == 0 || copied < SETTLE_BUDGET {
        let Some((done, message)) = POOL.with_borrow_mut(|pool| pool.as_mut()?.landed.pop_front())
        else {
            return;
        };
        let decoder = match field(&message, "error").as_string() {
            Some(error) => Err(anyhow::anyhow!(error)),
            None => {
                let (keyframe, events) = (field(&message, "keyframe"), field(&message, "events"));
                let (keyframe, events) = (Uint8Array::new(&keyframe), Uint8Array::new(&events));
                copied += (keyframe.length() + events.length()) as usize;
                Decoder::from_parts(Parts {
                    sample: field(&message, "sample").as_f64().unwrap_or(0.0) as usize,
                    keyframe: keyframe.to_vec(),
                    events: events.to_vec(),
                })
            }
        };
        copied = copied.max(1);
        done(decoder);
    }
}

fn field(message: &JsValue, key: &str) -> JsValue {
    Reflect::get(message, &key.into()).unwrap_or(JsValue::UNDEFINED)
}
