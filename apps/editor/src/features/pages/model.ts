// Page list logic: ordering, filtering, what a delete would affect, and the
// page ops the panel emits.

import type { Artboard, Op, Page, PresenceState } from "@delight/protocol";

interface Ordered {
  id: string;
  order: string;
}

/** Sorts by `order` as byte strings, then by ID. */
export function compareOrder(a: Ordered, b: Ordered): number {
  if (a.order !== b.order) {
    return a.order < b.order ? -1 : 1;
  }
  if (a.id === b.id) {
    return 0;
  }
  return a.id < b.id ? -1 : 1;
}

export function sortPages(pages: readonly Page[]): Page[] {
  return [...pages].sort(compareOrder);
}

/** Pages whose name contains the query, case-insensitively. */
export function filterPages(pages: readonly Page[], query: string): Page[] {
  const needle = query.trim().toLowerCase();
  if (needle === "") {
    return [...pages];
  }
  return pages.filter((page) => page.name.toLowerCase().includes(needle));
}

/** What deleting a page would affect. */
export interface PageImpact {
  artboards: Artboard[];
  /** People and agents on the page now, one entry each. */
  editors: PresenceState[];
}

export function pageImpact(
  pageId: string,
  artboards: readonly Artboard[],
  presence: readonly PresenceState[],
): PageImpact {
  const seen = new Set<string>();
  const editors: PresenceState[] = [];
  for (const state of presence) {
    if (state.pageId === pageId && !seen.has(state.actor.id)) {
      seen.add(state.actor.id);
      editors.push(state);
    }
  }
  return {
    artboards: artboards
      .filter((artboard) => artboard.pageId === pageId)
      .sort(compareOrder),
    editors,
  };
}

/** A page with artboards or people on it asks before it is deleted. */
export function needsConfirmation(impact: PageImpact): boolean {
  return impact.artboards.length > 0 || impact.editors.length > 0;
}

/** The first free name of the form `Page N`. */
export function nextPageName(pages: readonly Page[]): string {
  const names = new Set(pages.map((page) => page.name));
  let number = pages.length + 1;
  while (names.has(`Page ${number}`)) {
    number++;
  }
  return `Page ${number}`;
}

export function createPageOp(id: string, name: string, afterId?: string): Op {
  return {
    op: "createPage",
    id,
    name,
    position:
      afterId === undefined
        ? { kind: "end" }
        : { kind: "after", siblingId: afterId },
  };
}

export function renamePageOp(pageId: string, name: string): Op {
  return { op: "renamePage", pageId, name };
}

/** Moves a page one step up (`-1`) or down (`1`) in the sorted list. */
export function movePageOp(
  sorted: readonly Page[],
  pageId: string,
  delta: -1 | 1,
): Op | undefined {
  const index = sorted.findIndex((page) => page.id === pageId);
  const neighbor = index < 0 ? undefined : sorted[index + delta];
  if (neighbor === undefined) {
    return undefined;
  }
  return {
    op: "movePage",
    pageId,
    position: { kind: delta < 0 ? "before" : "after", siblingId: neighbor.id },
  };
}

/** Moves a page next to another one, as a drop does. */
export function placePageOp(
  pageId: string,
  targetId: string,
  placement: "before" | "after",
): Op | undefined {
  if (pageId === targetId) {
    return undefined;
  }
  return {
    op: "movePage",
    pageId,
    position: { kind: placement, siblingId: targetId },
  };
}

export function duplicatePageOp(page: Page, id: string): Op {
  return {
    op: "duplicatePage",
    pageId: page.id,
    id,
    name: `${page.name} copy`,
  };
}

export function deletePageOp(pageId: string): Op {
  return { op: "deletePage", pageId };
}

/** The page to open after `pageId` is deleted: the next, else the previous. */
export function pageAfterDelete(
  sorted: readonly Page[],
  pageId: string,
): string | undefined {
  const index = sorted.findIndex((page) => page.id === pageId);
  if (index < 0) {
    return undefined;
  }
  return (sorted[index + 1] ?? sorted[index - 1])?.id;
}
