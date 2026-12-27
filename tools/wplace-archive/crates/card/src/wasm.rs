//! The Worker's way in (apps/museum/src/lib/server/card.ts): a plain C ABI over wasm
//! memory, so the Worker needs no generated glue. The caller copies inputs in through
//! [`alloc`], and reads each call's result (wanted ranges, an image, or an error's message) from
//! the output buffer at [`output_ptr`] and [`output_len`]; a call returning
//! [`FAILED`] left the error's message there. A panic traps, leaving its message there too.
//!
//! An instance serves one card and is then dropped. Inputs go back through [`free`] once used,
//! so a card's peak memory holds no copies of what was already read.

use std::cell::RefCell;

use wpa_view::Place;

use crate::{Card, Shown, Theme};

const OK: i32 = 0;
const FAILED: i32 = -1;
/// [`card_render`] needs more pages first.
const AGAIN: i32 = 1;

thread_local! {
    static OUTPUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

fn output(bytes: Vec<u8>) {
    OUTPUT.with_borrow_mut(|out| *out = bytes);
}

/// [`OK`] with `value`'s bytes as the output, or [`FAILED`] with the error's message.
fn finish(result: anyhow::Result<Vec<u8>>) -> i32 {
    match result {
        Ok(bytes) => {
            output(bytes);
            OK
        }
        Err(error) => {
            output(format!("{error:#}").into_bytes());
            FAILED
        }
    }
}

/// The `len` bytes at `ptr`, which the caller wrote through [`alloc`].
unsafe fn bytes<'a>(ptr: *const u8, len: usize) -> &'a [u8] {
    // SAFETY: the caller hands back a range `alloc` gave it, filled.
    unsafe { std::slice::from_raw_parts(ptr, len) }
}

/// Room for `len` bytes the caller fills, until it hands them to [`free`].
#[unsafe(no_mangle)]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    Box::into_raw(vec![0u8; len].into_boxed_slice()).cast()
}

/// Give back `len` bytes at `ptr` from [`alloc`].
///
/// # Safety
/// `ptr` and `len` are an [`alloc`]'s, not yet freed.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn free(ptr: *mut u8, len: usize) {
    // SAFETY: as the caller promises, a boxed slice `alloc` made.
    drop(unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(ptr, len)) });
}

#[unsafe(no_mangle)]
pub extern "C" fn output_ptr() -> *const u8 {
    OUTPUT.with_borrow(|out| out.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn output_len() -> usize {
    OUTPUT.with_borrow(Vec::len)
}

/// [`Card::new`] from the manifests' bytes, the older history's (`older_len` 0 for none) and
/// the archive's: a place when `has_place` is 1; a span from
/// `start` to `end` at `speed` when `speed` is positive, else the moment `t`, or the newest
/// when `t` is negative; in the day theme when `day` is 1, else at night; what changes
/// flashing when `flash` is 1. Null on failure.
///
/// # Safety
/// `older` and `manifest` are `older_len` and `manifest_len` bytes from [`alloc`].
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn card_new(
    older: *const u8,
    older_len: usize,
    manifest: *const u8,
    manifest_len: usize,
    has_place: u32,
    lat: f64,
    lng: f64,
    zoom: f64,
    t: f64,
    start: f64,
    end: f64,
    speed: f64,
    day: u32,
    flash: u32,
) -> *mut Card {
    std::panic::set_hook(Box::new(|info| output(info.to_string().into_bytes())));
    let place = (has_place == 1).then_some(Place { lat, lng, zoom });
    let shown = if speed > 0.0 {
        Shown::Span { start: start as u64, end: end as u64, speed }
    } else {
        Shown::At((t >= 0.0).then_some(t as u64))
    };
    // SAFETY: as the caller promises.
    let (older, manifest) = unsafe { (bytes(older, older_len), bytes(manifest, manifest_len)) };
    let manifests: &[&[u8]] = if older.is_empty() { &[manifest] } else { &[older, manifest] };
    let theme = if day == 1 { Theme::Day } else { Theme::Night };
    match Card::new(manifests, place, shown) {
        Ok(card) => Box::into_raw(Box::new(card.with_theme(theme).with_flash(flash == 1))),
        Err(error) => {
            output(format!("{error:#}").into_bytes());
            std::ptr::null_mut()
        }
    }
}

/// The card's first moment, Unix milliseconds.
///
/// # Safety
/// `card` is from [`card_new`].
#[unsafe(no_mangle)]
pub unsafe extern "C" fn card_t(card: *const Card) -> f64 {
    // SAFETY: as the caller promises.
    unsafe { &*card }.t() as f64
}

/// [`Card::wants`] as the output: `source, pack, offset, len` of each, as little-endian `f64`s.
///
/// # Safety
/// `card` is from [`card_new`].
#[unsafe(no_mangle)]
pub unsafe extern "C" fn card_wants(card: *const Card) -> i32 {
    // SAFETY: as the caller promises.
    let wants = unsafe { &*card }.wants();
    let numbers = wants.iter().flat_map(|w| [w.source as u64, w.at.pack, w.at.offset, w.at.len]);
    finish(Ok(numbers.flat_map(|v| (v as f64).to_le_bytes()).collect()))
}

/// [`Card::feed`].
///
/// # Safety
/// `card` is from [`card_new`]; `data` is `len` bytes from [`alloc`].
#[unsafe(no_mangle)]
pub unsafe extern "C" fn card_feed(card: *mut Card, source: u32, pack: f64, offset: f64, data: *const u8, len: usize) -> i32 {
    // SAFETY: as the caller promises.
    let (card, data) = unsafe { (&mut *card, bytes(data, len)) };
    finish(card.feed(source as usize, pack as u64, offset as u64, data).map(|()| Vec::new()))
}

/// The clamped viewport's left and top in world pixels and the world's width at this zoom.
///
/// # Safety
/// `card` is from [`card_new`].
#[unsafe(no_mangle)]
pub unsafe extern "C" fn card_map(card: *const Card) {
    // SAFETY: as the caller promises.
    let camera = unsafe { &(*card).camera };
    let [x, y] = [0, 1].map(|i| camera.center[i] * camera.zoom - f64::from(crate::SIZE[i]) / 2.0);
    let world = f64::from(wpa_pyramid::CANVAS) * camera.zoom;
    output([x, y, world].into_iter().flat_map(f64::to_le_bytes).collect());
}

/// [`Card::street_tile`].
///
/// # Safety
/// `card` is from [`card_new`]. `data` is `len` bytes from [`alloc`].
#[unsafe(no_mangle)]
pub unsafe extern "C" fn card_tile(card: *mut Card, data: *const u8, len: usize, x: f64, y: f64, side: f64) -> i32 {
    // SAFETY: as the caller promises.
    let (card, data) = unsafe { (&mut *card, bytes(data, len)) };
    finish(card.street_tile(data, x, y, side).map(|()| Vec::new()))
}

/// [`Card::render`]: the WebP file as the output, or [`AGAIN`] when the card wants more pages
/// before the next call. Discard a partial map if any tile failed.
///
/// # Safety
/// `card` is from [`card_new`].
#[unsafe(no_mangle)]
pub unsafe extern "C" fn card_render(card: *mut Card, street: bool) -> i32 {
    // SAFETY: as the caller promises.
    let card = unsafe { &mut *card };
    if !street {
        card.street = None;
    }
    match card.render().transpose() {
        Some(file) => finish(file),
        None => AGAIN,
    }
}
