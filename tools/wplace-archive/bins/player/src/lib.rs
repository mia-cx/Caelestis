//! **wpa-player**: plays a wplace-archive timelapse on a map you can pan and zoom while it
//! plays. One codebase for desktop (wgpu) and the browser (wasm, on WebGPU through wgpu or
//! on WebGL2 directly).
//!
//! The timelapse is static files written by `wpa-encode` (see `wpa_codec::manifest`). The
//! player fetches only the pages in view, at the pyramid level that matches the zoom, and
//! keeps each on the GPU in sync with playback by writing only the samples that changed.
//!
//! The map wraps east to west like a web map. Over it the player can draw the [`heat::Layers`]
//! the app sets: an activity or contested heatmap from the trend dataset, and the tile grid.
//! It also [exports](export) a selection of the map as a PNG, WebP (still or animated), APNG or GIF.

pub mod app;
pub use wpa_view::camera;
pub use wpa_view::chain;
pub mod commands;
pub mod decode;
pub mod export;
pub mod flash;
pub mod fly;
#[cfg(target_arch = "wasm32")]
pub mod gl;
pub mod gpu;
#[cfg(not(target_arch = "wasm32"))]
pub mod headless;
pub mod heat;
pub mod heatmap;
pub mod inertia;
pub mod kept;
pub mod loader;
pub mod pages;
pub mod pixels;
pub mod playback;
pub mod theme;
pub mod timeline;
pub mod trends;
pub mod turn;
pub use wpa_view::frame as view;
#[cfg(target_arch = "wasm32")]
pub mod web;
