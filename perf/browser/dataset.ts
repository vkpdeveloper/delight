// The browser-scale dataset, added to the seeded Atom project through MCP
// the way an agent would build it:
//
// - "Scale 100k": 100,000 nodes on one page. 180 desktop screens of 500
//   nodes each, 1440 x 2400 (a header and 15 cards of 33 layers in a
//   wrapping flex row)
//   and one dense artboard of 10,000 nodes (4,999 absolutely placed cells
//   with a label each) packed into 1440 x 1900.
// - "Huge artboard": one artboard 24,000 px tall holding 20,001 nodes
//   (400 wrapping rows of 49 labelled cells).
// - One color token, the starter library's primary: every card ends in a
//   linked Button instance whose default variant uses it (2,700
//   instances), and every card badge and every other dense cell fills
//   with it directly (5,200 layers), so its change shows on the canvas.
//
// IDs are fixed so specs can name what they need, and every node ID fits
// the protocol's 8 to 64 letters or digits after the prefix.

export type Json = Record<string, unknown>;

/** Bump when the shape changes, so a cached seed is not reused. */
export const DATASET_VERSION = 1;

export const PROJECT = "prj_atom0000001";

export const SCALE_PAGE = "pg_perfscale0001";
export const HUGE_PAGE = "pg_perfhuge00001";

export const SCREENS = 180;
export const SCREEN_NODES = 500;
export const CARDS_PER_SCREEN = 15;
/** Text lines per card; each card also has a badge, a heading and a Button. */
export const LINES_PER_CARD = 29;
export const DENSE_CELLS = 4_999;
export const DENSE_NODES = 1 + DENSE_CELLS * 2 + 1;
export const HUGE_ROWS = 400;
export const HUGE_CELLS_PER_ROW = 49;
export const HUGE_NODES = 1 + HUGE_ROWS * (1 + HUGE_CELLS_PER_ROW);
export const SCALE_PAGE_NODES = SCREENS * SCREEN_NODES + DENSE_NODES;

export const SCREEN_WIDTH = 1440;
export const SCREEN_HEIGHT = 2400;
export const GRID_COLUMNS = 15;
export const GRID_GAP = 400;
export const DENSE_WIDTH = 1440;
export const DENSE_HEIGHT = 1900;
export const HUGE_WIDTH = 1440;
export const HUGE_HEIGHT = 24_000;

export const DENSE_ARTBOARD = "ab_pfdense0001";
export const HUGE_ARTBOARD = "ab_pfhuge00001";

/** The starter's Color collection and its two modes. */
export const COLOR_COLLECTION = "col_starterColor";
export const LIGHT = "mode_starterColorLight";
export const DARK = "mode_starterColorDark";

/** The starter primary token, used by the starter Button's default variant. */
export const ACCENT = "var_starterPrimary";
/** What the token change sets it to, in both modes. */
export const ACCENT_AFTER = "#dc2626";
export const BUTTON_COMPONENT = "cmp_starterButton";
/** Button instances on the scale page: one per card. */
export const INSTANCES = SCREENS * CARDS_PER_SCREEN;

/** Nodes per write while seeding: well under the 4 MiB request limit. */
export const BATCH_NODES = 1_000;

const pad = (n: number, width: number) => String(n).padStart(width, "0");

export function screenArtboard(index: number): string {
  return `ab_pfscreen${pad(index, 3)}`;
}

/** Where screen `index` sits on the page; the dense artboard follows. */
export function screenPosition(index: number): { x: number; y: number } {
  return {
    x: (index % GRID_COLUMNS) * (SCREEN_WIDTH + GRID_GAP),
    y: Math.floor(index / GRID_COLUMNS) * (SCREEN_HEIGHT + GRID_GAP),
  };
}

export const DENSE_POSITION = {
  x: GRID_COLUMNS * (SCREEN_WIDTH + GRID_GAP),
  y: 0,
};

export function badgeId(screen: number, card: number): string {
  return `n_s${pad(screen, 3)}c${pad(card, 2)}badg`;
}

export function buttonId(screen: number, card: number): string {
  return `n_s${pad(screen, 3)}c${pad(card, 2)}btn0`;
}

export function denseCellId(cell: number): string {
  return `n_dc${pad(cell, 4)}box`;
}

export function hugeCellId(row: number, cell: number): string {
  return `n_h${pad(row, 3)}cell${pad(cell, 2)}`;
}

export function hugeCellName(row: number, cell: number): string {
  return `Cell ${row}-${cell}`;
}

/** Dense cells that use the accent token: every other one. */
export function denseUsesAccent(cell: number): boolean {
  return cell % 2 === 0;
}

/** Every layer that uses the accent token. */
export function accentNodeIds(): string[] {
  const ids: string[] = [];
  for (let screen = 0; screen < SCREENS; screen += 1) {
    for (let card = 0; card < CARDS_PER_SCREEN; card += 1) {
      ids.push(badgeId(screen, card));
    }
  }
  for (let cell = 0; cell < DENSE_CELLS; cell += 1) {
    if (denseUsesAccent(cell)) ids.push(denseCellId(cell));
  }
  return ids;
}

// ---- values

export function px(value: number): Json {
  return { kind: "number", value, unit: "px" };
}

export function str(value: string): Json {
  return { kind: "string", value };
}

export function color(value: string): Json {
  return { kind: "color", value };
}

export function bool(value: boolean): Json {
  return { kind: "bool", value };
}

export function token(variableId: string): Json {
  return { kind: "token", variableId };
}

function frame(id: string, name: string, props: Json, parentId?: string): Json {
  return parentId === undefined
    ? { id, kind: "frame", name, props }
    : { id, parentId, kind: "frame", name, props };
}

function text(
  id: string,
  name: string,
  content: string,
  props: Json,
  parentId?: string,
): Json {
  const all = { content: str(content), ...props };
  return parentId === undefined
    ? { id, kind: "text", name, props: all }
    : { id, parentId, kind: "text", name, props: all };
}

const WORDS = [
  "Invoices",
  "Payments",
  "Members",
  "Reports",
  "Orders",
  "Messages",
  "Projects",
  "Insights",
  "Settings",
  "Activity",
];

// ---- one insertNodes op per subtree list

export interface InsertOp {
  artboardId: string;
  /** An existing node to insert under, or the artboard itself. */
  parentNodeId?: string;
  nodes: Json[];
}

export function insertOp(op: InsertOp): Json {
  return {
    op: "insertNodes",
    parent:
      op.parentNodeId === undefined
        ? { artboardId: op.artboardId }
        : { artboardId: op.artboardId, nodeId: op.parentNodeId },
    position: { kind: "end" },
    nodes: op.nodes,
  };
}

/** One screen's 500 nodes, parents first, as one op. */
export function screenInsert(screen: number): InsertOp {
  const s = `s${pad(screen, 3)}`;
  const root = `n_${s}root0`;
  const head = `n_${s}head0`;
  const grid = `n_${s}grid0`;
  const word = WORDS[screen % WORDS.length] ?? "Screen";
  const nodes: Json[] = [
    frame(root, "Screen", {
      width: px(SCREEN_WIDTH),
      height: px(SCREEN_HEIGHT),
      layout: str("flex"),
      direction: str("column"),
      gap: px(24),
      paddingTop: px(32),
      paddingRight: px(32),
      paddingBottom: px(32),
      paddingLeft: px(32),
      fill: color("#ffffff"),
    }),
    frame(
      head,
      "Header",
      { layout: str("flex"), direction: str("column"), gap: px(4) },
      root,
    ),
    text(
      `n_${s}titl0`,
      "Title",
      `${word} ${screen}`,
      { fontSize: px(28), color: color("#0f172a") },
      head,
    ),
    text(
      `n_${s}subt0`,
      "Subtitle",
      `Everything about ${word.toLowerCase()} in one place.`,
      { fontSize: px(14), color: color("#475569") },
      head,
    ),
    frame(
      grid,
      "Cards",
      {
        layout: str("flex"),
        direction: str("row"),
        wrap: bool(true),
        gap: px(16),
      },
      root,
    ),
  ];
  for (let card = 0; card < CARDS_PER_SCREEN; card += 1) {
    const c = `${s}c${pad(card, 2)}`;
    const cardId = `n_${c}card`;
    nodes.push(
      frame(
        cardId,
        `Card ${card}`,
        {
          width: px(256),
          layout: str("flex"),
          direction: str("column"),
          gap: px(4),
          paddingTop: px(16),
          paddingRight: px(16),
          paddingBottom: px(16),
          paddingLeft: px(16),
          fill: color("#f8fafc"),
          radius: px(8),
        },
        grid,
      ),
      frame(
        badgeId(screen, card),
        "Badge",
        {
          width: px(48),
          height: px(8),
          radius: px(4),
          fill: token(ACCENT),
        },
        cardId,
      ),
      text(
        `n_${c}head`,
        "Heading",
        `${word} card ${card}`,
        { fontSize: px(16), color: color("#0f172a") },
        cardId,
      ),
    );
    for (let line = 0; line < LINES_PER_CARD; line += 1) {
      nodes.push(
        text(
          `n_${c}l${pad(line, 2)}`,
          `Line ${line}`,
          `${word} ${screen}.${card}.${line}`,
          { fontSize: px(12), color: color("#334155") },
          cardId,
        ),
      );
    }
    nodes.push({
      id: buttonId(screen, card),
      parentId: cardId,
      kind: "instance",
      name: "Open",
      props: {},
      instance: {
        componentId: BUTTON_COMPONENT,
        variants: { variant: "default", size: "default" },
        props: { label: "Open" },
      },
    });
  }
  if (nodes.length !== SCREEN_NODES) {
    throw new Error(`A screen has ${nodes.length} nodes, not ${SCREEN_NODES}.`);
  }
  return { artboardId: screenArtboard(screen), nodes };
}

const DENSE_ROOT = "n_dense0root";
const DENSE_COLUMNS = 55;

/** The dense artboard's ops: its root, then cells in batches. */
export function denseInserts(): InsertOp[] {
  const ops: InsertOp[] = [
    {
      artboardId: DENSE_ARTBOARD,
      nodes: [
        frame(DENSE_ROOT, "Dense grid", {
          width: px(DENSE_WIDTH),
          height: px(DENSE_HEIGHT),
          fill: color("#ffffff"),
        }),
      ],
    },
  ];
  let batch: Json[] = [];
  const flush = () => {
    if (batch.length === 0) return;
    ops.push({
      artboardId: DENSE_ARTBOARD,
      parentNodeId: DENSE_ROOT,
      nodes: batch,
    });
    batch = [];
  };
  for (let cell = 0; cell < DENSE_CELLS; cell += 1) {
    const box = denseCellId(cell);
    batch.push(
      frame(box, `Cell ${cell}`, {
        position: str("absolute"),
        x: px(8 + (cell % DENSE_COLUMNS) * 26),
        y: px(8 + Math.floor(cell / DENSE_COLUMNS) * 20),
        width: px(24),
        height: px(18),
        radius: px(2),
        fill: denseUsesAccent(cell) ? token(ACCENT) : color("#e2e8f0"),
      }),
      text(`n_dc${pad(cell, 4)}txt`, "Label", String(cell), {
        fontSize: px(9),
        color: color("#0f172a"),
      }),
    );
    // The label nests in its cell: give it the cell as parent.
    const label = batch.at(-1);
    if (label) label.parentId = box;
    if (batch.length >= BATCH_NODES) flush();
  }
  batch.push(
    text("n_dense0note", "Note", `${DENSE_CELLS} cells`, {
      position: str("absolute"),
      x: px(8),
      y: px(DENSE_HEIGHT - 32),
      fontSize: px(12),
      color: color("#475569"),
    }),
  );
  flush();
  return ops;
}

const HUGE_ROOT = "n_huge0root";

/** The huge artboard's ops: its root, then rows in batches. */
export function hugeInserts(): InsertOp[] {
  const ops: InsertOp[] = [
    {
      artboardId: HUGE_ARTBOARD,
      nodes: [
        frame(HUGE_ROOT, "Huge list", {
          width: px(HUGE_WIDTH),
          layout: str("flex"),
          direction: str("column"),
          gap: px(4),
          paddingTop: px(16),
          paddingRight: px(16),
          paddingBottom: px(16),
          paddingLeft: px(16),
          fill: color("#ffffff"),
        }),
      ],
    },
  ];
  let batch: Json[] = [];
  for (let row = 0; row < HUGE_ROWS; row += 1) {
    const rowId = `n_h${pad(row, 3)}row0`;
    batch.push(
      frame(rowId, `Row ${row}`, {
        layout: str("flex"),
        direction: str("row"),
        wrap: bool(true),
        gap: px(4),
        paddingTop: px(4),
        paddingBottom: px(4),
        fill: color(row % 2 === 0 ? "#f8fafc" : "#ffffff"),
      }),
    );
    for (let cell = 0; cell < HUGE_CELLS_PER_ROW; cell += 1) {
      batch.push(
        text(
          hugeCellId(row, cell),
          hugeCellName(row, cell),
          hugeCellName(row, cell),
          { fontSize: px(11), color: color("#334155") },
          rowId,
        ),
      );
    }
    if (batch.length >= BATCH_NODES) {
      ops.push({
        artboardId: HUGE_ARTBOARD,
        parentNodeId: HUGE_ROOT,
        nodes: batch,
      });
      batch = [];
    }
  }
  if (batch.length > 0) {
    ops.push({
      artboardId: HUGE_ARTBOARD,
      parentNodeId: HUGE_ROOT,
      nodes: batch,
    });
  }
  return ops;
}

/** Pages and artboards, as structural ops. */
export function structureOps(): Json[] {
  const ops: Json[] = [
    {
      op: "createPage",
      id: SCALE_PAGE,
      name: "Scale 100k",
      position: { kind: "end" },
    },
    {
      op: "createPage",
      id: HUGE_PAGE,
      name: "Huge artboard",
      position: { kind: "end" },
    },
  ];
  for (let screen = 0; screen < SCREENS; screen += 1) {
    const at = screenPosition(screen);
    ops.push({
      op: "createArtboard",
      id: screenArtboard(screen),
      pageId: SCALE_PAGE,
      name: `Screen ${screen}`,
      x: at.x,
      y: at.y,
      width: SCREEN_WIDTH,
      height: SCREEN_HEIGHT,
    });
  }
  ops.push(
    {
      op: "createArtboard",
      id: DENSE_ARTBOARD,
      pageId: SCALE_PAGE,
      name: "Dense grid",
      x: DENSE_POSITION.x,
      y: DENSE_POSITION.y,
      width: DENSE_WIDTH,
      height: DENSE_HEIGHT,
    },
    {
      op: "createArtboard",
      id: HUGE_ARTBOARD,
      pageId: HUGE_PAGE,
      name: "Huge list",
      x: 0,
      y: 0,
      width: HUGE_WIDTH,
      height: HUGE_HEIGHT,
    },
  );
  return ops;
}

export function accentChangeOp(value: string): Json {
  return {
    op: "updateVariable",
    variableId: ACCENT,
    values: { [LIGHT]: color(value), [DARK]: color(value) },
  };
}

/** What the dataset holds, for the summary. */
export function describeDataset(): Json {
  return {
    version: DATASET_VERSION,
    project: PROJECT,
    scalePage: {
      id: SCALE_PAGE,
      nodes: SCALE_PAGE_NODES,
      artboards: SCREENS + 1,
      screens: { count: SCREENS, nodesEach: SCREEN_NODES },
      dense: {
        id: DENSE_ARTBOARD,
        nodes: DENSE_NODES,
        size: `${DENSE_WIDTH} x ${DENSE_HEIGHT}`,
      },
    },
    hugePage: {
      id: HUGE_PAGE,
      artboard: HUGE_ARTBOARD,
      nodes: HUGE_NODES,
      size: `${HUGE_WIDTH} x ${HUGE_HEIGHT}`,
    },
    token: {
      id: ACCENT,
      layersFilledWithIt: accentNodeIds().length,
      buttonInstances: INSTANCES,
      instancesExpanded:
        "Button instances are linked; the editor draws each as one box",
    },
    totalNodes: SCALE_PAGE_NODES + HUGE_NODES,
  };
}
