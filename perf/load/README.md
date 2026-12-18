# Load harness (W3-02)

`perf/load/run.sh` runs the synthetic trace from `docs/plan.md` section 6
against a Delight server and writes a summary to
`perf-results/<date>-<profile>-<time>/summary.md`.

```sh
perf/load/run.sh small-server --warmup 1 --minutes 5
perf/load/run.sh mac-mini-stretch --warmup 1 --minutes 5
perf/load/run.sh small-server --warmup 1 --minutes 5 --target http://127.0.0.1:7410
```

## Profiles

| Profile            | Server                                                                                                                                   | Dataset                       | Clients                                                                        | Full run      | p95 target |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------ | ------------- | ---------- |
| `small-server`     | W2-08 image, `--memory=1g --cpus=1` (no swap) when a container runtime answers, else the release binary, labelled "not resource-limited" | 6 projects of 100,000 layers  | first half: 6 projects, one client each; second half: 6 clients on one project | 10 + 480 min  | 100 ms     |
| `mac-mini-stretch` | release binary                                                                                                                           | 10 projects of 100,000 layers | 100 clients, 10 per project                                                    | 10 + 1440 min | 50 ms      |

The plan's "5 projects repeated across 10" for the stretch run is taken as 10
projects seeded the same way, 10 clients each.

A run shorter than the profile's full length is a **short check**. Its
summary opens with "SHORT CHECK: not a performance gate" and words every
target as "met in the short check" or "missed in the short check". The
8-hour and 24-hour runs are the same command with the default lengths.

## What a run does

1. Builds `delight-agent-sim` (and the server or the image) in release mode.
2. Starts the server, pairs the trace with it and, for the container, signs
   in for `/api/metrics` and `/ws`.
3. Seeds every project through MCP: 20 artboards of groups of 50 layers (a
   frame, a linked Button instance and 48 text layers).
4. Runs the trace. Each client has its own MCP session and frame, writes a
   batch every 2 s, reads context every 10 s and saves a named checkpoint
   every 10 min, all staggered, plus one more write on every minute mark,
   when all clients write together. The mix is 70% text and property
   edits, 20% subtree inserts and replacements of 10 to 50 layers, and 10%
   moves, duplicates and deletes; inserts and removals balance around 300
   layers per client. One viewer per written artboard times each write from
   send to patch arrival, and the queue is polled after every burst.
5. Samples the server's RSS and CPU every 5 s, then 30 s with no clients.
6. Stops the server and checks every acknowledged write and checkpoint in
   the ledger (`acks.jsonl`) against the project files: each receipt, each
   layer's properties, its last writer and revision, the order of each
   client's sections in its frame, and each checkpoint. A client that gave
   up on a write after a timeout or a broken connection can't tell whether
   it landed, so it notes that in the ledger and its frame's order is
   reported as not compared from then on. Then it restarts the server,
   checks again through MCP, stops it and checks the files once more.
7. Writes `summary.md` and `summary.json`.

If the server stops during the trace, for example when the container is
killed for running out of memory, the run still writes its summary: the
out-of-memory row is missed with the server's exit code, and `run.sh` exits
with 1 instead of a harness error. If it stopped while seeding, the summary
says how many layers were seeded and the server's peak memory until then.

The container image is built with `docker buildx build`, because
`packaging/Dockerfile` uses BuildKit cache mounts. Where `docker buildx`
doesn't answer, build the image where BuildKit works and pass
`--no-image-build --image NAME`, or point `DOCKER` at a docker command that
has buildx.

With `--target` the trace runs against a server that is already running:
there is no restart and no process sampling, and the integrity check reads
the server through MCP.

## Run folder

| File                         | What it holds                                                                                                                                           |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `summary.md`, `summary.json` | The result: hardware, dataset, configuration, git SHA, targets, latency by operation type, clients, live updates, memory, queue, history and integrity. |
| `trace.json`                 | Everything the trace measured.                                                                                                                          |
| `dataset.json`               | The seeded projects.                                                                                                                                    |
| `seed-progress.csv`          | `unix_ms,project,layers` after each seeding write, so a run cut short during seeding shows how far it got.                                              |
| `acks.jsonl`                 | Every acknowledged write and checkpoint, with what the store must hold, and a note when a client lost track of its frame's child order.                 |
| `integrity-*.json`           | One report per integrity check.                                                                                                                         |
| `store-*.json`               | Project file sizes, checkpoints and open times.                                                                                                         |
| `samples.csv`                | `epoch_ms,rss_bytes,cpu_pct` every 5 s.                                                                                                                 |
| `run-info.txt`               | Machine and server facts from `run.sh`.                                                                                                                 |
| `server.log`, `data/`        | The server's log and its projects.                                                                                                                      |

Commit-to-paint needs the editor's own frame timing and is reported as not
measured; the summary shows the end-to-end time instead. Strict lint waits
are not measured either: the trace writes with each project's default
checks.

The trace's own tests run with `cargo test -p delight-agent-sim trace`.
