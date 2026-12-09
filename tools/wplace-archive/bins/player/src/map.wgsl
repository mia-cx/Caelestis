// Draws resident pages. Each instance is one page (or the part of an ancestor page standing
// in for one) as a screen rectangle; the fragment shader reads its palette index from the
// page pool, four samples per word, and looks up the colour. Index 0 is unpainted.

struct View {
    size: vec2<f32>, // the drawing area, in physical pixels
    _pad: vec2<f32>,
};

const PAGE: u32 = 1000u;
const SLOT_WORDS: u32 = 250000u; // PAGE * PAGE / 4

@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var<uniform> palette: array<vec4<f32>, 256>;
@group(0) @binding(2) var<storage, read> pool: array<u32>;

struct Instance {
    @location(0) rect: vec4<f32>, // x0, y0, x1, y1 in physical pixels from the area's top left
    @location(1) uv: vec4<f32>,   // u0, v0, u1, v1 in page samples
    @location(2) slot: u32,
};

struct Varyings {
    @builtin(position) position: vec4<f32>,
    @location(0) uv: vec2<f32>,
    @location(1) @interpolate(flat) slot: u32,
};

@vertex
fn vs(@builtin(vertex_index) vertex: u32, instance: Instance) -> Varyings {
    // A triangle strip: (0,0) (1,0) (0,1) (1,1).
    let corner = vec2<f32>(f32(vertex & 1u), f32(vertex >> 1u));
    let pixel = mix(instance.rect.xy, instance.rect.zw, corner);
    var out: Varyings;
    out.position = vec4<f32>(pixel.x / view.size.x * 2.0 - 1.0, 1.0 - pixel.y / view.size.y * 2.0, 0.0, 1.0);
    out.uv = mix(instance.uv.xy, instance.uv.zw, corner);
    out.slot = instance.slot;
    return out;
}

@fragment
fn fs(in: Varyings) -> @location(0) vec4<f32> {
    let sample = min(vec2<u32>(max(floor(in.uv), vec2<f32>(0.0))), vec2<u32>(PAGE - 1u));
    let i = sample.y * PAGE + sample.x;
    let word = pool[in.slot * SLOT_WORDS + i / 4u];
    let index = (word >> ((i % 4u) * 8u)) & 0xffu;
    if index == 0u {
        discard;
    }
    return palette[index];
}
