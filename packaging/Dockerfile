# syntax=docker/dockerfile:1
#
# Delight in one container: the release binary with the editor baked in,
# a persistent /data volume and nothing else (no Node, Bun or database).
#
#   docker build -f packaging/Dockerfile -t delight:test .
#
# The build needs BuildKit (Docker Buildx), for the cache mounts and for
# packaging/Dockerfile.dockerignore.
#   docker run --rm --memory=1g --cpus=1 -p 127.0.0.1:7410:7410 \
#     -e DELIGHT_INSECURE_HTTP=1 -v delight-data:/data delight:test
#
# (Loopback-only publishing as above may use plain HTTP; anything reachable
# from elsewhere sets DELIGHT_PUBLIC_URL=https://… instead.)
#
# See packaging/README.md for pairing an agent and for the smoke test.

ARG BUN_VERSION=1.4.4
ARG RUST_VERSION=1
ARG DEBIAN_RELEASE=bookworm

# 1. The editor's static files.
FROM oven/bun:${BUN_VERSION} AS editor
WORKDIR /src
COPY . .
# The hoisted linker: Bun 1.4.4's default isolated install panics on Linux
# with this lockfile (index out of bounds), while hoisted installs cleanly.
RUN bun install --frozen-lockfile --linker=hoisted \
 && bunx turbo run build --filter=@delight/editor \
 && test -f apps/editor/dist/index.html

# 2. The server, with the editor embedded (the build fails if it is missing).
FROM rust:${RUST_VERSION}-slim-${DEBIAN_RELEASE} AS server
WORKDIR /src
COPY . .
COPY --from=editor /src/apps/editor/dist apps/editor/dist
ENV DELIGHT_REQUIRE_EDITOR=1
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/src/target \
    cargo build --release --locked -p delight-server \
 && install -D -m 0755 target/release/delight /out/delight

# 3. The image people run.
FROM debian:${DEBIAN_RELEASE}-slim
RUN groupadd --system --gid 10001 delight \
 && useradd --system --uid 10001 --gid delight --home-dir /data --shell /usr/sbin/nologin delight \
 && mkdir -p /data/projects /data/state \
 && chown -R delight:delight /data
COPY --from=server /out/delight /usr/local/bin/delight

# Remote access needs HTTPS: run with DELIGHT_PUBLIC_URL=https://... behind a
# proxy, or DELIGHT_INSECURE_HTTP=1 when the port is published on loopback
# only. Without either the server explains this and stops.
ENV DELIGHT_PROJECTS=/data/projects \
    DELIGHT_DATA_DIR=/data/state \
    DELIGHT_ADDR=0.0.0.0:7410 \
    DELIGHT_REMOTE=1 \
    DELIGHT_HEADLESS_RENDERING=off

USER delight
WORKDIR /data
VOLUME ["/data"]
EXPOSE 7410

HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD ["/usr/local/bin/delight", "health"]

ENTRYPOINT ["/usr/local/bin/delight"]
CMD ["serve"]
