#!/usr/bin/env bash
# Package only the approved public visual QA assets and locked Rust sources.
# Usage: bash deploy/back4app/prepare-public-qa.sh <verified-commit> <new-output-dir>
set -euo pipefail
if [[ $# != 2 ]]; then
    echo "Usage: $0 <verified-commit> <new-output-dir>" >&2
    exit 2
fi
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
commit="$(git -C "$root" rev-parse --verify --end-of-options "$1^{commit}")"
out="$2"
sources=(
    auth-rust/Cargo.toml
    auth-rust/Cargo.lock
    auth-rust/src/main.rs
    auth-rust/src/access.rs
    auth-rust/src/projects.rs
    auth-rust/src/neon_identity.rs
    auth-rust/src/neon_work.rs
    auth-rust/src/public_qa.rs
    auth-rust/src/reminder_delivery.rs
    unified/Cargo.toml
    unified/Cargo.lock
    unified/src/lib.rs
    unified/site/index.html
    unified/site/style.css
    unified/site/app.mjs
    unified/site/rust-core.mjs
    unified/site/bootstrap.mjs
    unified/site/shell.mjs
    auth-rust/src/projects/timetable_parser.rs
    auth-rust/src/projects/timetable_source.rs
)
# mkdir without -p rejects an existing path and never overwrites a previous bundle.
mkdir -- "$out"
out="$(cd "$out" && pwd)"
git -C "$root" archive --format=tar "$commit" -- "${sources[@]}" | tar -xf - -C "$out"
if find "$out" -type l -print -quit | grep -q .; then
    echo "Refusing archive with symbolic links" >&2
    exit 1
fi
cp -- "$root/deploy/back4app/Dockerfile" "$out/Dockerfile"
echo "Public QA source: $commit"
echo "Package: $out"
echo "Authentication and database connection remain disabled."
