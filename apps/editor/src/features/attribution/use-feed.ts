// Loading the feed: the first page whenever the filters change, older pages
// on request, and the newest page again whenever a change arrives live.

import type { Checkpoint, HistoryEntry, Node } from "@delight/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { lastChangeFor, mergeEntries, nodeHistory } from "./model";
import type { AttributionSource, FeedQuery, NodeTouches } from "./types";

export const FEED_PAGE = 50;

export interface FeedState {
  entries: readonly HistoryEntry[];
  checkpoints: readonly Checkpoint[];
  nextCursor?: string;
  /** True until the first page for the current filters has arrived. */
  loading: boolean;
  loadingMore: boolean;
  error?: string;
}

const INITIAL: FeedState = {
  entries: [],
  checkpoints: [],
  loading: true,
  loadingMore: false,
};

function message(error: unknown): string {
  return error instanceof Error
    ? error.message
    : "The activity log couldn't be read.";
}

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

export interface FeedControls {
  state: FeedState;
  loadMore(): void;
  /** Reads the newest page again and merges it in. */
  refresh(): void;
}

/** The feed for `query`, kept current. `refreshKey` changing refreshes it. */
export function useFeed(
  source: AttributionSource,
  query: Pick<FeedQuery, "actorId" | "clientKind" | "artboardId">,
  refreshKey: unknown,
): FeedControls {
  const [state, setState] = useState<FeedState>(INITIAL);
  const { actorId, clientKind, artboardId } = query;
  const current = useRef(state);
  current.current = state;
  const generation = useRef(0);

  // First page whenever the filters change.
  useEffect(() => {
    const controller = new AbortController();
    const mine = ++generation.current;
    setState(INITIAL);
    source
      .list(
        { actorId, clientKind, artboardId, limit: FEED_PAGE },
        controller.signal,
      )
      .then((page) => {
        if (generation.current !== mine) return;
        setState({
          entries: page.entries,
          checkpoints: page.checkpoints,
          nextCursor: page.nextCursor,
          loading: false,
          loadingMore: false,
        });
      })
      .catch((error: unknown) => {
        if (isAbort(error) || generation.current !== mine) return;
        setState({ ...INITIAL, loading: false, error: message(error) });
      });
    return () => controller.abort();
  }, [source, actorId, clientKind, artboardId]);

  const refresh = useCallback(() => {
    const mine = generation.current;
    source
      .list({ actorId, clientKind, artboardId, limit: FEED_PAGE })
      .then((page) => {
        if (generation.current !== mine) return;
        setState((previous) => ({
          ...previous,
          entries: mergeEntries(previous.entries, page.entries),
          checkpoints: page.checkpoints,
          // Keep the older cursor once more than one page is shown.
          nextCursor:
            previous.entries.length > page.entries.length
              ? previous.nextCursor
              : page.nextCursor,
          loading: false,
          error: undefined,
        }));
      })
      .catch(() => {
        // A failed refresh keeps what is shown; the next change retries.
      });
  }, [source, actorId, clientKind, artboardId]);

  // Newest page again when the project changes.
  const firstKey = useRef(refreshKey);
  useEffect(() => {
    if (firstKey.current === refreshKey) return;
    firstKey.current = refreshKey;
    const timer = setTimeout(refresh, 250);
    return () => clearTimeout(timer);
  }, [refreshKey, refresh]);

  const loadMore = useCallback(() => {
    const shown = current.current;
    if (!shown.nextCursor || shown.loadingMore) return;
    const mine = generation.current;
    setState((previous) => ({ ...previous, loadingMore: true }));
    source
      .list({
        actorId,
        clientKind,
        artboardId,
        cursor: shown.nextCursor,
        limit: FEED_PAGE,
      })
      .then((page) => {
        if (generation.current !== mine) return;
        setState((previous) => ({
          ...previous,
          entries: mergeEntries(previous.entries, page.entries),
          nextCursor: page.nextCursor,
          loadingMore: false,
        }));
      })
      .catch((error: unknown) => {
        if (generation.current !== mine) return;
        setState((previous) => ({
          ...previous,
          loadingMore: false,
          error: message(error),
        }));
      });
  }, [source, actorId, clientKind, artboardId]);

  return { state, loadMore, refresh };
}

/** Most pages read back when looking for the change that last edited a node. */
const NODE_PAGES = 10;

export interface NodeAttributionState {
  /** The change that last edited the node, once found. */
  last?: HistoryEntry;
  /** The node's changes, newest first. */
  history: readonly HistoryEntry[];
  loading: boolean;
  error?: string;
}

/**
 * Who last changed `node` and its change history: reads its artboard's
 * changes until it finds the write that left the node as it is.
 */
export function useNodeAttribution(
  source: AttributionSource,
  node: Node | undefined,
  touches: NodeTouches | undefined,
  refreshKey: unknown,
): NodeAttributionState {
  const [state, setState] = useState<NodeAttributionState>({
    history: [],
    loading: false,
  });
  const nodeId = node?.id;
  const artboardId = node?.artboardId;
  const lastEditedBy = node?.lastEditedBy;
  const revision = node?.lastEditedRevision;
  const latest = useRef(node);
  latest.current = node;
  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshKey re-reads after a live change
  useEffect(() => {
    const target = latest.current;
    if (!target || nodeId === undefined || artboardId === undefined) {
      setState({ history: [], loading: false });
      return;
    }
    const controller = new AbortController();
    let cancelled = false;
    setState((previous) => ({ ...previous, loading: true }));
    const read = async () => {
      const entries: HistoryEntry[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < NODE_PAGES; page += 1) {
        const answer = await source.list(
          { artboardId, cursor, limit: 200 },
          controller.signal,
        );
        entries.push(...answer.entries);
        cursor = answer.nextCursor;
        if (lastChangeFor(target, entries) || !cursor) break;
      }
      return entries;
    };
    read()
      .then((entries) => {
        if (cancelled) return;
        setState({
          last: lastChangeFor(target, entries),
          history: nodeHistory(target, entries, touches),
          loading: false,
        });
      })
      .catch((error: unknown) => {
        if (cancelled || isAbort(error)) return;
        setState({ history: [], loading: false, error: message(error) });
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [source, nodeId, artboardId, lastEditedBy, revision, touches, refreshKey]);
  return state;
}
