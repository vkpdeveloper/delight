import {
  type DesignLink,
  designLinkToPath,
  parseDesignLink,
} from "@delight/protocol";
import type { ShellData } from "@/data/model";
import { findNode } from "@/data/stand-in";

/**
 * A reference to what is selected, for pasting into an agent's chat: a
 * design link with the page, the artboard and the selected layers. The
 * agent's `selection` tool resolves it to the same layers, so the person
 * can say "change this" without describing where "this" is.
 */
export interface SelectionReference {
  link: DesignLink;
  /** The link as a full URL on this server. */
  url: string;
  /** What is selected, such as "Save in Profile" or "3 layers in Billing". */
  summary: string;
}

export interface ReferenceInput {
  data: ShellData;
  pageId: string;
  selection: readonly string[];
  /** The address bar, which the live editor keeps as a design link. */
  location: { origin: string; pathname: string; search: string };
}

/** True when a link names exactly these selected layers and artboards. */
export function linkNamesSelection(
  link: DesignLink,
  selection: readonly string[],
): boolean {
  if (selection.length === 0) return false;
  const named = new Set(link.nodeIds);
  for (const id of selection) {
    if (id !== link.artboardId && !named.has(id)) return false;
  }
  const selected = new Set(selection);
  return link.nodeIds.every((id) => selected.has(id));
}

function artboardName(data: ShellData, id: string | undefined): string | null {
  if (!id) return null;
  for (const page of data.pages) {
    for (const artboard of page.artboards) {
      if (artboard.id === id) return artboard.name;
    }
  }
  return null;
}

/**
 * Builds the reference for the selection, or null when nothing is
 * selected. The address bar wins when it already names this selection,
 * since the live editor writes the exact artboard there; otherwise the
 * shell's own outline places each layer.
 */
export function selectionReference({
  data,
  pageId,
  selection,
  location,
}: ReferenceInput): SelectionReference | null {
  if (selection.length === 0) return null;

  const address = parseDesignLink(location.pathname + location.search);
  let link: DesignLink;
  if (address && linkNamesSelection(address, selection)) {
    link = {
      projectId: address.projectId,
      pageId: address.pageId,
      artboardId: address.artboardId,
      nodeIds: address.nodeIds,
    };
  } else {
    const artboards = new Set<string>();
    const nodeIds: string[] = [];
    for (const id of selection) {
      const hit = findNode(data, id);
      if (hit) artboards.add(hit.artboard.id);
      if (!hit || hit.artboard.id !== id) nodeIds.push(id);
    }
    const artboardId = artboards.size === 1 ? [...artboards][0] : undefined;
    link = {
      projectId: address?.projectId ?? data.project.id,
      pageId: pageId || undefined,
      artboardId,
      nodeIds,
    };
  }

  const where = artboardName(data, link.artboardId);
  const only =
    selection.length === 1 ? findNode(data, selection[0] ?? "") : null;
  let summary: string;
  if (only && only.node.id === only.artboard.id) summary = only.artboard.name;
  else if (only) summary = `${only.node.name} in ${only.artboard.name}`;
  else {
    const count =
      selection.length === 1 ? "1 layer" : `${selection.length} layers`;
    summary = where ? `${count} in ${where}` : count;
  }

  return {
    link,
    url: `${location.origin}${designLinkToPath(link)}`,
    summary,
  };
}
