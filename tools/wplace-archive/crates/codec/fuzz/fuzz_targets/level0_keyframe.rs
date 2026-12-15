//! Level 0's fast keyframe decoder against image-webp: on any bytes, it never panics and
//! gives either `None` (decode the general way) or exactly what image-webp gives.
//!
//! From `crates/codec`, seeded with real pages (`RUSTC_BOOTSTRAP` lets the pinned stable
//! toolchain take cargo-fuzz's nightly flags; `-a` keeps overflow checks):
//! `RUSTC_BOOTSTRAP=1 cargo fuzz run -O -a level0_keyframe fuzz/corpus/level0_keyframe fixtures`
#![no_main]

use std::sync::LazyLock;

use libfuzzer_sys::fuzz_target;
use wpa_codec::fuzz::{fast, general};

/// The archive's palette, which the real pages in `fixtures` index.
static PALETTE: LazyLock<Vec<[u8; 4]>> = LazyLock::new(|| {
    include_bytes!("../../fixtures/palette.bin")
        .chunks_exact(4)
        .map(|c| [c[0], c[1], c[2], c[3]])
        .collect()
});

fuzz_target!(|webp: &[u8]| {
    if let Some(indices) = fast(webp, &PALETTE) {
        assert!(Some(indices) == general(webp, &PALETTE).ok());
    }
});
