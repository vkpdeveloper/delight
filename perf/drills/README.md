# Failure drills

Drills that prove Delight keeps acknowledged work through crashes, full disks
and stalled viewers, and that time cold and warm starts. Each one runs the
release `delight` binary against a seeded Atom project in its own folders and
port, so the drills never touch your own projects.

```sh
perf/drills/run.sh all       # builds the release server and seed tool, then runs every drill
perf/drills/run.sh crash     # or one drill: crash, disk, viewer, start
perf/drills/run.sh all --skip-build --stall-seconds 25 --port 7450 --out /tmp/drills
```

Needs `bun` and `cargo`. Results go to `perf-results/<date>-drills-<time>/`:
`summary.md` (hardware, build SHA, dataset, configuration and each drill's
result), `results.json`, and a folder per drill with server logs and files.
The script exits 0 only when every drill passed; a drill that could not run
is reported as NOT RUN and fails the run.

## The drills

| Drill               | What it does                                                                                                                                                                                 | Passes when                                                                                                                                                                                                                                                                      |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `crash`             | Three agents write to three artboards; the server is killed with `SIGKILL` mid-writes, three times. After each restart every receipt is reconciled.                                          | Every acknowledged write is in the stored state with its content, retrying each acknowledged `operationId` returns `replayed: true` at the same revision, every unanswered write either committed or not (never half), and the file passes `integrity_check`.                    |
| `disk` (checkpoint) | The project lives on a 64 MiB disk image (`hdiutil create` and `attach` inside the drill, detached at the end). The image is filled, then a checkpoint is created and a large write is sent. | Both are refused with `disk_full` and a next step, the server stays up, nothing half-made is listed, and after space is freed the same requests (same `operationId`) succeed.                                                                                                    |
| `disk` (export)     | The image is filled to less than the project's size, then a copy is exported.                                                                                                                | The export is refused with `disk_full`, no partial file is left, the retry after freeing space writes a copy that passes `integrity_check`, and the project file reopens after a restart without `integrity_failed`, with the checkpoint and the earlier refused write readable. |
| `viewer`            | A live viewer in its own process mirrors the three artboards while agents write. The viewer is frozen with `SIGSTOP` for the stall time while writes go on, then resumed.                    | Writes keep being acknowledged during the stall, and once the viewer has recovered (by reconnecting, `resyncRequired` or patches) its artboards match a fresh read exactly.                                                                                                      |
| `start`             | Five cold starts (new process to first full read of the three artboards) and ten warm sessions on a running server.                                                                          | The timings are reported.                                                                                                                                                                                                                                                        |

The disk drills need macOS for `hdiutil`; elsewhere they are reported as
NOT RUN. Cold starts don't flush the OS file cache, since that needs admin
rights; they measure a new server process, not a cold disk.
