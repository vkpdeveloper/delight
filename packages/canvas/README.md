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
- **Instances**: pass `renderInstance(node)` to draw linked components.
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
| Next or previous sibling                | Tab, Shift+Tab                                                                |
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
- **Paint at frame boundaries.** Store writes apply at once but listeners hear
  about them once per frame, so a burst of patches costs one paint.

## Commands

Run these on the Mac Mini, from the repository root:

```sh
bun install
bunx turbo run lint typecheck test build --filter=@delight/canvas
bun run --cwd packages/canvas bench            # 100,000-node benchmark in headless Chrome
bun run --cwd packages/canvas bench -- --headed  # same, in a visible window (real GPU)
bun run --cwd packages/canvas bench:dev        # dev server on http://localhost:5199
```

The benchmark builds the page, opens it in Chrome and runs pan and zoom at
overview, detail zoom, pinch, the dense and the long artboard, and two agents
building at once. It prints frame time p50, p95 and p99, the share of slow
frames, the most mounted artboards and DOM nodes per phase, and JS heap and
DOM size before and after a tour, then writes the report to
`packages/canvas/bench-results/latest.json`. Flags: `--nodes 100000`,
`--strict` (exit 1 when a phase misses 60 fps or offscreen DOM isn't
released), `--timeout ms`, `--no-build`. Set `CHROME_PATH` if Chrome isn't in
`/Applications`.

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
