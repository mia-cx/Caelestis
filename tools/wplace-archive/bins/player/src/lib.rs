//! **wpa-player**: plays a wplace-archive timelapse on a map you can pan and zoom while it
//! plays. One codebase for desktop (wgpu) and the browser (wasm + WebGPU).
//!
//! The timelapse is static files written by `wpa-encode` (see `wpa_codec::manifest`). The
//! player fetches only the pages in view, at the pyramid level that matches the zoom, and
//! keeps each on the GPU in sync with playback by writing only the samples that changed.

pub mod app;
pub mod camera;
pub mod chain;
pub mod commands;
#[cfg(target_arch = "wasm32")]
pub mod decode;
pub mod fly;
pub mod gpu;
#[cfg(not(target_arch = "wasm32"))]
pub mod headless;
pub mod loader;
pub mod pages;
pub mod playback;
pub mod view;
#[cfg(target_arch = "wasm32")]
pub mod web;
