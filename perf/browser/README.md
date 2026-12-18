# Browser scale (W3-03)

Playwright checks that the editor stays smooth at the spec's scale:

| Spec                     | What it checks                                                                                                                                                                  |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scale-page.spec.ts`     | The 100,000-node page: initial interaction delay while it loads, mounted layers, tab memory, and pan and zoom at 60 fps at the whole page, 50% and 100%                         |
| `dense-artboard.spec.ts` | The dense artboard (10,000 layers in 1440 x 1900): pan and zoom at 60 fps                                                                                                       |
| `huge-artboard.spec.ts`  | One artboard 24,000 px tall with 20,001 layers: selection shows within 200 ms and pan answers within 100 ms (p95)                                                               |
| `token-change.spec.ts`   | An agent changes the starter primary, used by 2,700 Button instances and 5,200 layers: database writes, subscription traffic, repaint time, and that only mounted layers change |
| `memory.spec.ts`         | Heap and DOM left behind after five rounds of page navigation                                                                                                                   |

60 fps means a median frame time of at most 16.7 ms while a wheel event moves
the camera every frame. A missed scene fails its spec and is reported as
missed in the summary.

## Running

From the repository root, after **S** and **RUN** (docs/plan.md):

```sh
bun perf/browser/seed.ts                  # adds the 100,000-node dataset through the RUN server
bunx playwright test -c perf/browser --headed
cat perf-results/*-browser-*/summary.md
```

`-c perf/browser` is needed because the root Playwright config runs `e2e`.
Each spec starts its own release server on a copy of `DELIGHT_DIR`. If the
seed step was skipped, global setup seeds a copy itself (and keeps it in the
system's temp folder for the next run of the same build).

Results go to `perf-results/<date>-browser-<time>/`: one JSON file per spec,
`summary.md` (hardware, dataset, configuration, git SHA, every measure) and
gzipped Chrome traces under `traces/`, which open in Chrome's Performance
panel. Set `PERF_RESULTS_DIR` to choose the folder and `PLAYWRIGHT_CHANNEL=chrome`
to use the installed Chrome.

Run headed on the Mac Mini's display so frame times are the display's own.
