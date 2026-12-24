#!/usr/bin/env bash
# Builds every template (and Photo dump arrangement) at every aspect with the
# fixture photos and has the core check them: valid, no text on a cut, no
# wrapped or cut-off line.
#   scripts/check-templates.sh            check all
#   scripts/check-templates.sh <name>...  also render these to target/templates/<name>/
#                                         (a name is a JSON file there without its suffix)
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.cargo/bin:/opt/homebrew/opt/rustup/bin:$PATH"
# Its own folder per run, so runs at the same time do not disturb each other.
out="${TEMPLATE_OUT:-$PWD/target/templates}"
rm -f "$out"/*.json
mkdir -p "$out"
TEMPLATE_OUT="$out" pnpm -s vitest run src/templates/export.test.ts
for name in "$@"; do
  cargo run -q -p carousel-core --example render_fixture -- "$out/$name.json" crates/carousel-core/tests/fixtures/images "$out/$name" >/dev/null
  echo "rendered $out/$name/slide_*.png"
done
cargo run -q -p carousel-core --example check_templates -- "$out"
