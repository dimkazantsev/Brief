# Back4app public visual QA / БРИФ

This deploys the existing Rust HTTP server and Rust-generated browser WASM, with the six approved demo assets, to the existing temporary Free QA app. It is intentionally **not** a connected workspace. The Rust loopback integration modes and security checks are unchanged.

## Prepare and publish

From a clean checkout of the task branch, select an already verified code commit and use a new directory outside the repository:

```bash
bash deploy/back4app/prepare-public-qa.sh c88ab476b2961dbe16d2e91ba72a3f84786088d0 /tmp/brief-public-qa
```

The script takes a Git commit and exports only 20 allowlisted source files, including locked Rust manifests. It copies the independently versioned Dockerfile from this checkout. It rejects an existing output path. Review the bundle, then run the official Back4app upload command for the existing QA app in the output directory and deploy the returned upload and manifest. Do not copy .env files, credentials, data dumps, or test users. Do not change plans or create another app.

The container builds Rust on 1.85.1, compiles WASM, and runs unprivileged with the platform PORT. Public QA has no live auth or database access. Do not supply provider or runtime credentials to this image.

## Verify

After Back4app reports READY, confirm the actual expiry time and then run:

```bash
python3 deploy/back4app/verify-public-qa.py https://YOUR-QA-ORIGIN /tmp/brief-public-qa
```

The check requires live HTTPS, matches the six served source assets byte for byte, checks the WASM header and checks the disabled config and protected route denials. It does not substitute for visual or authenticated end-to-end testing.

A Free address can expire after approximately one hour, as observed in the previous deployment logs. A new deployment refreshes the address, not the database privileges or release acceptance. Never call this permanent hosting or a completed connected RUST 04A release.

## Remaining gate

The dedicated Neon runtime role must be activated through the owner's secure configuration, and a separately protected QA HTTPS boundary must be approved and configured before live Neon browser E2E and external delivery. Do not weaken the existing loopback checks, use an owner DSN, enable registration, or put secrets in this repository or public demo configuration.
