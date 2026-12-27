//! The street map under a card's art: OpenFreeMap's OpenMapTiles vector tiles
//! (<https://tiles.openfreemap.org/planet>) drawn on the CPU as the player's street map draws
//! them: OpenFreeMap's Liberty style by day, and at night as `darken`
//! (apps/museum/src/lib/night.ts) turns it. It draws the land, water, landcover, parks,
//! airports, roads, railways, buildings and borders at Liberty's widths for the card's zoom,
//! without labels, icons, relief or 3D.
//!
//! The caller places each tile with [`Street::tile`] and reads the map back under the art
//! with [`Street::rgb`].

mod mvt;

use anyhow::Context;
use tiny_skia::{Color, FillRule, LineCap, LineJoin, Paint, Pixmap, Stroke, StrokeDash, Transform};

use crate::{SIZE, Theme, Themed, shrunk};
use mvt::{Feature, Kind, Value};

/// Liberty's `background`: where no tile draws, the land.
const LAND: Themed<[u8; 3]> = Themed { day: [248, 244, 240], night: [24, 21, 19] };

/// A layer's colour, straight RGBA.
type Colour = Themed<[u8; 4]>;

const fn colour(day: [u8; 4], night: [u8; 4]) -> Colour {
    Themed { day, night }
}

/// A line width by zoom, as a MapLibre `interpolate` with `base` (1 is linear) between
/// `(zoom, pixels)` stops, held beyond them.
#[derive(Clone, Copy)]
struct Width {
    base: f32,
    stops: &'static [(f32, f32)],
}

impl Width {
    fn at(&self, zoom: f32) -> f32 {
        let stops = self.stops;
        let next = stops.partition_point(|&(z, _)| z <= zoom);
        if next == 0 {
            return stops[0].1;
        }
        let Some(&(z1, v1)) = stops.get(next) else { return stops[next - 1].1 };
        let (z0, v0) = stops[next - 1];
        let t = if self.base == 1.0 {
            (zoom - z0) / (z1 - z0)
        } else {
            (self.base.powf(zoom - z0) - 1.0) / (self.base.powf(z1 - z0) - 1.0)
        };
        v0 + (v1 - v0) * t
    }
}

/// How a step draws the features it keeps.
#[derive(Clone, Copy)]
enum Ink {
    /// Fill polygons.
    Fill,
    /// Stroke lines with round caps and joins; dashed `[on, off]` in widths.
    Line { width: Width, dash: Option<[f32; 2]> },
}

/// One of Liberty's layers: the features of source layer `layer` it `keep`s, in `colour`,
/// from zoom `zooms[0]` until `zooms[1]`.
#[derive(Clone, Copy)]
struct Step {
    layer: &'static str,
    keep: fn(&Feature) -> bool,
    colour: Colour,
    ink: Ink,
    zooms: [f32; 2],
}

const ALL_ZOOMS: [f32; 2] = [0.0, f32::INFINITY];

const fn fill(layer: &'static str, keep: fn(&Feature) -> bool, colour: Colour) -> Step {
    Step { layer, keep, colour, ink: Ink::Fill, zooms: ALL_ZOOMS }
}

const fn line(layer: &'static str, keep: fn(&Feature) -> bool, colour: Colour, base: f32, stops: &'static [(f32, f32)]) -> Step {
    Step { layer, keep, colour, ink: Ink::Line { width: Width { base, stops }, dash: None }, zooms: ALL_ZOOMS }
}

impl Step {
    const fn from(mut self, zoom: f32) -> Self {
        self.zooms[0] = zoom;
        self
    }

    const fn until(mut self, zoom: f32) -> Self {
        self.zooms[1] = zoom;
        self
    }

    const fn dashed(mut self, dash: [f32; 2]) -> Self {
        if let Ink::Line { width, .. } = self.ink {
            self.ink = Ink::Line { width, dash: Some(dash) };
        }
        self
    }
}

fn class<'a>(feature: &Feature<'a>) -> &'a str {
    match feature.get("class") {
        Some(Value::Str(class)) => class,
        _ => "",
    }
}

/// Whether `key` is 1, as OpenMapTiles' flags are.
fn flag(feature: &Feature, key: &str) -> bool {
    matches!(feature.get(key), Some(Value::Num(1.0) | Value::Bool(true)))
}

fn tunnel(feature: &Feature) -> bool {
    feature.get("brunnel") == Some(Value::Str("tunnel"))
}

/// A border Liberty draws at `levels`: not at sea, not disputed or claimed.
fn border(feature: &Feature, levels: std::ops::RangeInclusive<f64>) -> bool {
    let level = match feature.get("admin_level") {
        Some(Value::Num(level)) => level,
        _ => return false,
    };
    levels.contains(&level) && !flag(feature, "maritime") && !flag(feature, "disputed") && feature.get("claimed_by").is_none()
}

// Liberty's road groups.
fn motorway_link(f: &Feature) -> bool {
    class(f) == "motorway" && flag(f, "ramp")
}
fn service(f: &Feature) -> bool {
    matches!(class(f), "service" | "track")
}
fn link(f: &Feature) -> bool {
    flag(f, "ramp") && !matches!(class(f), "motorway" | "path" | "pedestrian" | "service" | "track")
}
fn minor(f: &Feature) -> bool {
    class(f) == "minor" && !flag(f, "ramp")
}
fn secondary(f: &Feature) -> bool {
    matches!(class(f), "secondary" | "tertiary")
}
fn primary(f: &Feature) -> bool {
    matches!(class(f), "primary" | "trunk")
}
fn motorway(f: &Feature) -> bool {
    class(f) == "motorway" && !flag(f, "ramp")
}

const CASING: Colour = colour([233, 172, 119, 255], [95, 54, 9, 255]);
const MINOR_CASING: Colour = colour([207, 205, 202, 255], [72, 71, 68, 255]);
const ROAD: Colour = colour([255, 238, 170, 255], [95, 79, 2, 255]);
const MINOR_ROAD: Colour = colour([255, 255, 255, 255], [85, 85, 85, 255]);
const MOTORWAY: Colour = colour([255, 204, 136, 255], [100, 65, 5, 255]);
const RIVER: Colour = colour([160, 200, 240, 255], [35, 71, 104, 255]);
const RUNWAY: Colour = colour([240, 237, 233, 255], [82, 80, 76, 255]);
const RAIL: Colour = colour([187, 187, 187, 255], [66, 66, 66, 255]);

const LINK_CASING: &[(f32, f32)] = &[(12.0, 1.0), (13.0, 3.0), (14.0, 4.0), (20.0, 15.0)];
const LINK_ROAD: &[(f32, f32)] = &[(12.5, 0.0), (13.0, 1.5), (14.0, 2.5), (20.0, 11.5)];
const MAJOR_CASING: &[(f32, f32)] = &[(5.0, 0.4), (6.0, 0.7), (7.0, 1.75), (20.0, 22.0)];
const MAJOR_ROAD: &[(f32, f32)] = &[(5.0, 0.0), (7.0, 1.0), (20.0, 18.0)];

/// Liberty's layers that draw shapes, in its order: its filters, zooms and `interpolate`d
/// widths, each colour by day and as `darken` turns it at night, with the layer's opacity
/// folded into alpha. Tunnels and bridges draw as roads.
const STEPS: &[Step] = &[
    fill("park", |_| true, colour([216, 232, 200, 179], [9, 17, 1, 179])),
    fill("landuse", |f| class(f) == "residential", colour([242, 227, 207, 125], [23, 14, 2, 125])).until(12.0),
    fill("landcover", |f| class(f) == "wood", colour([172, 227, 140, 71], [3, 11, 0, 71])),
    fill("landcover", |f| class(f) == "grass", colour([176, 213, 154, 77], [2, 7, 0, 77])),
    fill("landcover", |f| class(f) == "ice", colour([224, 236, 236, 204], [11, 19, 19, 204])),
    fill("landuse", |f| matches!(class(f), "pitch" | "track"), colour([222, 227, 205, 255], [13, 15, 2, 255])),
    fill("landuse", |f| class(f) == "cemetery", colour([216, 224, 189, 255], [10, 14, 0, 255])),
    fill("landuse", |f| class(f) == "hospital", colour([255, 221, 238, 255], [30, 8, 21, 255])),
    fill("landuse", |f| class(f) == "school", colour([236, 238, 204, 255], [19, 19, 0, 255])),
    line("waterway", |f| class(f) == "river" && !tunnel(f), RIVER, 1.2, &[(11.0, 0.5), (20.0, 6.0)]),
    line("waterway", |f| class(f) != "river" && !tunnel(f), RIVER, 1.3, &[(13.0, 0.5), (20.0, 6.0)]),
    fill("water", |f| !tunnel(f), colour([158, 189, 255, 255], [0, 0, 25, 255])),
    fill("landcover", |f| class(f) == "sand", colour([247, 239, 195, 255], [23, 19, 0, 255])),
    fill("aeroway", |_| true, colour([229, 228, 224, 179], [16, 15, 13, 179])).from(11.0),
    line("aeroway", |f| class(f) == "runway", RUNWAY, 1.2, &[(11.0, 3.0), (20.0, 16.0)]).from(11.0),
    line("aeroway", |f| class(f) == "taxiway", RUNWAY, 1.2, &[(11.0, 0.5), (20.0, 6.0)]).from(11.0),
    line("transportation", motorway_link, CASING, 1.2, LINK_CASING).from(12.0),
    line("transportation", service, MINOR_CASING, 1.2, &[(15.0, 1.0), (16.0, 4.0), (20.0, 11.0)]),
    line("transportation", link, CASING, 1.2, LINK_CASING).from(13.0),
    // Liberty fades minor casings in from 12 to 12.5.
    line("transportation", minor, MINOR_CASING, 1.2, &[(12.0, 0.5), (13.0, 1.0), (14.0, 4.0), (20.0, 20.0)]).from(12.25),
    line("transportation", secondary, CASING, 1.2, &[(8.0, 1.5), (20.0, 17.0)]),
    line("transportation", primary, CASING, 1.2, MAJOR_CASING),
    line("transportation", motorway, CASING, 1.2, MAJOR_CASING).from(5.0),
    line("transportation", |f| matches!(class(f), "path" | "pedestrian"), MINOR_ROAD, 1.2, &[(14.0, 1.0), (20.0, 10.0)])
        .from(14.0)
        .dashed([1.0, 0.7]),
    line("transportation", motorway_link, MOTORWAY, 1.2, LINK_ROAD).from(12.0),
    line("transportation", service, MINOR_ROAD, 1.2, &[(15.5, 0.0), (16.0, 2.0), (20.0, 7.5)]),
    line("transportation", link, ROAD, 1.2, LINK_ROAD).from(13.0),
    line("transportation", minor, MINOR_ROAD, 1.2, &[(13.5, 0.0), (14.0, 2.5), (20.0, 18.0)]),
    line("transportation", secondary, ROAD, 1.2, &[(6.5, 0.0), (8.0, 0.5), (20.0, 13.0)]),
    line("transportation", primary, ROAD, 1.2, MAJOR_ROAD),
    line("transportation", motorway, MOTORWAY, 1.2, MAJOR_ROAD).from(5.0),
    line("transportation", |f| matches!(class(f), "rail" | "transit"), RAIL, 1.4, &[(14.0, 0.4), (15.0, 0.75), (20.0, 2.0)]),
    fill("building", |_| true, colour([220, 217, 214, 204], [13, 11, 9, 204])).from(13.0),
    line("boundary", |f| border(f, 3.0..=6.0), colour([179, 179, 179, 255], [63, 63, 63, 255]), 1.0, &[(7.0, 1.0), (11.0, 2.0)])
        .from(5.0)
        .dashed([1.0, 1.0]),
    line("boundary", |f| border(f, 2.0..=2.0), colour([104, 104, 106, 255], [41, 41, 43, 255]), 1.0, &[(3.0, 1.0), (5.0, 1.2), (12.0, 3.0)]),
];

/// The street map of a card, drawn at [`SIZE`].
pub(crate) struct Street {
    /// The card's zoom, as MapLibre's: 512-pixel tiles at zoom 0 span the world.
    zoom: f32,
    theme: Theme,
    /// Row-major RGB.
    rgb: Vec<u8>,
}

impl Street {
    /// Bare land at `zoom` (the card's, as MapLibre's) in `theme` until tiles draw on it.
    pub(crate) fn new(zoom: f64, theme: Theme) -> Self {
        let pixels = (SIZE[0] * SIZE[1]) as usize;
        Self { zoom: zoom as f32, theme, rgb: LAND.of(theme).repeat(pixels) }
    }

    /// Draw the tile `data` (an uncompressed OpenMapTiles vector tile), its top left corner at
    /// pixel `(x, y)` and `side` pixels a side, clipped to its square, which it covers. Tiles
    /// abut without seams: each square's edges round to whole pixels.
    pub(crate) fn tile(&mut self, data: &[u8], x: f64, y: f64, side: f64) -> anyhow::Result<()> {
        let [width, height] = SIZE.map(f64::from);
        let [left, right] = [x, x + side].map(|v| v.round().clamp(0.0, width) as u32);
        let [top, bottom] = [y, y + side].map(|v| v.round().clamp(0.0, height) as u32);
        if left >= right || top >= bottom {
            return Ok(());
        }
        let layers = mvt::layers(data).context("reading a street map tile")?;
        let features = layers
            .iter()
            .map(|layer| Ok((layer, layer.features().collect::<anyhow::Result<Vec<_>>>()?)))
            .collect::<anyhow::Result<Vec<_>>>()?;
        let mut pixmap = Pixmap::new(right - left, bottom - top).context("a tile's pixels")?;
        let [r, g, b] = LAND.of(self.theme);
        pixmap.fill(Color::from_rgba8(r, g, b, 255));
        let origin = [(x - f64::from(left)) as f32, (y - f64::from(top)) as f32];
        let zoom = self.zoom;
        for step in STEPS.iter().filter(|step| step.zooms[0] <= zoom && zoom < step.zooms[1]) {
            let mut paint = Paint::default();
            let [r, g, b, a] = step.colour.of(self.theme);
            paint.set_color_rgba8(r, g, b, a);
            let stroke = match step.ink {
                Ink::Fill => None,
                Ink::Line { width, dash } => {
                    let width = width.at(zoom);
                    if width <= 0.0 {
                        continue;
                    }
                    Some(Stroke {
                        width,
                        line_cap: LineCap::Round,
                        line_join: LineJoin::Round,
                        dash: dash.and_then(|[on, off]| StrokeDash::new(vec![on * width, off * width], 0.0)),
                        ..Stroke::default()
                    })
                }
            };
            let kind = if stroke.is_some() { Kind::Line } else { Kind::Polygon };
            for (layer, features) in features.iter().filter(|(layer, _)| layer.name == step.layer) {
                let scale = (side / f64::from(layer.extent)) as f32;
                for feature in features.iter().filter(|f| f.kind == Some(kind) && (step.keep)(f)) {
                    let Some(path) = feature.path(origin[0], origin[1], scale)? else { continue };
                    match &stroke {
                        Some(stroke) => pixmap.stroke_path(&path, &paint, stroke, Transform::identity(), None),
                        None => pixmap.fill_path(&path, &paint, FillRule::EvenOdd, Transform::identity(), None),
                    }
                }
            }
        }
        // Opaque throughout, so premultiplied RGBA is the colour.
        let columns = (right - left) as usize;
        for (row, pixels) in pixmap.data().chunks_exact(columns * 4).enumerate() {
            let at = ((top as usize + row) * SIZE[0] as usize + left as usize) * 3;
            for (out, pixel) in self.rgb[at..at + columns * 3].chunks_exact_mut(3).zip(pixels.chunks_exact(4)) {
                out.copy_from_slice(&pixel[..3]);
            }
        }
        Ok(())
    }

    /// The map `shrink` times smaller, for a card that size.
    pub(crate) fn shrunk(&self, shrink: u32) -> Self {
        Self { zoom: self.zoom, theme: self.theme, rgb: shrunk(&self.rgb, SIZE[0], shrink) }
    }

    /// The map's colour at pixel `index`, row-major.
    pub(crate) fn rgb(&self, index: usize) -> [u8; 3] {
        let at = index * 3;
        [self.rgb[at], self.rgb[at + 1], self.rgb[at + 2]]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// OpenFreeMap's tile 13/4204/2668: the south of Texel, sea along its bottom edge.
    const TEXEL: &[u8] = include_bytes!("../tests/fixtures/openfreemap-13-4204-2668.pbf");
    const SEA: [u8; 3] = [0, 0, 25];

    fn at(street: &Street, x: u32, y: u32) -> [u8; 3] {
        street.rgb((y * SIZE[0] + x) as usize)
    }

    /// A real tile draws its sea, land and roads inside its own square, and nothing outside it,
    /// in the theme's colours.
    #[test]
    fn a_tile_draws_its_features_within_its_square() {
        for (theme, land, sea, main_road, minor_road) in [
            (Theme::Night, [24, 21, 19], SEA, [95, 79, 2], [85, 85, 85]),
            (Theme::Day, [248, 244, 240], [158, 189, 255], [255, 238, 170], [255, 255, 255]),
        ] {
            let mut street = Street::new(14.0, theme);
            street.tile(TEXEL, 460.0, 40.0, 1000.0).unwrap();
            for (x, y) in [(100, 500), (1700, 500), (900, 20), (459, 900), (1460, 900)] {
                assert_eq!(at(&street, x, y), land, "{theme:?} outside the tile at {x}, {y}");
            }
            assert_eq!(at(&street, 1300, 900), sea, "{theme:?} open sea");
            let pixels = |colour: [u8; 3]| (40..1040).flat_map(|y| (460..1460).map(move |x| (x, y))).filter(|&(x, y)| at(&street, x, y) == colour).count();
            // The main road's fill and the minor roads, solid at their centres.
            assert!(pixels(main_road) > 100, "a {theme:?} main road");
            assert!(pixels(minor_road) > 100, "{theme:?} minor roads");
        }
    }

    /// Neighbouring tiles at fractional positions share an edge without a gap or overlap.
    #[test]
    fn tiles_abut_without_a_seam() {
        let mut street = Street::new(12.0, Theme::Night);
        let side = 300.3;
        street.tile(TEXEL, 100.4, 0.0, side).unwrap();
        street.tile(TEXEL, 100.4 + side, 0.0, side).unwrap();
        // A row in the sea along both tiles' bottom edge.
        let y = 290;
        for x in 101..700 {
            assert_eq!(at(&street, x, y), SEA, "at {x}, {y}");
        }
    }

    /// A truncated tile is an error, not a panic that would trap the Worker's instance.
    #[test]
    fn a_truncated_tile_fails() {
        let mut street = Street::new(14.0, Theme::Night);
        assert!(street.tile(&TEXEL[..TEXEL.len() / 2], 0.0, 0.0, 512.0).is_err());
    }

    /// Line widths follow MapLibre's `interpolate`: held outside the stops, linear for base 1,
    /// exponential otherwise.
    #[test]
    fn widths_interpolate_as_maplibre_does() {
        let linear = Width { base: 1.0, stops: &[(3.0, 1.0), (5.0, 1.2), (12.0, 3.0)] };
        let exponential = Width { base: 1.2, stops: &[(5.0, 0.0), (7.0, 1.0), (20.0, 18.0)] };
        for (width, zoom, expected) in [
            (linear, 0.0, 1.0),
            (linear, 4.0, 1.1),
            (linear, 12.0, 3.0),
            (linear, 22.0, 3.0),
            // (1.2¹ - 1) / (1.2² - 1)
            (exponential, 6.0, 0.2 / 0.44),
            (exponential, 7.0, 1.0),
        ] {
            assert!((width.at(zoom) - expected).abs() < 1e-5, "{zoom}: {} ≠ {expected}", width.at(zoom));
        }
    }
}
