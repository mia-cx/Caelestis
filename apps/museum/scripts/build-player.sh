#!/bin/sh
# Builds the wasm player (tools/wplace-archive/bins/player) into static/player/<hash>, a
# folder named by its files' content, so browsers cache them for good (static/_headers) and
# a new build is a new URL. vite.config.ts hands the folder to the page.
# Needs rustup's wasm32-unknown-unknown target and wasm-bindgen-cli at the version in
# tools/wplace-archive/Cargo.lock.
set -eu
app=$(cd "$(dirname "$0")/.." && pwd)
archive=$app/../../tools/wplace-archive
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT

# rust-toolchain.toml applies from the archive's directory, not from --manifest-path.
cd "$archive"
# Every visitor downloads and compiles it before the map draws: link-time optimisation and
# leaving out function names make it a quarter smaller, and it decodes as fast.
cargo rustc -p wpa-player --lib --release --target wasm32-unknown-unknown --crate-type cdylib \
  --config 'profile.release.lto="fat"' --config profile.release.codegen-units=1 \
  --config 'profile.release.panic="abort"'
wasm-bindgen --target web --no-typescript --remove-name-section --out-dir "$out" \
  target/wasm32-unknown-unknown/release/wpa_player.wasm

hash=$(cd "$out" && find . -type f | LC_ALL=C sort | xargs shasum -a 256 | shasum -a 256 | cut -c1-16)
rm -rf "$app/static/player"
mkdir -p "$app/static/player/$hash"
cp -R "$out/." "$app/static/player/$hash"
