// Copies the map's kept picture (see `kept.rs`) to the canvas, pixel for pixel.

@group(0) @binding(0) var picture: texture_2d<f32>;

struct Varyings {
    @builtin(position) position: vec4<f32>,
    @location(0) at: vec2<f32>, // from the area's top left, 0 to 1 across it
};

@vertex
fn vs(@builtin(vertex_index) vertex: u32) -> Varyings {
    let ndc = vec2<f32>(f32(vertex & 1u), f32(vertex >> 1u)) * 4.0 - 1.0;
    return Varyings(vec4<f32>(ndc, 0.0, 1.0), vec2<f32>(ndc.x + 1.0, 1.0 - ndc.y) * 0.5);
}

@fragment
fn fs(in: Varyings) -> @location(0) vec4<f32> {
    return textureLoad(picture, vec2<u32>(in.at * vec2<f32>(textureDimensions(picture))), 0);
}
