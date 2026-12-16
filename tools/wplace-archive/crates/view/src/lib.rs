//! **wpa-view**: what a view of the timelapse shows, independent of what draws it: the
//! [`camera`] looking at the canvas, the [`Place`] a web map's link names, the pyramid levels
//! and pages one [`frame`] blends, and which timelapse of a [`chain`] plays when. The player draws a frame on the GPU; `wpa-card`
//! draws the same frame on the CPU for link previews.

pub mod camera;
pub mod chain;
pub mod frame;
mod place;

pub use place::Place;
