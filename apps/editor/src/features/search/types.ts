import type {
  Artboard,
  ComponentDefinition,
  DesignLink,
  Node,
  Page,
} from "@delight/protocol";

/** The parts of a component definition that search reads. */
export type SearchableComponent = Pick<
  ComponentDefinition,
  "id" | "name" | "specimenArtboardId"
>;

/** Everything search looks through. */
export interface SearchSource {
  projectId: string;
  pages: readonly Page[];
  artboards: readonly Artboard[];
  nodes: readonly Node[];
  components: readonly SearchableComponent[];
}

export type SearchResultKind =
  "page" | "artboard" | "component" | "layer" | "text";

/** The matched part of a string, for highlighting. */
export interface Highlight {
  text: string;
  start: number;
  end: number;
}

export interface SearchResult {
  /** Unique within one result list. */
  key: string;
  kind: SearchResultKind;
  /** The page, artboard, layer or component name. */
  label: string;
  /** Where the query matched: the label, or a snippet of a text layer. */
  highlight: Highlight;
  /** Whether `highlight` is a snippet of text content, not the label. */
  inContent: boolean;
  pageName: string;
  artboardName?: string;
  link: DesignLink;
}

export interface SearchResults {
  results: SearchResult[];
  /** How many matched in all, before the limit. */
  total: number;
}

export interface SearchPanelProps {
  source: SearchSource;
  /** Opens a result. `path` is the design link's path and query. */
  onOpenLink: (link: DesignLink, path: string) => void;
  /** The most results shown at once. Defaults to 50. */
  limit?: number;
}
