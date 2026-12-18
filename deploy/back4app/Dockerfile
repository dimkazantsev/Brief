# Public visual preview is the default. The opt-in hosted mode only accepts synthetic QA configuration.
FROM rust:1.85.1-bookworm AS build
WORKDIR /src
ENV CARGO_BUILD_JOBS=2
COPY auth-rust/ auth-rust/
COPY unified/ unified/
RUN rustup target add wasm32-unknown-unknown \
    && cargo build --manifest-path unified/Cargo.toml --locked --release --target wasm32-unknown-unknown \
    && cargo build --manifest-path auth-rust/Cargo.toml --locked --release
RUN mkdir -p /out/site \
    && cp unified/site/index.html unified/site/style.css unified/site/app.mjs unified/site/rust-core.mjs unified/site/bootstrap.mjs unified/site/shell.mjs unified/site/work.html unified/site/work-live.mjs unified/site/calendar-zone.mjs /out/site/ \
    && cp unified/target/wasm32-unknown-unknown/release/brief_core.wasm /out/site/ \
    && cp auth-rust/target/release/brief-auth /out/
FROM debian:bookworm-slim
WORKDIR /app
COPY --from=build /out/ /app/
ENV PORT=8080 BRIEF_AUTH_MODE=disabled BRIEF_PUBLIC_QA=true BRIEF_QA_ASSET_DIR=/app/site
USER 65532:65532
EXPOSE 8080
ENTRYPOINT ["/app/brief-auth"]
