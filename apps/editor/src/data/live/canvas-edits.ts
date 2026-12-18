// Turns what the person did on the canvas into protocol writes. The canvas
// reports its own ops (an artboard's new frame, a layer's new offset, a
// delete, a copy); each becomes the op the runtime understands.

import type {
  CanvasCommit,
  CanvasNode,
  CanvasStore,
  NodeId,
} from "@delight/canvas";
import type {
  Artboard,
  ArtboardId,
  Node,
  Op,
  PropValue,
} from "@delight/protocol";

export interface CanvasEditContext {
  store: CanvasStore;
  pageId: string;
  artboard: (id: ArtboardId) => Artboard | undefined;
  node: (id: NodeId) => Node | undefined;
}

export interface CanvasWrite {
  ops: Op[];
  label: string;
  /** Layers the canvas made that keep their place until the write settles. */
  provisional: NodeId[];
}

function px(value: unknown): number | undefined {
  if (typeof value === "number")
    return Number.isFinite(value) ? value : undefined;
  if (typeof value !== "string") return undefined;
  const match = /^\s*(-?\d+(?:\.\d+)?)(px)?\s*$/.exec(value);
  return match?.[1] ? Number.parseFloat(match[1]) : undefined;
}

function sameNumber(value: PropValue | undefined, next: number): boolean {
  return (
    value?.kind === "number" && value.unit === "px" && value.value === next
  );
}

function pxValue(value: number): PropValue {
  return { kind: "number", value: Math.round(value), unit: "px" };
}

/** The layer a copy was made from: the sibling just before it. */
function copySource(store: CanvasStore, copy: CanvasNode): NodeId | undefined {
  if (copy.parentId === null) {
    const frame = copy.frame;
    if (!frame) return undefined;
    for (const id of store.getArtboardIds()) {
      if (id === copy.id) continue;
      const other = store.getNode(id);
      if (
        other?.frame &&
        other.name === copy.name &&
        other.frame.y === frame.y &&
        Math.abs(other.frame.x + other.frame.width + 80 - frame.x) < 1
      ) {
        return id;
      }
    }
    return undefined;
  }
  const siblings = store.getNode(copy.parentId)?.children ?? [];
  const index = siblings.indexOf(copy.id);
  return index > 0 ? siblings[index - 1] : undefined;
}

export function canvasCommitToWrite(
  commit: CanvasCommit,
  ctx: CanvasEditContext,
): CanvasWrite {
  const ops: Op[] = [];
  const provisional: NodeId[] = [];
  const deletes: NodeId[] = [];
  const inserted = new Set<NodeId>();

  for (const op of commit.ops) {
    switch (op.op) {
      case "update": {
        const artboard = ctx.artboard(op.id);
        if (artboard) {
          const change: Extract<Op, { op: "updateArtboard" }> = {
            op: "updateArtboard",
            artboardId: artboard.id,
          };
          let changed = false;
          const frame = op.patch.frame;
          if (frame) {
            for (const key of ["x", "y", "width", "height"] as const) {
              const value = Math.round(frame[key]);
              if (value !== artboard[key]) {
                change[key] = value;
                changed = true;
              }
            }
          }
          if (op.patch.name !== undefined && op.patch.name !== artboard.name) {
            change.name = op.patch.name;
            changed = true;
          }
          if (
            op.patch.locked !== undefined &&
            op.patch.locked !== artboard.locked
          ) {
            change.locked = op.patch.locked;
            changed = true;
          }
          if (changed) ops.push(change);
          break;
        }
        const node = ctx.node(op.id);
        if (!node) break;
        const set: Record<string, PropValue> = {};
        const patch: Extract<Op, { op: "patchNode" }> = {
          op: "patchNode",
          nodeId: node.id,
          set,
          unset: [],
        };
        let changed = false;
        const style = op.patch.style;
        if (style) {
          const absolute =
            node.props.position?.kind === "string" &&
            node.props.position.value === "absolute";
          const pairs = [
            ["left", "x"],
            ["top", "y"],
            ["width", "width"],
            ["height", "height"],
          ] as const;
          for (const [cssKey, propKey] of pairs) {
            if ((propKey === "x" || propKey === "y") && !absolute) continue;
            const value = px(style[cssKey]);
            if (value === undefined) continue;
            if (sameNumber(node.props[propKey], Math.round(value))) continue;
            set[propKey] = pxValue(value);
            changed = true;
            const modeKey =
              propKey === "width"
                ? "widthMode"
                : propKey === "height"
                  ? "heightMode"
                  : undefined;
            const mode = modeKey ? node.props[modeKey] : undefined;
            if (modeKey && mode?.kind === "string" && mode.value !== "fixed") {
              set[modeKey] = { kind: "string", value: "fixed" };
            }
          }
        }
        if (op.patch.name !== undefined && op.patch.name !== node.name) {
          patch.name = op.patch.name;
          changed = true;
        }
        if (op.patch.hidden !== undefined && op.patch.hidden === node.visible) {
          patch.visible = !op.patch.hidden;
          changed = true;
        }
        if (op.patch.locked !== undefined && op.patch.locked !== node.locked) {
          patch.locked = op.patch.locked;
          changed = true;
        }
        if (op.patch.text !== undefined && node.kind === "text") {
          const current =
            node.props.content?.kind === "string"
              ? node.props.content.value
              : "";
          if (current !== op.patch.text) {
            set.content = { kind: "string", value: op.patch.text };
            changed = true;
          }
        }
        if (changed) ops.push(patch);
        break;
      }
      case "delete": {
        if (inserted.has(op.id)) break;
        const artboard = ctx.artboard(op.id);
        if (artboard)
          ops.push({ op: "deleteArtboard", artboardId: artboard.id });
        else if (ctx.node(op.id)) deletes.push(op.id);
        break;
      }
      case "insert": {
        const copy = op.node;
        inserted.add(copy.id);
        // Children of a copied layer come with their parent's copy.
        if (copy.parentId !== null && inserted.has(copy.parentId)) {
          provisional.push(copy.id);
          break;
        }
        const full = ctx.store.getNode(copy.id);
        const source = full ? copySource(ctx.store, full) : undefined;
        if (!source) break;
        if (copy.parentId === null && copy.frame) {
          ops.push({
            op: "duplicateArtboard",
            artboardId: source,
            id: copy.id,
            pageId: ctx.pageId,
            x: Math.round(copy.frame.x),
            y: Math.round(copy.frame.y),
          });
          provisional.push(copy.id);
        } else if (ctx.node(source)) {
          ops.push({ op: "duplicateNodes", nodeIds: [source] });
          provisional.push(copy.id);
        }
        break;
      }
      case "move":
        break;
    }
  }
  if (deletes.length > 0) ops.push({ op: "deleteNodes", nodeIds: deletes });
  return { ops, label: commit.label, provisional };
}
