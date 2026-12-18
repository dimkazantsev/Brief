#!/usr/bin/env bash
# Build the WASM and stage only the isolated Rust Preview inputs.
set -euo pipefail
[[ $# == 1 ]] || { echo "Usage: $0 <new-output-dir>" >&2; exit 2; }
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$root"
stage="$1"
mkdir -- "$stage"
stage="$(cd "$stage" && pwd)"
cargo build --manifest-path unified/Cargo.toml --release --locked --target wasm32-unknown-unknown
install -d "$stage/api" "$stage/auth-rust/src" "$stage/site" "$stage/public"
printf "" > "$stage/public/.keep"
cp Cargo.toml Cargo.lock vercel.json "$stage/"
cp api/brief.rs "$stage/api/"
cp auth-rust/Cargo.toml "$stage/auth-rust/"
git ls-files -z auth-rust/src | while IFS= read -r -d '' file; do
    [[ -f "$file" && ! -L "$file" ]]
    install -D -m 644 "$file" "$stage/$file"
done
for file in index.html style.css app.mjs rust-core.mjs bootstrap.mjs shell.mjs work.html work-live.mjs calendar-zone.mjs; do
    install -m 644 "unified/site/$file" "$stage/site/$file"
done
install -m 644 unified/target/wasm32-unknown-unknown/release/brief_core.wasm "$stage/site/"
printf 'Isolated preview bundle staged: %s\n' "$stage"
