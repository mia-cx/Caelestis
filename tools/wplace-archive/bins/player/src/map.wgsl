// Draws the map with one triangle covering the drawing area. Each pixel finds the canvas
// point under it and filters the pyramid there: trilinear between the two levels around the
// zoom, or, zoomed in past one screen pixel per canvas pixel, level 0 with anti-aliased pixel
// edges. Samples come through a page table, so filtering crosses page edges without seams,
// and a page still loading is read from the ancestor standing in for it.
//
// Colours are linear light, premultiplied by alpha.

const PAGE: u32 = 1000u;

// One level's pages in view, as a grid of entries in `table`.
struct Grid {
    page0: vec2<u32>,  // the first column and row, in pages
    size: vec2<u32>,   // columns, rows; 0 when the grid is unused
    offset: vec2<f32>, // where the reference point falls, in samples from the grid's corner
    level: u32,
    base: u32,         // the grid's first entry in `table`
};

struct View {
    background: vec4<f32>,
    origin: vec2<f32>, // the canvas point at the area's top left, relative to the reference point
    size: vec2<f32>,   // the drawing area, in physical pixels
    scale: f32,        // canvas pixels per physical pixel
    lod: f32,          // log2(scale)
    srgb_target: u32,  // 1 when the target encodes sRGB itself
    _pad: u32,
    grids: array<Grid, 2>, // the finer level, then the coarser one
};

@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var<uniform> palette: array<vec4<f32>, 256>;
// Per page: 0 for nothing to draw, else 1 << 31 | levels up to the stand-in << 16 | slot.
@group(0) @binding(2) var<storage, read> table: array<u32>;
@group(0) @binding(3) var indexed: texture_2d_array<u32>; // level 0: palette indices
@group(0) @binding(4) var color: texture_2d_array<f32>;   // levels 1 and up: sRGB-encoded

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

// Sample `at` (grid coordinates) of grid `g`.
fn texel(g: Grid, at: vec2<i32>) -> vec4<f32> {
    if any(at < vec2<i32>(0)) {
        return vec4<f32>(0.0);
    }
    let cell = vec2<u32>(at) / PAGE;
    if any(cell >= g.size) {
        return vec4<f32>(0.0);
    }
    let entry = table[g.base + cell.y * g.size.x + cell.x];
    if entry == 0u {
        return vec4<f32>(0.0);
    }
    let slot = entry & 0xffffu;
    let up = vec2<u32>((entry >> 16u) & 0xffu);
    // The same canvas spot in the stand-in, `up` levels coarser (the page itself when 0).
    let sample = (g.page0 * PAGE + vec2<u32>(at)) >> up;
    let local = sample - ((g.page0 + cell) >> up) * PAGE;
    if g.level + up.x == 0u {
        return palette[textureLoad(indexed, local, slot, 0).r];
    }
    return textureLoad(color, local, slot, 0);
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

fn at_level(g: Grid, canvas: vec2<f32>) -> vec2<f32> {
    return canvas / f32(1u << g.level) + g.offset;
}

fn srgb(c: vec3<f32>) -> vec3<f32> {
    return select(1.055 * pow(c, vec3<f32>(1.0 / 2.4)) - 0.055, c * 12.92, c <= vec3<f32>(0.0031308));
}

@fragment
fn fs(in: Varyings) -> @location(0) vec4<f32> {
    // Snapped to the pixel's centre: interpolating across the big triangle is off by ~1e-4.
    let canvas = view.origin + (floor(in.pixel) + 0.5) * view.scale;
    let fine = view.grids[0];
    var c: vec4<f32>;
    if view.lod <= 0.0 {
        c = filtered(fine, at_level(fine, canvas), 1.0 / view.scale);
    } else {
        c = filtered(fine, at_level(fine, canvas), 1.0);
        let coarse = view.grids[1];
        if coarse.size.x > 0u {
            c = mix(c, filtered(coarse, at_level(coarse, canvas), 1.0), fract(view.lod));
        }
    }
    let rgb = c.rgb + view.background.rgb * (1.0 - c.a);
    if view.srgb_target == 1u {
        return vec4<f32>(rgb, 1.0);
    }
    return vec4<f32>(srgb(rgb), 1.0);
}
