//! Translates `src/map.wgsl` into GLSL ES 3.00 for the WebGL2 renderer (`src/gl.rs`), so
//! both renderers draw from one shader. Writes `map_glsl.rs` to `OUT_DIR`: each stage's
//! source, and the GLSL names of the uniform blocks and textures behind each WGSL binding.

use std::fmt::Write as _;

use naga::back::glsl;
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
    let binding = |handle: naga::Handle<naga::GlobalVariable>| module.global_variables[handle].binding.as_ref().expect("a bound global").binding;

    let mut out = String::new();
    let emit = |stage: naga::ShaderStage, entry_point: &str| {
        let pipeline = glsl::PipelineOptions { shader_stage: stage, entry_point: entry_point.into(), multiview: None };
        let mut code = String::new();
        let reflection = glsl::Writer::new(&mut code, &module, &info, &options, &pipeline, Default::default())
            .and_then(|mut writer| writer.write())
            .expect("map.wgsl translates to GLSL");
        let blocks: Vec<_> = reflection.uniforms.into_iter().map(|(handle, block)| (block, binding(handle))).collect();
        let textures: Vec<_> = reflection
            .texture_mapping
            .into_iter()
            .map(|(texture, mapping)| (texture, binding(mapping.texture)))
            .collect();
        (code, blocks, textures)
    };

    let (vs_code, vs_blocks, vs_textures) = emit(naga::ShaderStage::Vertex, "vs");
    writeln!(out, "pub const VERTEX: &str = {vs_code:?};").unwrap();

    for (name, entry_point, check_full) in [
        ("FRAGMENT", "fs", true),
        ("FRAGMENT_INDEXED", "fs_indexed", false),
        ("FRAGMENT_COLOR", "fs_color", false),
    ] {
        let (fs_code, mut blocks, mut textures) = emit(naga::ShaderStage::Fragment, entry_point);
        blocks.extend(vs_blocks.iter().cloned());
        textures.extend(vs_textures.iter().cloned());
        blocks.sort();
        blocks.dedup();
        textures.sort();
        textures.dedup();
        if check_full {
            // gl.rs keeps a buffer for each of bindings 0–2 and a texture for each of 3–8.
            let bound = |pairs: &[(String, u32)]| pairs.iter().map(|&(_, binding)| binding).collect::<std::collections::BTreeSet<_>>();
            assert!(bound(&blocks).into_iter().eq(0..3), "map.wgsl's uniform blocks moved from bindings 0–2: {blocks:?}");
            assert!(bound(&textures).into_iter().eq(3..9), "map.wgsl's textures moved from bindings 3–8: {textures:?}");
        }
        writeln!(out, "pub const {name}: &str = {fs_code:?};").unwrap();
        writeln!(out, "pub const {name}_BLOCKS: &[(&str, u32)] = &{blocks:?};").unwrap();
        writeln!(out, "pub const {name}_TEXTURES: &[(&str, u32)] = &{textures:?};").unwrap();
    }
    let path = std::path::Path::new(&std::env::var("OUT_DIR").unwrap()).join("map_glsl.rs");
    std::fs::write(path, out).expect("writing map_glsl.rs");
}
