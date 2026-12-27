//! Translates `src/map.wgsl` into GLSL ES 3.00 for the WebGL2 renderer (`src/gl.rs`), so
//! both renderers draw from one shader. Writes `map_glsl.rs` to `OUT_DIR`: the vertex stage's
//! source, the fragment stage's for each `Variant` (`src/gpu.rs`), and the GLSL names of the
//! uniform blocks and textures behind each WGSL binding.

use std::fmt::Write as _;

use naga::back::{glsl, pipeline_constants::process_overrides};
use naga::valid::{Capabilities, ValidationFlags, Validator};

fn main() {
    println!("cargo::rerun-if-changed=src/map.wgsl");
    let source = std::fs::read_to_string("src/map.wgsl").expect("reading map.wgsl");
    let module = naga::front::wgsl::parse_str(&source).expect("map.wgsl parses");
    let info = Validator::new(ValidationFlags::all(), Capabilities::empty())
        .validate(&module)
        .expect("map.wgsl validates");
    // Drawn straight into the canvas, so without wgpu's flip into texture space.
    let options = glsl::Options {
        version: glsl::Version::Embedded { version: 300, is_webgl: true },
        writer_flags: glsl::WriterFlags::empty(),
        ..Default::default()
    };
    let mut out = String::new();
    let mut blocks = Vec::new();
    let mut textures = Vec::new();
    let mut fragments = Vec::new();
    // As `Variant::overrides` in src/gpu.rs, in the same order.
    for (decorated, level_0, resident) in [
        (false, false, true),
        (false, true, true),
        (false, false, false),
        (false, true, false),
        (true, true, false),
    ] {
        let overrides = [("decorated", decorated), ("level_0", level_0), ("resident", resident)]
            .map(|(name, on)| (name.to_owned(), f64::from(u8::from(on))));
        let (module, info) = process_overrides(&module, &info, None, &overrides.into_iter().collect()).expect("map.wgsl's overrides");
        let binding = |handle: naga::Handle<naga::GlobalVariable>| module.global_variables[handle].binding.as_ref().expect("a bound global").binding;
        let mut translate = |stage, entry_point: &str| {
            let pipeline = glsl::PipelineOptions { shader_stage: stage, entry_point: entry_point.into(), multiview: None };
            let mut code = String::new();
            let reflection = glsl::Writer::new(&mut code, &module, &info, &options, &pipeline, Default::default())
                .and_then(|mut writer| writer.write())
                .expect("map.wgsl translates to GLSL");
            blocks.extend(reflection.uniforms.into_iter().map(|(handle, block)| (block, binding(handle))));
            textures.extend(reflection.texture_mapping.into_iter().map(|(texture, mapping)| (texture, binding(mapping.texture))));
            code
        };
        if fragments.is_empty() {
            writeln!(out, "pub const VERTEX: &str = {:?};", translate(naga::ShaderStage::Vertex, "vs")).unwrap();
        }
        fragments.push(translate(naga::ShaderStage::Fragment, "fs"));
    }
    writeln!(out, "pub const FRAGMENTS: [&str; {}] = {fragments:?};", fragments.len()).unwrap();
    blocks.sort();
    blocks.dedup();
    textures.sort();
    textures.dedup();
    // gl.rs keeps a buffer for each of bindings 0–2 and a texture for each of 3–8.
    let bound = |pairs: &[(String, u32)]| pairs.iter().map(|&(_, binding)| binding).collect::<std::collections::BTreeSet<_>>();
    assert!(bound(&blocks).into_iter().eq(0..3), "map.wgsl's uniform blocks moved from bindings 0–2: {blocks:?}");
    assert!(bound(&textures).into_iter().eq(3..9), "map.wgsl's textures moved from bindings 3–8: {textures:?}");
    writeln!(out, "/// Each uniform block, in either stage, and its WGSL binding.").unwrap();
    writeln!(out, "pub const BLOCKS: &[(&str, u32)] = &{blocks:?};").unwrap();
    writeln!(out, "/// Each texture, in either stage, and its WGSL binding.").unwrap();
    writeln!(out, "pub const TEXTURES: &[(&str, u32)] = &{textures:?};").unwrap();
    let path = std::path::Path::new(&std::env::var("OUT_DIR").unwrap()).join("map_glsl.rs");
    std::fs::write(path, out).expect("writing map_glsl.rs");
}
