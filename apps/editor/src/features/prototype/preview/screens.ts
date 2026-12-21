// The screens a preview steps through with Previous and Next: a flow's
// screens in the order people reach them, or a page's in reading order.

import type { Artboard, ArtboardId, Node } from "@delight/protocol";

export interface ScreenWalk {
  /** Full screens in order. Overlays are left out: they open on a screen. */
  screens: ArtboardId[];
  /** Screens whose layers haven't arrived yet, so the walk may grow. */
  pending: ArtboardId[];
}

/**
 * Every full screen a flow reaches from its first one, breadth first and
 * in layer order, so the list reads like the journey. Links through an
 * overlay count (a dialog's "Continue" leads on); the overlay itself is
 * not a step.
 */
export function flowScreens(
  start: ArtboardId,
  nodesOf: (id: ArtboardId) => readonly Node[] | undefined,
  exists: (id: ArtboardId) => boolean,
): ScreenWalk {
  const screens: ArtboardId[] = [];
  const pending: ArtboardId[] = [];
  const seen = new Set<ArtboardId>([start]);
  const listed = new Set<ArtboardId>();
  const queue: { id: ArtboardId; full: boolean }[] = [
    { id: start, full: true },
  ];
  while (queue.length > 0) {
    const next = queue.shift();
    if (!next) break;
    if (next.full && !listed.has(next.id)) {
      listed.add(next.id);
      screens.push(next.id);
    }
    const nodes = nodesOf(next.id);
    if (!nodes) {
      pending.push(next.id);
      continue;
    }
    for (const node of nodes) {
      for (const interaction of node.interactions ?? []) {
        const action = interaction.action;
        if (
          action.kind !== "navigate" &&
          action.kind !== "openOverlay" &&
          action.kind !== "swapOverlay"
        ) {
          continue;
        }
        const id = action.artboardId;
        if (!exists(id)) continue;
        const full = action.kind === "navigate";
        if (full && !listed.has(id) && seen.has(id)) {
          // Seen first as an overlay, then navigated to: list it now.
          listed.add(id);
          screens.push(id);
        }
        if (seen.has(id)) continue;
        seen.add(id);
        queue.push({ id, full });
      }
    }
  }
  return { screens, pending };
}

/**
 * A page's screens in reading order: rows from the top, and left to right
 * within a row. Artboards whose tops are close sit in one row.
 */
export function pageScreens(
  artboards: Iterable<Artboard>,
  pageId: string,
): ArtboardId[] {
  const onPage = [...artboards]
    .filter((artboard) => artboard.pageId === pageId)
    .sort((a, b) => a.y - b.y || a.x - b.x);
  const rows: Artboard[][] = [];
  for (const artboard of onPage) {
    const row = rows.at(-1);
    const top = row?.[0];
    if (row && top && artboard.y - top.y < Math.max(80, top.height / 2)) {
      row.push(artboard);
    } else rows.push([artboard]);
  }
  return rows.flatMap((row) =>
    row.sort((a, b) => a.x - b.x || a.y - b.y).map((artboard) => artboard.id),
  );
}

/** The screen before or after the showing one, if there is one. */
export function stepFrom(
  screens: readonly ArtboardId[],
  showing: ArtboardId,
  step: 1 | -1,
): ArtboardId | undefined {
  const index = screens.indexOf(showing);
  if (index < 0) return step === 1 ? screens[0] : undefined;
  return screens[index + step];
}
