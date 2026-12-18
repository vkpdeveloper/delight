# @delight/canvas

The Delight canvas: an infinite page where every artboard is real HTML and
CSS, with selection, snapping and editing gestures, agents you can watch at
work, and the virtualization that keeps a 100,000-node page at 60 fps.

The editor shell mounts `<DelightCanvas>` in its canvas slot. The canvas owns
pan, zoom, selection and gestures. It does not own the document: it renders
from a `CanvasStore` and reports every edit back with the ops that undo it.

## Using it

```tsx
import { createCanvasStore, DelightCanvas } from "@delight/canvas";

const store = createCanvasStore(snapshot); // { pageId, name, artboards, nodes }

<DelightCanvas
  store={store}
  mode="edit" // or "preview"
  insets={{ top: 48, left: 280, right: 320 }} // floating panels over the canvas
  onCommit={({ ops, inverse, label, gestureId }) => save(ops, inverse, label)}
  onIntent={(intent) => handle(intent)} // text editing, context menu, flow nudges
  onSelectionChange={(ids) => setInspectorSelection(ids)}
  agents={presence} // AgentPresence[]
/>;
```

- **Changes from elsewhere** (sync, agents): `store.apply(ops, { kind: "remote", agentId })`.
  Remote changes animate in: new layers fade in, moved layers glide, deleted
  ones fade out, and artboards slide. Local edits apply instantly.
- **The person's edits**: the canvas applies them to the store and calls
  `onCommit` with `inverse` ops worked out before they applied. Edits that
  share a `gestureId` (a drag, a run of arrow-key nudges) are one undo step.
- **Things the canvas can't do itself** arrive as `onIntent`: `edit-text`
  (double click on text), `context-menu`, `nudge-flow` (arrow keys on a layer in
  flex, grid or flow layout), and `agent` (a click on an agent's cursor or tag).
- **Host UI over the canvas**: pass children. They render in screen space,
  and pointer and key events inside them never reach the canvas.
- **Instances**: pass `renderInstance(node)` to draw linked components. The
  drawing goes into the instance element's own open shadow root (read it with
  `useInstanceRoot()` to add stylesheets), and the instance's children stay
  canvas layers, slotted in by each child's `slot`. Call
  `engine.refreshDrawing([id])` when an instance draws differently though
  its record didn't change, or `engine.refreshDrawing()` when the drawings'
  styles change, so the canvas measures again and retakes its pictures.
- **The engine**: `onReady(engine)` or `useCanvasEngine()` inside children
  gives `fitPage`, `fitSelection`, `actualSize`, `zoomIn`, `zoomOut`,
  `scrollIntoView`, `alignSelection`, `distributeSelection`,
  `duplicateSelection`, `followAgent` and stats. Hooks such as
  `useCanvasZoomPercent(engine)` and `useCanvasSelection(engine)` feed the
  top bar and inspector.

Artboard content is sanitized before it becomes DOM: allow-listed tags and
attributes, no event handlers, no script URLs, no `expression()` styles. In
Edit mode artboard content is inert; in Preview it takes the pointer, but
links don't navigate and forms don't submit.

## Mouse and keyboard

| Action                                  | Input                                                                         |
| --------------------------------------- | ----------------------------------------------------------------------------- |
| Pan                                     | Space-drag, middle-drag, two-finger scroll                                    |
| Zoom at pointer                         | Cmd/Ctrl + wheel, pinch, `+`, `-`                                             |
| Fit page, fit selection, actual size    | Shift+1, Shift+2, Shift+0 or Cmd/Ctrl+0                                       |
| Select, deep select, add or remove      | Click, Cmd/Ctrl+click, Shift+click                                            |
| Marquee                                 | Drag on empty canvas, or on an artboard's empty area to pick layers inside it |
| Into children, back to parent           | Enter or double click, Shift+Enter or Escape                                  |
| Next or previous sibling                | Tab, Shift+Tab; past the last or first, focus leaves the canvas               |
| Select all at this level                | Cmd/Ctrl+A                                                                    |
| Nudge                                   | Arrows, Shift+arrows for 10 px                                                |
| Align left, right, top, bottom, centers | Alt+A, Alt+D, Alt+W, Alt+S, Alt+H, Alt+V                                      |
| Distribute horizontally, vertically     | Alt+Shift+H, Alt+Shift+V                                                      |
| Duplicate, delete                       | Cmd/Ctrl+D, Delete                                                            |
| Move                                    | Drag a layer or an artboard's name; Shift keeps to one axis                   |
| Resize                                  | Drag a handle; Shift keeps proportions, Alt resizes from the center           |

Dragging snaps to nearby edges and centers and shows guides; hold Cmd/Ctrl
while dragging to turn snapping off.

## Agents on the canvas

Each `AgentPresence` gets a cursor in its own color with a label that names
its client first, then its two-word name, for example **Codex | Teal Heron**
or **Claude | Amber Finch**, so two agents in one file are easy to tell
apart. The cursor glides to the layer the agent is touching (`nodeId`), or to
`cursor` when the agent has a real pointer. The artboard it works on shows a
tag such as "Teal Heron · Writing" with breathing dots, and its title gives
client, model and reasoning. Two agents never share a color while there are
six or fewer. Clicking a cursor or tag sends an `agent` intent; the host can
call `engine.followAgent(id)` to keep that agent's work in view, and any pan,
zoom or selection stops following.

Everything moves with transforms and opacity only. With reduced motion
(the system setting, or `motion="reduced"`), changes appear at once, cursors
jump, and the dots hold still.

Changes from other people and agents animate: a new layer fades in while it
grows from 96% to full size, a moved one glides from where it was, and a
removed one fades out. A batch that adds several layers brings them in one
after another, 24 ms apart, so it reads as steps instead of a flicker.

A host that draws its own agent cursors (the editor does) can let a cursor
reach a new layer before the layer appears: `engine.holdArrivals(actorId,
maxMs)` keeps the layers that actor's next changes add laid out but hidden,
so `engine.measure` can already find them, until the function it returns is
called or `maxMs` passes. `engine.isDrawn(id)` says whether a layer is drawn.

`engine.subscribeUserNavigation(listener)` hears every pan, zoom and
selection the person makes, by pointer, wheel, keyboard or the zoom and fit
commands, and never the moves the canvas or the host makes; hosts end
"follow agent" on it.

`runFakeAgents({ store, onPresence })` is a stand-in driver until live sync
lands: two demo agents build an artboard each, hand a card from one to the
other, reorder, and nudge.

## How it stays fast

- **Level of detail per artboard.** Near the viewport: real DOM. Further out or
  below 20% zoom: a cached picture drawn on a `<canvas>`. Tiny on screen: a
  plain rectangle. Selected artboards come first. Offscreen DOM and its
  decoded images are released; a hidden tab releases everything.
- **Budgets.** At most 24,000 mounted nodes and 32 mounted artboards, and only
  one new artboard per frame while the camera moves, so panning never stalls
  on mounting.
- **Progressive mounting.** A large artboard mounts breadth-first a slice per
  frame, outer boxes before their contents, with a slice size that follows
  measured frame times. One huge artboard can't block the canvas.
- **No React on pan and zoom.** The camera is one CSS transform on the world;
  outlines, labels and handles are drawn on a canvas above it.
- **Sharp after zoom, a few artboards at a time.** Each artboard is its own
  layer, scaled as a picture while the zoom moves. Once it settles, the
  engine has the browser redraw the layers at the new scale, the biggest on
  screen first and about half a screen per frame, so no frame redraws the
  whole page. When every mounted artboard has been redrawn at the current
  zoom, the canvas root carries `data-sharp-zoom` with that zoom; tests wait
  for it before checking that text is sharp.
- **Paint at frame boundaries.** Store writes apply at once but listeners hear
  about them once per frame, so a burst of patches costs one paint.

## Commands

Run these on the Mac Mini, from the repository root:

```sh
bun install
bunx turbo run lint typecheck test build --filter=@delight/canvas
bun run --cwd packages/canvas bench            # 100,000-node benchmark: vsync, uncapped and capped runs
bun run --cwd packages/canvas bench -- --headed  # same, in a visible window (real GPU)
bun run --cwd packages/canvas bench:dev        # dev server on http://localhost:5199
```

The benchmark builds the page and opens it in Chrome three times. The first run
is paced by the display, as a person sees it, and decides the result: it
reports the refresh interval, the share of 60 Hz frames dropped and the main
thread's own time per frame (from the frame's start until style, layout and
paint are done), and a phase meets 60 fps when at most 2% of frames drop and
the main thread's p95 is within 16.7 ms. The second is a stress run: Chrome
starts with vsync and its frame-rate limit off
(`--disable-gpu-vsync --disable-frame-rate-limit`) and each frame moves the
camera one 60 Hz step, so the time between frames is what a frame costs; a
phase passes when its p95 is within 16.7 ms. Chrome can then ask for
thousands of frames a second, which can fill its drawing queue until the
page waits for it, and no display asks for frames that fast. The third run
tells those stalls apart from real ones: it is the same stress run with the
page's own frames held to at most 300 a second (`--cap`). A main-thread
stall over 100 ms in the uncapped run is only put down to the drawing queue
when it followed hundreds of frames a second and the same phase has no such
stall in the capped run; any other stall, and any stall in the capped run,
fails. Animations the compositor runs by itself (the arrival fades) are not
held to the cap. A phase where Chrome still paced frames is judged like the
first run.

Each run pans the overview, sweeps zoom from the page to 100%, pans across
screens at 50%, pinch-zooms, pans the dense and the long artboard, and runs
two agents building at once. Before measuring, a warm-up visits each kind of
content once, so first-use costs (fonts and GPU shaders in a fresh profile)
land there; the warm-up is printed on its own. Every frame over 25 ms is
listed with its cause: what the engine did in that frame (artboards mounted
or released, nodes revealed, preview capture, artboards redrawn sharp after
a zoom)
and, from the browser's long-frame reports, whether script or style and
layout took the time, or whether the main thread was free and the GPU or
compositor held the frame.

The agents phase also checks the agent cursors: exactly two show, one Codex
and one Claude, each with a two-word name in a label under its arrow, the
label in the cursor's color, and the two colors different. The node count in
the header is taken at load, before the agents add their artboards.

Reports for all runs go to `packages/canvas/bench-results/latest.json`.
Flags: `--mode vsync|uncapped|capped|both|all` (default all; both is vsync
and uncapped), `--cap 300`, `--nodes 100000`, `--strict` (exit 1 when a
phase misses 60 fps, the cursor check fails, offscreen DOM isn't released,
or the main thread stalls for more than 100 ms, unless the capped run shows
an uncapped stall to be the drawing queue), `--timeout ms`, `--no-build`,
`--headed`. Set `CHROME_PATH` if Chrome isn't in `/Applications`.

On the dev server, `?scenario=agents` opens the fake-agent demo,
`?scenario=bench` the benchmark page, and `&auto=1` runs the benchmark there.
`&motion=reduced` and `&theme=dark` try the other settings.

## Known limits

- Inside one mounted artboard every node is DOM; there is no virtualization
  of sections within an artboard yet.
- Layers in flex, grid or normal flow can't be dragged to a new place in the
  flow yet; arrow keys on them send a `nudge-flow` intent for the write engine.
- Previews exist only for artboards that were mounted at least once; others
  draw as a plain white box at distance.
- The page's own utility classes need the host's CSS (Tailwind) to be loaded.
- The canvas uses its own small node and op types until the shared contracts
  land; switching means one adapter, not engine changes.
