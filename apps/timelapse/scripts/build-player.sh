#!/bin/sh
# Builds the wasm player (tools/wplace-archive/bins/player) into static/player.
# Needs rustup's wasm32-unknown-unknown target and wasm-bindgen-cli at the version in
# tools/wplace-archive/Cargo.lock.
set -eu
app=$(cd "$(dirname "$0")/.." && pwd)
archive=$app/../../tools/wplace-archive

# rust-toolchain.toml applies from the archive's directory, not from --manifest-path.
cd "$archive"
cargo rustc -p wpa-player --lib --release --target wasm32-unknown-unknown --crate-type cdylib
wasm-bindgen --target web --no-typescript --out-dir "$app/static/player" \
  target/wasm32-unknown-unknown/release/wpa_player.wasm
