# Packaging

Delight ships as one executable, `delight`, with the editor built into it.
It needs no Node, Bun, external database or cloud account: projects are
`.delight` files in a folder you choose.

## The single binary

```sh
bun install
bunx turbo run build --filter=@delight/editor   # the editor's static files
DELIGHT_REQUIRE_EDITOR=1 cargo build --release -p delight-server
./target/release/delight --projects ~/Delight
```

`DELIGHT_REQUIRE_EDITOR=1` makes a missing editor build a build error, so a
release can't ship without it. Without it a release build still works and
warns that the editor is missing.

At start the binary prints the viewer address, the MCP address and the
memory settings. Other commands:

- `delight projects [--projects DIR] [--json]` lists the project files and
  whether this build can open them. A file saved by a newer version shows a
  message and is never written to.
- `delight health` exits 0 when the server answers (the container uses it).
- `delight pair --name NAME` pairs an agent and prints its token once.

Memory: `--cache-mib` (default 256) is shared by the open projects, so each
open project gets between 256 KiB and 16 MiB of page cache; with a small
budget fewer projects stay open at once, so the total stays inside it. Projects nobody is using are
closed after `--idle-timeout` (default 600 s), and at most
`--max-open-projects` (default 32) stay open. Headless rendering is off on a
host with 2 GiB of memory or less unless `DELIGHT_HEADLESS_RENDERING=1`.

## The container

The image builds with BuildKit (Docker Buildx): the Dockerfile uses cache
mounts, and `packaging/Dockerfile.dockerignore` keeps the build context
small. Docker Desktop has it already. With another engine, install the
buildx plugin first, or run the build where Buildx is available.

```sh
docker build -f packaging/Dockerfile -t delight:test .
# On this machine only: publish on loopback and accept plain HTTP on purpose.
docker run -d --name delight --memory=1g --cpus=1 \
  -e DELIGHT_INSECURE_HTTP=1 \
  -p 127.0.0.1:7410:7410 -v delight-data:/data delight:test
docker exec delight delight pair --name "My agent" --json

# For other machines: put Delight behind an HTTPS proxy and give its address.
docker run -d --name delight --memory=1g --cpus=1 \
  -e DELIGHT_PUBLIC_URL=https://delight.example.com \
  -p 127.0.0.1:7410:7410 -v delight-data:/data delight:test
```

The image runs as a non-root user and keeps everything in the `/data`
volume: projects in `/data/projects`, agent credentials and recent files in
`/data/state`. It listens on all interfaces inside the container
(`DELIGHT_REMOTE=1`), and remote access needs HTTPS: the server won't start
until you give either `DELIGHT_PUBLIC_URL` with an `https://` address or
`DELIGHT_INSECURE_HTTP=1`. Use the second only when the port is published on
`127.0.0.1`, as in the first example, or on a network you trust. The health
check (`delight health`) works with either.

## Checks

- `packaging/check-offline.sh` copies a seeded project file to a fresh
  folder, starts the release binary with an empty environment (`env -i` with
  an empty `PATH`, so no Node or Bun) on loopback only, edits the project through
  MCP, restarts, and edits it again.
- `packaging/container-smoke.sh` runs the image with `--memory=1g --cpus=1`,
  checks its health, edits a project in the volume, restarts the container
  and edits it again. It exits 2 without running anything when no container
  runtime is installed.

The binary makes no outbound connections, so it runs the same with the
network off. The scripts don't switch the network off themselves, since
that needs a system setting; they bind to loopback and give the binary no
environment.
