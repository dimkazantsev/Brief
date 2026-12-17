#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.cargo/bin:$PATH"
cargo +1.85.1 fmt --all -- --check
cargo +1.85.1 clippy --locked --offline --all-targets -- -D warnings
cargo +1.85.1 test --locked --offline
cargo +1.85.1 build --locked --offline --release --target wasm32-unknown-unknown
mkdir -p dist/api
cp site/index.html site/style.css site/app.mjs site/rust-core.mjs site/bootstrap.mjs site/shell.mjs dist/
cp target/wasm32-unknown-unknown/release/brief_core.wasm dist/
printf '%s\n' '{"registrationEnabled":false,"environment":"qa","release":"0.9.18","engine":"rust-wasm-v1","authEngine":"disabled","authBackend":"rust-integration-tested","accessBackend":"rust-integration-tested","workBackend":"rust-integration-tested"}' > dist/api/config
node --check dist/app.mjs
node --check dist/bootstrap.mjs
node --check dist/shell.mjs
node --check site/work-live.mjs
node --test ../tests/calendar-zone.test.mjs
node --test tests/wasm.test.mjs
wc -c dist/brief_core.wasm
