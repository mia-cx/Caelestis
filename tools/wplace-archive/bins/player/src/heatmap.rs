//! One timelapse's heatmap: per area from the trend dataset ([`Trends`]), and per pixel from
//! the level-0 pages on screen ([`PixelHeat`]) where zoomed in that far.

use std::collections::HashSet;

use wpa_pyramid::PageId;

use crate::gpu::{MapGpu, Overlay};
use crate::heat::{Layers, Legend};
use crate::loader::Loader;
use crate::pages::Pages;
use crate::pixels::PixelHeat;
use crate::trends::Trends;
use crate::view::Frame;

#[derive(Default)]
pub struct Heatmap {
    pub trends: Trends,
    pixels: PixelHeat,
    /// The pages with per-pixel heat this frame, and the count at the top of their ramp.
    shown: HashSet<PageId>,
    pixel_top: f32,
}

impl Heatmap {
    /// Forget the per-pixel heat written into the GPU's slots, for another timelapse to draw
    /// into them: coming back counts it again.
    pub fn release_slots(&mut self) {
        self.pixels = PixelHeat::default();
    }

    /// Bring the heatmap `layers` asks for up to date for `frame` at time `t`: request what
    /// it lacks from `loader`, and write recounted pixels into `gpu`'s slots. Returns what
    /// the frame draws over the map, and how to read the heatmap.
    #[allow(clippy::too_many_arguments)]
    pub fn update(
        &mut self,
        layers: &Layers,
        frame: &Frame,
        t: u64,
        pages: &mut Pages,
        loader: &mut Loader,
        gpu: &MapGpu,
        queue: &wgpu::Queue,
    ) -> (Overlay<'_>, Option<Legend>) {
        let Some(heat) = layers.heat else {
            self.shown.clear();
            self.trends.hide();
            return (
                Overlay {
                    art: layers.art,
                    grid: layers.grid,
                    ..Overlay::default()
                },
                None,
            );
        };
        let from = layers.window.duration_ms().map(|d| t.saturating_sub(d));
        let write = &mut |slot, counts: &[u8]| gpu.write_pixel_heat(queue, slot, counts);
        (self.shown, self.pixel_top) = self
            .pixels
            .update(heat, frame, pages, loader, from, t, write);
        let areas = self.trends.grid(layers, frame, t, loader);
        let legend = match (self.shown.is_empty(), areas) {
            (false, areas) => Some(Legend {
                heat,
                window: layers.window,
                top: self.pixel_top,
                per_pixel: true,
                since_ms: areas.and_then(|grid| grid.legend.since_ms),
            }),
            (true, areas) => areas.map(|grid| grid.legend),
        };
        let pixels = (!self.shown.is_empty()).then_some((&self.shown, self.pixel_top));
        (
            Overlay {
                art: layers.art,
                grid: layers.grid,
                heat: Some(heat),
                heat_opacity: layers.opacity,
                areas,
                pixels,
            },
            legend,
        )
    }
}
