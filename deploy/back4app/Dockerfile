# Reproducible, asset-only public QA image for BRIEF RUST 04A.
# No production auth, database credentials, or live work routes are exposed.
FROM rust:1.85.1-bookworm AS build
WORKDIR /build
RUN rustup target add wasm32-unknown-unknown
COPY auth-rust/ auth-rust/
COPY unified/ unified/
RUN cargo build --manifest-path auth-rust/Cargo.toml --release --locked \
 && cargo build --manifest-path unified/Cargo.toml --release --locked --target wasm32-unknown-unknown
RUN mkdir -p /out/site \
 && cp unified/site/index.html unified/site/style.css unified/site/app.mjs unified/site/rust-core.mjs unified/site/bootstrap.mjs unified/site/shell.mjs /out/site/ \
 && cp unified/target/wasm32-unknown-unknown/release/brief_core.wasm /out/site/ \
 && cp auth-rust/target/release/brief-auth /out/brief-auth
FROM debian:bookworm-slim
WORKDIR /app
COPY --from=build /out/ /app/
ENV BRIEF_AUTH_MODE=disabled BRIEF_PUBLIC_QA=true BRIEF_QA_ASSET_DIR=/app/site PORT=8080
USER 65532:65532
EXPOSE 8080
ENTRYPOINT ["/app/brief-auth"]
