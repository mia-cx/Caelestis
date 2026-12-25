// Draws the map with one triangle covering the drawing area. Each pixel finds the canvas
// point under it and filters the pyramid there: trilinear between the two levels around the
// zoom, or, zoomed in past one screen pixel per canvas pixel, level 0 with anti-aliased pixel
// edges. Samples come through a page table, so filtering crosses page edges without seams,
// and a page still loading is read from the ancestor standing in for it. Columns run on past
// either edge of the world into the next copy of it, so the map wraps east to west.
//
// The art may be faded, letting the background or a map under the canvas show through it.
// The heatmap (see `heat.rs`) and tile grid each draw over the art at their own opacity.
// A sample that just changed may flash white, fading to its colour (see `flash.rs`).
//
// Colours are linear light, premultiplied by alpha.

const PAGE: u32 = 1000u;
const TILE: f32 = 1000.0;
const CANVAS_TILES: f32 = 2048.0;
const HEAT_ACTIVITY: u32 = 1u;
const HEAT_CONTESTED: u32 = 2u;
const RAMP_STOPS: u32 = 5u;
const FLASH_ROUND: f32 = 255.0; // ticks before the flash clock comes round
const FLASH_TICKS: f32 = 25.0; // ticks a flash takes
const PIXEL_HEAT: u32 = 0x40000000u; // a table entry whose slot has per-pixel heat

// One level's pages in view, as a grid of entries in `table`.
struct Grid {
    page0: vec2<i32>,  // the first column and row, in pages; columns unwrapped
    size: vec2<u32>,   // columns, rows; 0 when the grid is unused
    offset: vec2<f32>, // where the reference point falls, in samples from the grid's corner
    level: u32,
    base: u32,         // the grid's first entry in `table`
};

// The heatmap's areas in view, as texels of `heat` (see `HeatGrid` in `heat.rs`).
struct Heat {
    offset: vec2<f32>, // where the reference point falls, in areas from the texture's corner
    size: vec2<u32>,   // texels in use
    area: f32,         // canvas pixels along an area's side
    tiles: f32,        // tiles in an area
    end: f32,          // the weight of the day the window ends in
    start: f32,        // the weight of the day the window starts in
    top: f32,          // the value at the top of the ramp
    support: f32,      // contested: the least pixel changes in an area that earn a share
    _pad: vec2<f32>,
};

struct View {
    background: vec4<f32>,
    bg_srgb: vec4<f32>, // xyz: srgb(background.rgb), w: 1.0 / scale
    inv_strides: vec4<f32>, // x: 1/(1<<grids[0].level), y: 1/(1<<grids[1].level), z: fract(lod), w: unused
    origin: vec2<f32>, // the canvas point at the area's top left, relative to the reference point
    size: vec2<f32>,   // the drawing area, in physical pixels
    scale: f32,        // canvas pixels per physical pixel
    lod: f32,          // log2(scale)
    srgb_target: u32,  // 1 when the target encodes sRGB itself
    grid_alpha: f32,   // the tile grid's opacity; 0 hides it
    tile0: vec2<f32>,  // where the reference point falls within its tile, in tiles
    tile_row0: f32,    // the reference point's tile row
    heat_mode: u32,    // 0 none, else HEAT_ACTIVITY or HEAT_CONTESTED
    flash: f32,        // the flash clock, in ticks from 1; 0 draws no flashes
    pixel_top: f32,    // the per-pixel count at the top of the ramp; 0 when none is drawn
    heat_opacity: f32, // how strongly the heat ramp covers the map, 0 to 1
    art: f32,          // how opaque the art is, 0 to 1
    heat: Heat,
    ramp: array<vec4<f32>, RAMP_STOPS>, // the heat ramp, low to high; alpha is its opacity
    grids: array<Grid, 2>, // the finer level, then the coarser one
};

@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var<uniform> palette: array<vec4<f32>, 256>;
// Per page: 0 for nothing to draw, else 1 << 31 | levels up to the stand-in << 16 | slot.
// Uniform arrays have a 16-byte stride. Four entries per vector keep MAX_ENTRIES in 8 KiB
// on both WebGPU and WebGL2, which has no storage buffers.
@group(0) @binding(2) var<uniform> table: array<vec4<u32>, 512>;
@group(0) @binding(3) var indexed: texture_2d_array<u32>; // level 0: palette indices
@group(0) @binding(4) var color: texture_2d_array<f32>;   // levels 1 and up: sRGB-encoded
// Per area: layer 0 the measure the heat counts, layer 1 the overpaints contested divides by
// it; each texel the whole periods, the day the window ends in, the day it starts in.
@group(0) @binding(5) var heat: texture_2d_array<f32>;
// Per level-0 slot whose table entries carry PIXEL_HEAT: each pixel's count (see `pixels.rs`).
@group(0) @binding(6) var pixel_heat: texture_2d_array<u32>;
// Per slot of `indexed` and of `color`: the tick each sample last changed at, or 0.
@group(0) @binding(7) var flash_indexed: texture_2d_array<u32>;
@group(0) @binding(8) var flash_color: texture_2d_array<u32>;

struct Varyings {
    @builtin(position) position: vec4<f32>,
    @location(0) pixel: vec2<f32>, // physical pixels from the area's top left
};

@vertex
fn vs(@builtin(vertex_index) vertex: u32) -> Varyings {
    let ndc = vec2<f32>(f32(vertex & 1u), f32(vertex >> 1u)) * 4.0 - 1.0;
    var out: Varyings;
    out.position = vec4<f32>(ndc, 0.0, 1.0);
    out.pixel = vec2<f32>(ndc.x + 1.0, 1.0 - ndc.y) * 0.5 * view.size;
    return out;
}

fn page_entry(g: Grid, cell: vec2<u32>) -> u32 {
    let i = g.base + cell.y * g.size.x + cell.x;
    return table[i / 4u][i % 4u];
}

// `c` with the flash of a sample stamped `stamp` over it, as `wpa_view::flash::cover` fades it.
fn flashed(c: vec4<f32>, stamp: u32) -> vec4<f32> {
    if stamp == 0u {
        return c;
    }
    let since = view.flash - f32(stamp);
    let age = select(since, since + FLASH_ROUND, since < 0.0);
    return mix(c, vec4<f32>(1.0), pow(clamp(1.0 - age / FLASH_TICKS, 0.0, 1.0), 5.0));
}

// Sample `at` (grid coordinates) of grid `g`.
fn texel(g: Grid, at: vec2<i32>) -> vec4<f32> {
    if any(at < vec2<i32>(0)) {
        return vec4<f32>(0.0);
    }
    let uat = vec2<u32>(at);
    let cell = uat / PAGE;
    if any(cell >= g.size) {
        return vec4<f32>(0.0);
    }
    let entry = page_entry(g, cell);
    if entry == 0u {
        return vec4<f32>(0.0);
    }
    let slot = entry & 0xffffu;
    let up = (entry >> 16u) & 0xffu;
    // The same canvas spot in the stand-in, `up` levels coarser (the page itself when 0):
    // the page's place among the stand-in's 2^up × 2^up descendants, which a whole copy of
    // the world leaves unchanged, so unwrapped columns need no wrapping here.
    let page = g.page0 + vec2<i32>(cell);
    let within = vec2<u32>(page & vec2<i32>((1 << up) - 1));
    let local = (within * PAGE + uat - cell * PAGE) >> vec2<u32>(up);
    if g.level + up == 0u {
        let c = palette[textureLoad(indexed, local, slot, 0).r];
        if view.flash == 0.0 {
            return c;
        }
        return flashed(c, textureLoad(flash_indexed, local, slot, 0).r);
    }
    let c = textureLoad(color, local, slot, 0);
    if view.flash == 0.0 {
        return c;
    }
    return flashed(c, textureLoad(flash_color, local, slot, 0).r);
}

// Grid `g` filtered at `s` (samples, edges on integers). `sharpness` 1 is bilinear; above 1
// the blend narrows to the last 1/sharpness of each sample, an anti-aliased hard edge.
fn filtered(g: Grid, s: vec2<f32>, sharpness: f32) -> vec4<f32> {
    let p = s - 0.5;
    let corner = floor(p);
    let f = clamp((p - corner - 0.5) * sharpness + 0.5, vec2<f32>(0.0), vec2<f32>(1.0));
    let at = vec2<i32>(corner);
    let top = mix(texel(g, at), texel(g, at + vec2<i32>(1, 0)), f.x);
    let bottom = mix(texel(g, at + vec2<i32>(0, 1)), texel(g, at + vec2<i32>(1, 1)), f.x);
    return mix(top, bottom, f.y);
}

fn at_level(g: Grid, canvas: vec2<f32>, inv_stride: f32) -> vec2<f32> {
    return canvas * inv_stride + g.offset;
}

fn srgb(c: vec3<f32>) -> vec3<f32> {
    return select(1.055 * pow(c, vec3<f32>(1.0 / 2.4)) - 0.055, c * 12.92, c <= vec3<f32>(0.0031308));
}

// The canvas's output while a map shows through it: premultiplied linear `rgb` covering `a`
// of the pixel. The browser blends the canvas over the map in sRGB (out = p + map * (1 - alpha)),
// not in linear light as the player does, which would turn a mip's faint coverage (one painted
// pixel of sixteen) near-invisible. So this hands over the colour and alpha whose sRGB blend
// over the map's background `bg` (linear) gives exactly what blending over `bg` in linear
// light gives without the map: faint coverage grows a little more opaque instead, and over the
// map's roads and labels the result stays close.
fn see_through(rgb: vec3<f32>, a: f32, bg: vec3<f32>, under: vec3<f32>) -> vec4<f32> {
    let want = srgb(rgb + bg * (1.0 - a));
    // p = want - under * (1 - alpha) must lie in [0, alpha]: brighter than the background needs
    // alpha >= (want - under) / (1 - under), darker needs alpha >= 1 - want / under.
    let brighter = (want - under) / max(1.0 - under, vec3<f32>(1e-6));
    let darker = 1.0 - want / max(under, vec3<f32>(1e-6));
    let need = select(darker, brighter, want >= under);
    let alpha = clamp(max(a, max(need.r, max(need.g, need.b))), 0.0, 1.0);
    return vec4<f32>(clamp(want - under * (1.0 - alpha), vec3<f32>(0.0), vec3<f32>(alpha)), alpha);
}

// The ramp at `v` in [0, 1], straight alpha.
fn ramp(v: f32) -> vec4<f32> {
    let x = clamp(v, 0.0, 1.0) * f32(RAMP_STOPS - 1u);
    let i = min(u32(x), RAMP_STOPS - 2u);
    return mix(view.ramp[i], view.ramp[i + 1u], x - f32(i));
}

// Where the heatmap sits on the ramp at `canvas`, or below 0 for no heat there.
fn heat_value(canvas: vec2<f32>) -> f32 {
    let cell = vec2<i32>(floor(canvas / view.heat.area + view.heat.offset));
    if any(cell < vec2<i32>(0)) || any(cell >= vec2<i32>(view.heat.size)) {
        return -1.0;
    }
    let weights = vec4<f32>(1.0, view.heat.end, view.heat.start, 0.0);
    let counted = dot(textureLoad(heat, cell, 0, 0), weights);
    if view.heat_mode == HEAT_ACTIVITY {
        if counted <= 0.0 {
            return -1.0;
        }
        return log(1.0 + counted / view.heat.tiles) / log(1.0 + view.heat.top);
    }
    if counted < view.heat.support {
        return -1.0;
    }
    let overpaints = dot(textureLoad(heat, cell, 1, 0), weights);
    return overpaints / counted / view.heat.top;
}

// Level-0 grid `g`'s per-pixel count at sample `at`, or -1 where its page has none.
fn pixel_count(g: Grid, at: vec2<i32>) -> i32 {
    if any(at < vec2<i32>(0)) {
        return -1;
    }
    let cell = vec2<u32>(at) / PAGE;
    if any(cell >= g.size) {
        return -1;
    }
    let entry = page_entry(g, cell);
    if (entry & PIXEL_HEAT) == 0u {
        return -1;
    }
    return i32(textureLoad(pixel_heat, vec2<u32>(at) - cell * PAGE, entry & 0xffffu, 0).r);
}

// The heat at `canvas`: per pixel where level 0's pages have it, the busiest pixel under
// the screen pixel; else per area.
fn heat_at(canvas: vec2<f32>) -> f32 {
    let fine = view.grids[0];
    if view.pixel_top > 0.0 && fine.level == 0u {
        let s = at_level(fine, canvas, view.inv_strides.x);
        let low = vec2<i32>(floor(s - 0.5 * view.scale));
        let high = min(vec2<i32>(floor(s + 0.499 * view.scale)), low + 1);
        var count = -1;
        for (var y = low.y; y <= high.y; y++) {
            for (var x = low.x; x <= high.x; x++) {
                count = max(count, pixel_count(fine, vec2<i32>(x, y)));
            }
        }
        if count == 0 {
            return -1.0;
        }
        if count > 0 {
            return log(1.0 + f32(count)) / log(1.0 + view.pixel_top);
        }
    }
    return heat_value(canvas);
}

// Finish a pixel's colour `c` when no overlay (heatmap, grid, flash) is active.
fn finish_plain(c_in: vec4<f32>) -> vec4<f32> {
    let c = c_in * view.art;
    let bg = view.background.rgb * view.background.a;
    let rgb = c.rgb + bg * (1.0 - c.a);
    let a = c.a + view.background.a * (1.0 - c.a);
    if view.background.a == 0.0 {
        return see_through(rgb, a, view.background.rgb, view.bg_srgb.xyz);
    }
    if view.srgb_target == 1u {
        return vec4<f32>(rgb, a);
    }
    return vec4<f32>(srgb(rgb / max(a, 1e-6)) * a, a);
}

// Branchless filter of a resident, in-bounds level-0 grid (no stand-ins, empty pages, or
// overlays). Divides by PAGE once and steps across page boundaries arithmetically.
@fragment
fn fs_indexed(in: Varyings) -> @location(0) vec4<f32> {
    let fine = view.grids[0];
    let s = (view.origin + (floor(in.pixel) + 0.5) * view.scale) + fine.offset;
    let p = s - 0.5;
    let corner = floor(p);
    let f = clamp((p - corner - 0.5) * view.bg_srgb.w + 0.5, vec2<f32>(0.0), vec2<f32>(1.0));
    let uat = vec2<u32>(corner);
    let cell0 = uat / PAGE;
    let loc0 = uat - cell0 * PAGE;
    let wx = u32(loc0.x == PAGE - 1u);
    let wy = u32(loc0.y == PAGE - 1u);
    let lx1 = loc0.x + 1u - wx * PAGE;
    let ly1 = loc0.y + 1u - wy * PAGE;
    let s00 = page_entry(fine, cell0) & 0xffffu;
    let s10 = page_entry(fine, cell0 + vec2<u32>(wx, 0u)) & 0xffffu;
    let s01 = page_entry(fine, cell0 + vec2<u32>(0u, wy)) & 0xffffu;
    let s11 = page_entry(fine, cell0 + vec2<u32>(wx, wy)) & 0xffffu;
    let top = mix(
        palette[textureLoad(indexed, loc0, s00, 0).r],
        palette[textureLoad(indexed, vec2<u32>(lx1, loc0.y), s10, 0).r],
        f.x,
    );
    let bottom = mix(
        palette[textureLoad(indexed, vec2<u32>(loc0.x, ly1), s01, 0).r],
        palette[textureLoad(indexed, vec2<u32>(lx1, ly1), s11, 0).r],
        f.x,
    );
    return finish_plain(mix(top, bottom, f.y));
}

fn filtered_color_dense(g: Grid, s: vec2<f32>) -> vec4<f32> {
    let p = s - 0.5;
    let corner = floor(p);
    let f = p - corner;
    let uat = vec2<u32>(corner);
    let cell0 = uat / PAGE;
    let loc0 = uat - cell0 * PAGE;
    let wx = u32(loc0.x == PAGE - 1u);
    let wy = u32(loc0.y == PAGE - 1u);
    let lx1 = loc0.x + 1u - wx * PAGE;
    let ly1 = loc0.y + 1u - wy * PAGE;
    let s00 = page_entry(g, cell0) & 0xffffu;
    let s10 = page_entry(g, cell0 + vec2<u32>(wx, 0u)) & 0xffffu;
    let s01 = page_entry(g, cell0 + vec2<u32>(0u, wy)) & 0xffffu;
    let s11 = page_entry(g, cell0 + vec2<u32>(wx, wy)) & 0xffffu;
    let top = mix(
        textureLoad(color, loc0, s00, 0),
        textureLoad(color, vec2<u32>(lx1, loc0.y), s10, 0),
        f.x,
    );
    let bottom = mix(
        textureLoad(color, vec2<u32>(loc0.x, ly1), s01, 0),
        textureLoad(color, vec2<u32>(lx1, ly1), s11, 0),
        f.x,
    );
    return mix(top, bottom, f.y);
}

// Branchless trilinear filter of two resident, in-bounds colour grids (levels 1+, no overlays).
@fragment
fn fs_color(in: Varyings) -> @location(0) vec4<f32> {
    let canvas = view.origin + (floor(in.pixel) + 0.5) * view.scale;
    let fine = view.grids[0];
    let coarse = view.grids[1];
    let c0 = filtered_color_dense(fine, at_level(fine, canvas, view.inv_strides.x));
    let c1 = filtered_color_dense(coarse, at_level(coarse, canvas, view.inv_strides.y));
    return finish_plain(mix(c0, c1, view.inv_strides.z));
}

@fragment
fn fs(in: Varyings) -> @location(0) vec4<f32> {
    // Snapped to the pixel's centre: interpolating across the big triangle is off by ~1e-4.
    let canvas = view.origin + (floor(in.pixel) + 0.5) * view.scale;
    let fine = view.grids[0];
    var c: vec4<f32>;
    if view.lod <= 0.0 {
        c = filtered(fine, at_level(fine, canvas, view.inv_strides.x), view.bg_srgb.w);
    } else {
        c = filtered(fine, at_level(fine, canvas, view.inv_strides.x), 1.0);
        let coarse = view.grids[1];
        let blend = view.inv_strides.z;
        if coarse.size.x > 0u && blend > 0.0 {
            c = mix(c, filtered(coarse, at_level(coarse, canvas, view.inv_strides.y), 1.0), blend);
        }
    }
    // Faded art covers less of the pixel; premultiplied, so its colour scales with it.
    c *= view.art;
    // Over the background, which is transparent (alpha 0) while a map under the canvas shows
    // through: then `rgb` is premultiplied by the canvas's coverage `a`.
    let bg = view.background.rgb * view.background.a;
    var rgb = c.rgb + bg * (1.0 - c.a);
    var a = c.a + view.background.a * (1.0 - c.a);
    var plain_bg = c.a == 0.0;

    if view.heat_mode != 0u {
        let v = heat_at(canvas);
        if v >= 0.0 {
            let h = ramp(v);
            rgb = mix(rgb, h.rgb, h.a * view.heat_opacity);
            a = mix(a, 1.0, h.a * view.heat_opacity);
            plain_bg = false;
        }
    }

    if view.grid_alpha > 0.0 {
        let tiles = canvas / TILE + view.tile0;
        let edge = abs(tiles - round(tiles)) * TILE * view.bg_srgb.w; // physical pixels to each nearest edge
        // Columns wrap, so every vertical edge is drawn; horizontal ones stop at the canvas.
        let row = view.tile_row0 + round(tiles.y);
        let near = select(edge.x, min(edge.x, edge.y), row >= 0.0 && row <= CANVAS_TILES);
        let y = view.tile_row0 + tiles.y;
        let line = (1.0 - smoothstep(0.5, 1.5, near)) * f32(y >= 0.0 && y <= CANVAS_TILES);
        if line > 0.0 {
            let ink = select(vec3<f32>(1.0), vec3<f32>(0.0), dot(rgb, vec3<f32>(0.2126, 0.7152, 0.0722)) > 0.25);
            rgb = mix(rgb, ink, line * view.grid_alpha);
            a = mix(a, 1.0, line * view.grid_alpha);
            plain_bg = false;
        }
    }

    if view.background.a == 0.0 {
        return see_through(rgb, a, view.background.rgb, view.bg_srgb.xyz);
    }
    if view.srgb_target == 1u {
        return vec4<f32>(rgb, a);
    }
    if plain_bg {
        return vec4<f32>(view.bg_srgb.xyz, 1.0);
    }
    // Encoded straight, then premultiplied again.
    return vec4<f32>(srgb(rgb / max(a, 1e-6)) * a, a);
}
