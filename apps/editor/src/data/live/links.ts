// Design links: `/p/<project>?page=…&artboard=…&node=…`. Opening one finds
// the target and fits it in view. A target that was deleted opens its
// nearest surviving parent, with a sentence saying so.

import {
  type ArtboardId,
  type DesignLink,
  designLinkToPath,
  type NodeId,
  type PageId,
} from "@delight/protocol";
import type { LiveSession } from "./session";

export interface LinkTarget {
  pageId: PageId;
  /** What to select: layers, or an artboard. */
  selection: string[];
  /** Why the link didn't open exactly what it named. */
  explanation?: string;
}

const LINK_WAIT_MS = 8000;

function waitFor(
  session: LiveSession,
  ready: () => boolean,
  timeoutMs: number,
): Promise<boolean> {
  if (ready()) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      stop();
      resolve(ready());
    }, timeoutMs);
    const stop = session.client.subscribe(() => {
      if (!ready()) return;
      clearTimeout(timer);
      stop();
      resolve(true);
    });
  });
}

function quoted(name: string): string {
  return `“${name}”`;
}

/** Waits for the project's outline: pages and artboards. */
export function waitForOutline(session: LiveSession): Promise<boolean> {
  return waitFor(
    session,
    () => session.state.project !== undefined,
    LINK_WAIT_MS * 2,
  );
}

/**
 * Where a link should open. Resolves once the artboards it names have
 * arrived, or after a few seconds with what is known by then. The caller
 * releases the extra artboard watches once the page is showing.
 */
export async function resolveLink(
  session: LiveSession,
  link: DesignLink,
): Promise<LinkTarget | null> {
  await waitForOutline(session);
  const view = session.view();
  const pages = view.pages;
  const firstPage = pages[0];
  if (!firstPage) return null;
  const pageExists = (id: PageId | undefined) =>
    id !== undefined && pages.some((page) => page.id === id);
  const fallbackPage = pageExists(link.pageId)
    ? (link.pageId as PageId)
    : firstPage.id;
  const notes: string[] = [];

  if (link.pageId !== undefined && !pageExists(link.pageId)) {
    notes.push(
      "The page in this link was deleted, so this opens the first page.",
    );
  }

  // The artboard named in the link, or what took its place.
  let artboardId: ArtboardId | undefined;
  if (link.artboardId !== undefined) {
    if (view.artboards.has(link.artboardId)) {
      artboardId = link.artboardId;
    } else {
      const gone = session.tombstones.get(link.artboardId);
      const pageId =
        gone?.kind === "artboard" && pageExists(gone.pageId)
          ? gone.pageId
          : fallbackPage;
      const pageName = pages.find((page) => page.id === pageId)?.name ?? "";
      return {
        pageId,
        selection: [],
        explanation:
          gone?.kind === "artboard"
            ? `The artboard ${quoted(gone.name)} was deleted, so this opens the page ${quoted(pageName)}.`
            : `The artboard in this link was deleted, so this opens the page ${quoted(pageName)}.`,
      };
    }
  }

  if (link.nodeIds.length === 0) {
    if (artboardId) {
      const artboard = view.artboards.get(artboardId);
      return {
        pageId: artboard?.pageId ?? fallbackPage,
        selection: [artboardId],
        explanation: notes[0],
      };
    }
    return { pageId: fallbackPage, selection: [], explanation: notes[0] };
  }

  // Layers: load the artboards that could hold them.
  const candidates: ArtboardId[] = artboardId
    ? [artboardId]
    : [...view.artboards.values()]
        .filter((artboard) =>
          link.pageId !== undefined && pageExists(link.pageId)
            ? artboard.pageId === link.pageId
            : true,
        )
        .slice(0, 200)
        .map((artboard) => artboard.id);
  for (const id of link.nodeIds) {
    const gone = session.tombstones.get(id);
    if (gone?.kind === "node" && !candidates.includes(gone.artboardId)) {
      if (view.artboards.has(gone.artboardId)) candidates.push(gone.artboardId);
    }
  }
  session.watchArtboards(candidates);
  await waitFor(
    session,
    () => candidates.every((id) => session.hasNodes(id)),
    LINK_WAIT_MS,
  );

  const live = session.view();
  const found: NodeId[] = [];
  const fallbacks: string[] = [];
  let pageId: PageId | undefined;
  const locate = (id: NodeId) => {
    for (const [abId, nodes] of live.nodes) {
      const node = nodes.get(id);
      if (node) return { node, artboard: live.artboards.get(abId) };
    }
    return undefined;
  };

  for (const id of link.nodeIds) {
    const hit = locate(id);
    if (hit) {
      found.push(id);
      pageId ??= hit.artboard?.pageId;
      continue;
    }
    // Walk up through what we remember until something still exists.
    const gone = session.tombstones.get(id);
    let parentId = gone?.kind === "node" ? gone.parentId : undefined;
    let artboardOf = gone?.kind === "node" ? gone.artboardId : artboardId;
    let survivor: { id: string; name: string; pageId: PageId } | undefined;
    for (let depth = 0; depth < 64 && parentId !== undefined; depth += 1) {
      const parent = locate(parentId);
      if (parent?.artboard) {
        survivor = {
          id: parent.node.id,
          name: parent.node.name,
          pageId: parent.artboard.pageId,
        };
        break;
      }
      const above = session.tombstones.get(parentId);
      if (above?.kind !== "node") break;
      artboardOf = above.artboardId;
      parentId = above.parentId;
    }
    if (!survivor && artboardOf) {
      const artboard = live.artboards.get(artboardOf);
      if (artboard) {
        survivor = {
          id: artboard.id,
          name: artboard.name,
          pageId: artboard.pageId,
        };
      }
    }
    const what =
      gone?.kind === "node" ? quoted(gone.name) : "The layer in this link";
    if (survivor) {
      fallbacks.push(survivor.id);
      pageId ??= survivor.pageId;
      notes.push(
        `${what} was deleted, so this opens ${survivor.id === artboardOf ? "its artboard" : "its parent"}, ${quoted(survivor.name)}.`,
      );
    } else {
      notes.push(
        `${what} was deleted and nothing around it is left, so this opens the page.`,
      );
    }
  }

  const selection = found.length > 0 ? found : [...new Set(fallbacks)];
  return {
    pageId: pageId ?? fallbackPage,
    selection,
    explanation: notes.length > 0 ? notes.join(" ") : undefined,
  };
}

/** The link for what the person is looking at, for the address bar. */
export function linkPath(
  projectId: string,
  pageId: PageId | undefined,
  selection: readonly string[],
  artboardOf: (id: string) => ArtboardId | undefined,
): string {
  const artboards = new Set<ArtboardId>();
  const nodeIds: NodeId[] = [];
  for (const id of selection) {
    const artboardId = artboardOf(id);
    if (!artboardId) continue;
    artboards.add(artboardId);
    if (artboardId !== id) nodeIds.push(id);
  }
  const artboardId = artboards.size === 1 ? [...artboards][0] : undefined;
  return designLinkToPath({
    projectId,
    pageId,
    artboardId,
    nodeIds: artboardId ? nodeIds : [],
  });
}
