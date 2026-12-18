# Delight runtime

One executable, `delight`, that serves the editor, the MCP endpoint agents
connect to, and the live channel the editor uses for patches and presence. It
needs no Node, Bun, database server or cloud account.

```sh
cargo run -p delight-server            # http://127.0.0.1:7410
cargo run -p delight-server -- --dev   # works with the Vite editor at localhost:5173 and sends people there
```

## Addresses

The banner shows two addresses, and so does `GET /api/runtime`:

- **Editor**: `http://127.0.0.1:7410/`, for people.
- **MCP**: `http://127.0.0.1:7410/mcp`, for agents.

By default Delight listens on loopback only. Listening on another interface
needs `--remote`, and then people sign in with a one-time link from
`delight signin-link`. Remote access needs HTTPS: put Delight behind an HTTPS
proxy and pass `--public-url https://...`. Only for a private network you
trust, `--insecure-http` allows plain HTTP instead.

A design link (`/p/prj_...`) never grants access by itself. Opened without a
sign-in, it shows a sign-in page and comes back to the same design after the
person signs in.

## Pairing an agent

```sh
delight pair --name "Claude Code"            # prints the token once
export DELIGHT_TOKEN=dlt_...
claude mcp add --transport http delight http://127.0.0.1:7410/mcp \
  --header "Authorization: Bearer $DELIGHT_TOKEN"
```

Delight keeps only a SHA-256 hash of each token, in `agents.json` in the data
directory (mode 0600). `--project FILE` limits a token to some projects.
`--permissions LIST` limits what it may do: `read`, `subscribe`, `write`,
`export`, `inspect` and `restore`, comma separated, with `all` (the default),
`read-only` and `-name` to leave one out (`--permissions all,-restore`). A
call it isn't allowed gets `permission_denied`. `delight signin-link` takes
the same option for a person's sign-in; only a sign-in with every permission
can pair or revoke agents in the editor.
`delight agents` lists agents and `delight agents revoke ID` stops a token at
once. The connect examples the server shows read the token from
`$DELIGHT_TOKEN`, so they're safe to copy and share.

## Options

| Flag                      | Environment                | Default              |
| ------------------------- | -------------------------- | -------------------- |
| `--projects DIR`          | `DELIGHT_PROJECTS`         | `~/Delight`          |
| `--addr HOST:PORT`        | `DELIGHT_ADDR`             | `127.0.0.1:7410`     |
| `--remote`                | `DELIGHT_REMOTE=1`         | off                  |
| `--public-url URL`        | `DELIGHT_PUBLIC_URL`       | none                 |
| `--insecure-http`         | `DELIGHT_INSECURE_HTTP=1`  | off                  |
| `--allowed-host HOST`     | `DELIGHT_ALLOWED_HOSTS`    | loopback names       |
| `--allowed-origin ORIGIN` | `DELIGHT_ALLOWED_ORIGINS`  | same origin          |
| `--data-dir DIR`          | `DELIGHT_DATA_DIR`         | platform data folder |
| `--require-signin`        | `DELIGHT_REQUIRE_SIGNIN=1` | off                  |
| `--max-open-projects N`   |                            | 32                   |
| `--idle-timeout SECS`     |                            | 600                  |
| `--cache-mib N`           |                            | 256                  |

Logs go to stderr; set `DELIGHT_LOG=debug` for more.

## MCP

Streamable HTTP at `/mcp`, protocol versions 2025-11-25, 2025-06-18 and
2025-03-26. `POST` carries JSON-RPC and is answered with JSON, or with a short
event stream when the client accepts only `text/event-stream`. `DELETE` ends a
session, and `GET` returns 405 because the server opens no standing stream.
`initialize` returns an `Mcp-Session-Id` that later requests must send, and its
`instructions` are the shared server instructions.

There are 15 tools, defined once in `crates/protocol`: `project`, `context`,
`selection`, `find`, `read`, `canvas`, `write`, `tokens`, `components`,
`assets`, `inspect`, `lint`, `history`, `checkpoint` and `export`. A change
sends a new `operationId`, the revisions it read in `expect` (the generation,
plus the artboards, document or library it touches) and its `ops`. Repeating
an `operationId` with the same change returns the first result with
`replayed: true`; reusing it for a different change is refused. A failed call
is a tool result with `isError: true` and `{ "error": { "code", "message",
... } }` as its text, where the error carries the current revisions or a
`nextAction` when those help the agent recover.

### Agent identity

An agent declares itself before its first change by calling `context` with
`agent: { "model": "...", "reasoningEffort": "..." }`, and may suggest a
two-word `displayName`. A change before that is refused with
`agent_identity_required`. The runtime then gives the session an actor:

- **Client kind**, guessed from `clientInfo.name` on `initialize`: `codex`,
  `claudeCode`, `claude`, `cursor`, `vscode`, `gemini` or `other`. The
  declaration can override it.
- **Model and reasoning effort**, exactly as declared.
- **A two-word name and a color** that no other agent in the project is using.

Every change records its actor, so nodes and artboards carry `lastEditedBy`,
patches carry `actorId`, and the editor sees agents' presence, with what they
are doing and where, as they work. Declaring a different model or effort later
makes a new actor with the same name and color. `/api/runtime` lists the
connected clients, and `/api/metrics` lists the active agents.

## Live channel

`GET /ws` upgrades to a WebSocket that speaks the sync messages in
`crates/protocol`, as JSON text frames tagged by `type`.

- The editor sends `hello` first, then `subscribe` (outline, library, an
  artboard, presence or issues), `unsubscribe`, `write`, `presence`, `resync`
  and `ping`.
- The server answers `hello` with `welcome` (the session, the person's actor
  and the limits), then sends `subscribed` with a snapshot, `patch`,
  `writeAccepted`, `presenceUpserted`, `presenceRemoved`, `resyncRequired`,
  `generationChanged`, `pong` and `error`.

A viewer whose socket falls behind gets `resyncRequired` with reason `behind`
instead of slowing anyone down, and `resync` brings it back with a fresh
snapshot.

The editor's Vite dev server should proxy `/api`, `/ws` and `/mcp` to
`http://127.0.0.1:7410`.

## Storage and the boundaries

The runtime reaches projects through three traits in `src/boundary.rs`:
`ToolHandler` answers MCP tool calls with the session's ID and client,
`SyncHub` serves live connections, and `Lifecycle` ticks, reports stats and
saves on shutdown. They are documented for the crates that will implement them:
the MCP tools, the sync hub and the wiring that joins them to the document
store.

Until those land, `src/standin` implements all three. It keeps each open
project in memory and writes it to `<name>.delight.json` in the projects folder
a moment after each change and when it closes. That format is the stand-in's
own, not a `.delight` file, and the banner and `/api/runtime` say so. It
handles page, artboard and node changes; other tools and ops say they are not
available yet.

Each open project has one worker thread and a short bounded queue, so writes to
a project are serialized and a full queue answers `queue_full` with a retry
hint. Saves are acknowledged before patches go out. Idle projects close after
`--idle-timeout`. When more than `--max-open-projects` are open, or their saved
size passes `--cache-mib`, the least recently used ones that nothing is using
close first and reopen from their files when needed.

## Checks

```sh
cargo test -p delight-server
bash apps/server/scripts/smoke.sh
cargo run --release -p delight-server --example latency -- --agents 6 --seconds 20
```

The latency check runs Claude Code and Codex agents with editors watching and
one editor that never reads, first on separate projects and then on one shared
project, and fails when the write p95 reaches 100 ms. Pass `--threads 1` to approximate a
1 vCPU server.
