#!/usr/bin/env bash
set -euo pipefail
export PATH="$HOME/.cargo/bin:$PATH"
if ! command -v rustup >/dev/null; then
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  url=https://static.rust-lang.org/rustup/archive/1.28.2/x86_64-unknown-linux-gnu/rustup-init
  curl --proto '=https' --tlsv1.2 -fsSL "$url" -o "$tmp/rustup-init"
  curl --proto '=https' --tlsv1.2 -fsSL "$url.sha256" -o "$tmp/rustup-init.sha256"
  read -r expected _ < "$tmp/rustup-init.sha256"
  printf '%s  %s\n' "$expected" "$tmp/rustup-init" | sha256sum --check --strict
  chmod 700 "$tmp/rustup-init"
  "$tmp/rustup-init" -y --no-modify-path --profile minimal --default-toolchain none
fi
rustup toolchain install 1.85.1 --profile minimal --target wasm32-unknown-unknown --component rustfmt,clippy
rustc +1.85.1 --version
