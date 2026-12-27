#!/bin/sh
# Builds wpa-card (tools/wplace-archive/crates/card), which draws link previews in the Worker,
# into src/lib/server/card/card.wasm for src/lib/server/card.ts to import. Needs rustup's
# wasm32-unknown-unknown target.
set -eu
app=$(cd "$(dirname "$0")/.." && pwd)
# rust-toolchain.toml applies from the archive's directory, not from --manifest-path.
cd "$app/../../tools/wplace-archive"
# Every Workers runtime has wasm's vector instructions.
RUSTFLAGS="-C target-feature=+simd128" cargo build -p wpa-card --lib --release --target wasm32-unknown-unknown --config profile.release.strip=true
mkdir -p "$app/src/lib/server/card"
cp target/wasm32-unknown-unknown/release/wpa_card.wasm "$app/src/lib/server/card/card.wasm"
