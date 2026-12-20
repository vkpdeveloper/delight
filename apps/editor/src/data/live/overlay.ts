// Writes the runtime hasn't accepted yet, drawn over the committed state.
// Without this, a change the person just made would snap back whenever
// anything else redraws, and typed input would vanish while the runtime is
// away. Only the changes the editor itself makes are drawn ahead: property
// patches, deletes, artboard moves and resizes, and new nodes with ids.

import type { Artboard, ArtboardId, Node, NodeId, Op } from "@delight/protocol";

export interface OverlayView {
  artboards: ReadonlyMap<ArtboardId, Artboard>;
  nodes: ReadonlyMap<ArtboardId, ReadonlyMap<NodeId, Node>>;
}

/** Which artboards a list of ops touches, given where nodes live now. */
export function opsArtboards(
  ops: readonly Op[],
  view: OverlayView,
): Set<ArtboardId> {
  const touched = new Set<ArtboardId>();
  const artboardOf = (nodeId: NodeId) => {
    for (const [artboardId, nodes] of view.nodes) {
      if (nodes.has(nodeId)) return artboardId;
    }
    return undefined;
  };
  for (const op of ops) {
    switch (op.op) {
      case "patchNode": {
        const id = artboardOf(op.nodeId);
        if (id) touched.add(id);
        break;
      }
      case "deleteNodes":
        for (const nodeId of op.nodeIds) {
          const id = artboardOf(nodeId);
          if (id) touched.add(id);
        }
        break;
      case "moveNodes":
        touched.add(op.parent.artboardId);
        for (const nodeId of op.nodeIds) {
          const id = artboardOf(nodeId);
          if (id) touched.add(id);
        }
        break;
      case "insertNodes":
        touched.add(op.parent.artboardId);
        break;
      case "updateArtboard":
      case "deleteArtboard":
        touched.add(op.artboardId);
        break;
      default:
        break;
    }
  }
  return touched;
}

/** One artboard with pending ops applied. Returns the inputs when nothing changed. */
export function overlayArtboard(
  artboard: Artboard | undefined,
  nodes: ReadonlyMap<NodeId, Node> | undefined,
  ops: readonly Op[],
): {
  artboard: Artboard | undefined;
  nodes: ReadonlyMap<NodeId, Node> | undefined;
} {
  if (ops.length === 0 || !artboard) return { artboard, nodes };
  let nextArtboard: Artboard | undefined = artboard;
  let next: Map<NodeId, Node> | undefined;
  const editable = () => {
    if (!next) next = new Map(nodes ?? []);
    return next;
  };
  const current = () => next ?? nodes ?? new Map<NodeId, Node>();

  for (const op of ops) {
    switch (op.op) {
      case "patchNode": {
        const node = current().get(op.nodeId);
        if (!node) break;
        const props = { ...node.props, ...op.set };
        for (const key of op.unset) delete props[key];
        const patched: Node = {
          ...node,
          name: op.name ?? node.name,
          visible: op.visible ?? node.visible,
          locked: op.locked ?? node.locked,
          props,
        };
        // A new list replaces the old one; an empty list removes them all.
        if (op.interactions !== undefined) {
          if (op.interactions.length > 0) {
            patched.interactions = op.interactions;
          } else {
            delete patched.interactions;
          }
        }
        editable().set(node.id, patched);
        break;
      }
      case "deleteNodes": {
        const map = current();
        const doomed = new Set<NodeId>();
        for (const id of op.nodeIds) if (map.has(id)) doomed.add(id);
        if (doomed.size === 0) break;
        let grew = true;
        while (grew) {
          grew = false;
          for (const node of map.values()) {
            if (
              node.parentId !== undefined &&
              doomed.has(node.parentId) &&
              !doomed.has(node.id)
            ) {
              doomed.add(node.id);
              grew = true;
            }
          }
        }
        const target = editable();
        for (const id of doomed) target.delete(id);
        break;
      }
      case "insertNodes": {
        if (op.parent.artboardId !== artboard.id) break;
        let order = 0;
        for (const input of op.nodes) {
          if (!input.id) continue;
          order += 1;
          editable().set(input.id, {
            id: input.id,
            artboardId: artboard.id,
            parentId: input.parentId ?? op.parent.nodeId,
            order: `~pending${String(order).padStart(4, "0")}`,
            kind: input.kind,
            name: input.name,
            visible: true,
            locked: false,
            props: input.props ?? {},
            instance: input.instance,
            slot: input.slot,
            interactions:
              input.interactions && input.interactions.length > 0
                ? input.interactions
                : undefined,
            lastEditedRevision: 0,
          });
        }
        break;
      }
      case "moveNodes": {
        if (op.parent.artboardId !== artboard.id) break;
        for (const id of op.nodeIds) {
          const node = current().get(id);
          if (!node) continue;
          editable().set(id, { ...node, parentId: op.parent.nodeId });
        }
        break;
      }
      case "updateArtboard": {
        if (op.artboardId !== artboard.id || !nextArtboard) break;
        nextArtboard = {
          ...nextArtboard,
          name: op.name ?? nextArtboard.name,
          x: op.x ?? nextArtboard.x,
          y: op.y ?? nextArtboard.y,
          width: op.width ?? nextArtboard.width,
          height: op.height ?? nextArtboard.height,
          locked: op.locked ?? nextArtboard.locked,
          modes: op.modes ?? nextArtboard.modes,
        };
        if (op.removeFlow) {
          const { flow: _removed, ...rest } = nextArtboard;
          nextArtboard = rest;
        } else if (op.flow) {
          nextArtboard = { ...nextArtboard, flow: op.flow };
        }
        break;
      }
      case "deleteArtboard":
        if (op.artboardId === artboard.id) nextArtboard = undefined;
        break;
      default:
        break;
    }
  }
  return { artboard: nextArtboard, nodes: next ?? nodes };
}
