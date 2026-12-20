#!/usr/bin/env bash
# Builds crates/carousel-wasm for the browser and writes ES-module bindings to
# src/wasm/pkg/ (generated, not committed). `pnpm wasm` runs this, and `pnpm dev`
# / `pnpm build` run it first.
#
# Needs: rustup target wasm32-unknown-unknown, and wasm-bindgen-cli at exactly
# the version of the `wasm-bindgen` crate in Cargo.lock:
#   cargo install wasm-bindgen-cli --version <x> --locked
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
out="$root/src/wasm/pkg"
profile="${WASM_PROFILE:-release}"

# Homebrew's rustup keeps its proxies off the default PATH.
export PATH="$HOME/.cargo/bin:/opt/homebrew/opt/rustup/bin:$PATH"

want="$(awk '/^name = "wasm-bindgen"$/ { getline; gsub(/version = |"/, ""); print; exit }' "$root/Cargo.lock")"
have="$(wasm-bindgen --version 2>/dev/null | awk '{ print $2 }' || true)"
if [[ -z "$have" ]]; then
  echo "build-wasm: wasm-bindgen-cli not found. Run: cargo install wasm-bindgen-cli --version $want --locked" >&2
  exit 1
fi
if [[ -n "$want" && "$have" != "$want" ]]; then
  echo "build-wasm: wasm-bindgen-cli is $have but Cargo.lock wants $want. Run: cargo install wasm-bindgen-cli --version $want --locked" >&2
  exit 1
fi

cargo_flags=(-p carousel-wasm --target wasm32-unknown-unknown --manifest-path "$root/Cargo.toml")
if [[ "$profile" == "release" ]]; then
  cargo_flags+=(--release)
fi
# The workspace release profile strips symbols, which also drops the
# `target_features` section wasm-bindgen reads. Keep it for this build only.
CARGO_PROFILE_RELEASE_STRIP=false cargo build "${cargo_flags[@]}"

target_dir="$(cargo metadata --format-version 1 --no-deps --manifest-path "$root/Cargo.toml" \
  | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).target_directory))')"
profile_dir="$profile"
[[ "$profile" == "dev" ]] && profile_dir="debug"
wasm="$target_dir/wasm32-unknown-unknown/$profile_dir/carousel_wasm.wasm"

rm -rf "$out"
wasm-bindgen "$wasm" --target web --out-dir "$out" --out-name carousel_wasm

# Optional size pass; skipped when binaryen is not installed.
if command -v wasm-opt >/dev/null 2>&1 && [[ "$profile" == "release" ]]; then
  wasm-opt -Oz --enable-bulk-memory --enable-nontrapping-float-to-int \
    "$out/carousel_wasm_bg.wasm" -o "$out/carousel_wasm_bg.wasm"
fi

echo "build-wasm: wrote $out ($(du -h "$out/carousel_wasm_bg.wasm" | cut -f1) wasm)"
