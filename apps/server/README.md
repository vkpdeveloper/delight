# Delight runtime

One executable, `delight`, that serves the editor, the MCP endpoint agents
connect to, and the live channel the editor uses for patches and presence. It
needs no Node, Bun, database server or cloud account.

```sh
cargo run -p delight-server            # http://127.0.0.1:7410
cargo run -p delight-server -- --dev   # also accepts the Vite dev server at localhost:5173
```

## Addresses

The banner shows two addresses, and so does `GET /api/runtime`:

- **Editor**: `http://127.0.0.1:7410/`, for people.
- **MCP**: `http://127.0.0.1:7410/mcp`, for agents.

By default Delight listens on loopback only. Listening on another interface
needs `--remote`, and then people sign in with a one-time link from
`delight signin-link`. Put remote access behind HTTPS and pass `--public-url`.

## Pairing an agent

```sh
delight pair --name "Claude Code"            # prints the token once
export DELIGHT_TOKEN=dlt_...
claude mcp add --transport http delight http://127.0.0.1:7410/mcp \
  --header "Authorization: Bearer $DELIGHT_TOKEN"
```

Delight keeps only a SHA-256 hash of each token, in `agents.json` in the data
directory (mode 0600). `--project FILE` limits a token to some projects.
`delight agents` lists agents and `delight agents revoke ID` stops a token at
once. The connect examples the server shows read the token from
`$DELIGHT_TOKEN`, so they're safe to copy and share.

## Options

| Flag | Environment | Default |
| --- | --- | --- |
| `--projects DIR` | `DELIGHT_PROJECTS` | `~/Delight` |
| `--addr HOST:PORT` | `DELIGHT_ADDR` | `127.0.0.1:7410` |
| `--remote` | `DELIGHT_REMOTE=1` | off |
| `--public-url URL` | `DELIGHT_PUBLIC_URL` | none |
| `--allowed-host HOST` | `DELIGHT_ALLOWED_HOSTS` | loopback names |
| `--allowed-origin ORIGIN` | `DELIGHT_ALLOWED_ORIGINS` | same origin |
| `--data-dir DIR` | `DELIGHT_DATA_DIR` | platform data folder |
| `--require-signin` | `DELIGHT_REQUIRE_SIGNIN=1` | off |
| `--max-open-projects N` | | 32 |
| `--idle-timeout SECS` | | 600 |
| `--cache-mib N` | | 256 |

Logs go to stderr; set `DELIGHT_LOG=debug` for more.

## MCP

Streamable HTTP at `/mcp`, protocol versions 2025-11-25, 2025-06-18 and
2025-03-26. `POST` carries JSON-RPC and is answered with JSON; `DELETE` ends a
session; `GET` returns 405 because the server opens no event stream.
`initialize` returns an `Mcp-Session-Id` that later requests must send.

There are 15 tools: `project`, `context`, `selection`, `find`, `read`,
`canvas`, `write`, `tokens`, `components`, `assets`, `inspect`, `lint`,
`history`, `checkpoint` and `export`. Every change needs `scope`
(`artboard:<id>`, `page:<id>`, `library` or `project`), the scope's `revision`
from the last read, and a new `operationId`. Repeating an `operationId` with the
same change returns the first result; reusing it for a different change is
refused. Errors come back as tool results with `isError: true` and
`{ error: { code, message, retryable, details } }`.

### Agent identity

Each session records who is working so the editor can tell agents apart:

- **Client**, from `clientInfo.name`, normalized to a kind such as `claude`,
  `codex`, `t3code`, `cursor` or `gemini`, with a label such as "Claude".
- **Model and reasoning effort**, from any of: `model` and `reasoningEffort`
  (or `reasoning`, `effort`) in `clientInfo` or in `_meta` on `initialize` or
  any `tools/call`; the `X-Delight-Agent-Model` and
  `X-Delight-Agent-Reasoning` headers; or the `agent` argument of the
  `context` tool, `{ "model": "...", "reasoning": "...", "name": "..." }`.
- **A two-word name and a color**, unique among connected sessions. The
  `X-Delight-Agent-Name` header or `context`'s `agent.name` can set the name.

Every change carries this author, and so does every patch and presence update
the editor receives.

## Live channel

`GET /ws?project=<id or file>` upgrades to a WebSocket (protocol 1). Messages
are JSON text frames with a `type`.

- The editor sends `open`, `subscribe { all, outline, library, artboards }`,
  `call { id, tool, args }`, `presence { state }` and `ping`.
- The server sends `hello`, `opened` (with everyone present), `subscribed`,
  `result`, `patch`, `stale` (a scope you don't follow changed), `presence`
  (people and agents; `state: null` when someone leaves), `resync` (you fell
  behind, read again), `pong` and `error`.

Agent presence has `phase` (`reading`, `writing`, `done` or `failed`), `tool`,
`scope` and `targets`, the node IDs the agent is working on.

The editor's Vite dev server should proxy `/api`, `/ws` and `/mcp` to
`http://127.0.0.1:7410`.

## Storage

Project contents live behind the `Engine` and `Document` traits in
`src/engine`. Until the `.delight` storage engine lands, the server uses an
in-memory stand-in that keeps changes only while it runs, and says so in the
banner and in `/api/runtime`.

Each open project has one worker thread and a short bounded queue, so writes to
a project are serialized and a full queue answers `busy` with a retry hint.
Saves are acknowledged before patches go out, and a viewer that falls behind
is told to resync instead of slowing anyone down. Idle projects close after
`--idle-timeout`, and the least recently used close first when over
`--max-open-projects` or `--cache-mib`.

## Checks

```sh
cargo test -p delight-server
bash apps/server/scripts/smoke.sh
cargo run --release -p delight-server --example latency -- --agents 6 --seconds 20
```

The latency check runs six agents with editors watching and one editor that
never reads, first on separate projects and then on one shared project, and
fails when the write p95 reaches 100 ms. Pass `--threads 1` to approximate a
1 vCPU server.
