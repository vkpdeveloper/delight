// Project search across page names, artboards, layer names, text content and
// components. The index is built once per source; each query scans it.

import type { Artboard, DesignLink, Node, Page } from "@delight/protocol";
import type {
  Highlight,
  SearchResult,
  SearchResultKind,
  SearchResults,
  SearchSource,
} from "./types";

interface Entry {
  /** One target (a page, artboard, node or component) keeps its best hit. */
  target: string;
  kind: SearchResultKind;
  label: string;
  /** The searched string, with whitespace runs collapsed. */
  field: string;
  lower: string;
  inContent: boolean;
  pageName: string;
  artboardName?: string;
  link: DesignLink;
  /** Index order, the last tie-break. */
  seq: number;
}

export interface SearchIndex {
  entries: Entry[];
}

const KIND_RANK: Record<SearchResultKind, number> = {
  page: 0,
  artboard: 1,
  component: 2,
  layer: 3,
  text: 4,
};

/** Characters of context kept before and after a hit in text content. */
const SNIPPET_BEFORE = 24;
const SNIPPET_AFTER = 40;

function collapse(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function textOf(node: Node): string {
  const content = node.props.content;
  return content !== undefined && content.kind === "string"
    ? content.value
    : "";
}

export function buildSearchIndex(source: SearchSource): SearchIndex {
  const entries: Entry[] = [];
  const pages = new Map<string, Page>(
    source.pages.map((page) => [page.id, page]),
  );
  const artboards = new Map<string, Artboard>(
    source.artboards.map((artboard) => [artboard.id, artboard]),
  );
  const components = new Map(
    source.components.map((component) => [component.id, component]),
  );

  const add = (entry: Omit<Entry, "field" | "lower" | "seq">, raw: string) => {
    const field = collapse(raw);
    if (field === "") {
      return;
    }
    entries.push({
      ...entry,
      field,
      lower: field.toLowerCase(),
      seq: entries.length,
    });
  };

  for (const page of source.pages) {
    add(
      {
        target: `page:${page.id}`,
        kind: "page",
        label: page.name,
        inContent: false,
        pageName: page.name,
        link: { projectId: source.projectId, pageId: page.id, nodeIds: [] },
      },
      page.name,
    );
  }

  for (const artboard of source.artboards) {
    const page = pages.get(artboard.pageId);
    if (page === undefined) {
      continue;
    }
    add(
      {
        target: `artboard:${artboard.id}`,
        kind: "artboard",
        label: artboard.name,
        inContent: false,
        pageName: page.name,
        artboardName: artboard.name,
        link: {
          projectId: source.projectId,
          pageId: page.id,
          artboardId: artboard.id,
          nodeIds: [],
        },
      },
      artboard.name,
    );
  }

  for (const component of source.components) {
    const artboard =
      component.specimenArtboardId === undefined
        ? undefined
        : artboards.get(component.specimenArtboardId);
    const page =
      artboard === undefined ? undefined : pages.get(artboard.pageId);
    if (artboard === undefined || page === undefined) {
      continue;
    }
    add(
      {
        target: `component:${component.id}`,
        kind: "component",
        label: component.name,
        inContent: false,
        pageName: page.name,
        artboardName: artboard.name,
        link: {
          projectId: source.projectId,
          pageId: page.id,
          artboardId: artboard.id,
          nodeIds: [],
        },
      },
      component.name,
    );
  }

  for (const node of source.nodes) {
    const artboard = artboards.get(node.artboardId);
    const page =
      artboard === undefined ? undefined : pages.get(artboard.pageId);
    if (artboard === undefined || page === undefined) {
      continue;
    }
    const base = {
      target: `node:${node.id}`,
      pageName: page.name,
      artboardName: artboard.name,
      link: {
        projectId: source.projectId,
        pageId: page.id,
        artboardId: artboard.id,
        nodeIds: [node.id],
      },
    };
    const label = node.name !== "" ? node.name : collapse(textOf(node));
    add({ ...base, kind: "layer", label, inContent: false }, node.name);
    if (node.kind === "text") {
      add({ ...base, kind: "text", label, inContent: true }, textOf(node));
    }
    if (node.instance !== undefined) {
      const component = components.get(node.instance.componentId);
      if (component !== undefined) {
        add(
          { ...base, kind: "component", label, inContent: false },
          component.name,
        );
      }
    }
  }

  return { entries };
}

function isWordChar(char: string): boolean {
  return /[\p{L}\p{N}]/u.test(char);
}

/** 0 exact, 1 prefix, 2 word start, 3 anywhere; -1 for no match. */
function score(lower: string, needle: string): { rank: number; at: number } {
  const first = lower.indexOf(needle);
  if (first < 0) {
    return { rank: -1, at: -1 };
  }
  if (first === 0) {
    return { rank: lower.length === needle.length ? 0 : 1, at: 0 };
  }
  for (let at = first; at >= 0; at = lower.indexOf(needle, at + 1)) {
    if (!isWordChar(lower.charAt(at - 1))) {
      return { rank: 2, at };
    }
  }
  return { rank: 3, at: first };
}

function highlightFor(entry: Entry, at: number, length: number): Highlight {
  if (!entry.inContent) {
    return { text: entry.field, start: at, end: at + length };
  }
  const from = Math.max(0, at - SNIPPET_BEFORE);
  const to = Math.min(entry.field.length, at + length + SNIPPET_AFTER);
  const before = from > 0 ? "…" : "";
  const after = to < entry.field.length ? "…" : "";
  const text = `${before}${entry.field.slice(from, to)}${after}`;
  const start = at - from + before.length;
  return { text, start, end: start + length };
}

export function normalizeQuery(query: string): string {
  return collapse(query).toLowerCase();
}

/** Matches, best first: exact, prefix, word start, anywhere; then by kind. */
export function searchIndex(
  index: SearchIndex,
  query: string,
  limit = 50,
): SearchResults {
  const needle = normalizeQuery(query);
  if (needle === "") {
    return { results: [], total: 0 };
  }
  const best = new Map<string, { entry: Entry; rank: number; at: number }>();
  for (const entry of index.entries) {
    const { rank, at } = score(entry.lower, needle);
    if (rank < 0) {
      continue;
    }
    const seen = best.get(entry.target);
    if (
      seen === undefined ||
      rank < seen.rank ||
      (rank === seen.rank && KIND_RANK[entry.kind] < KIND_RANK[seen.entry.kind])
    ) {
      best.set(entry.target, { entry, rank, at });
    }
  }
  const hits = [...best.values()].sort(
    (a, b) =>
      a.rank - b.rank ||
      KIND_RANK[a.entry.kind] - KIND_RANK[b.entry.kind] ||
      a.entry.label.length - b.entry.label.length ||
      a.entry.seq - b.entry.seq,
  );
  const results: SearchResult[] = hits
    .slice(0, Math.max(0, limit))
    .map(({ entry, at }) => ({
      key: entry.target,
      kind: entry.kind,
      label: entry.label,
      highlight: highlightFor(entry, at, needle.length),
      inContent: entry.inContent,
      pageName: entry.pageName,
      artboardName: entry.artboardName,
      link: entry.link,
    }));
  return { results, total: hits.length };
}
