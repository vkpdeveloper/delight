// Search across the project. Each result names its page and artboard, and
// opening it follows its design link.

import { designLinkToPath } from "@delight/protocol";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  type KeyboardEvent,
  useDeferredValue,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { durations, easings, seconds } from "./motion";
import { buildSearchIndex, normalizeQuery, searchIndex } from "./search";
import type {
  Highlight,
  SearchPanelProps,
  SearchResult,
  SearchResultKind,
} from "./types";

const KIND_LABEL: Record<SearchResultKind, string> = {
  page: "Page",
  artboard: "Artboard",
  component: "Component",
  layer: "Layer",
  text: "Text",
};

function Marked({ highlight }: { highlight: Highlight }) {
  const { text, start, end } = highlight;
  return (
    <>
      {text.slice(0, start)}
      <mark className="rounded-sm bg-iris-soft text-foreground">
        {text.slice(start, end)}
      </mark>
      {text.slice(end)}
    </>
  );
}

function KindIcon({ kind }: { kind: SearchResultKind }) {
  const paths: Record<SearchResultKind, string> = {
    page: "M4.5 2.5h5l2.5 2.5v8.5h-7.5z M9.5 2.5v2.5h2.5",
    artboard: "M2.5 5.5h11 M2.5 10.5h11 M5.5 2.5v11 M10.5 2.5v11",
    component: "M8 2.5l2.5 2.5L8 7.5 5.5 5zM8 8.5l2.5 2.5L8 13.5 5.5 11z",
    layer: "M3 3.5h10v9H3z",
    text: "M4 4h8 M8 4v8.5",
  };
  return (
    <svg
      aria-hidden="true"
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.25"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="shrink-0 text-muted-foreground"
    >
      <path d={paths[kind]} />
    </svg>
  );
}

function where(result: SearchResult): string {
  return result.artboardName === undefined || result.kind === "artboard"
    ? result.pageName
    : `${result.pageName} · ${result.artboardName}`;
}

export function SearchPanel({
  source,
  onOpenLink,
  limit = 50,
}: SearchPanelProps) {
  const reduced = useReducedMotion() ?? false;
  const [query, setQuery] = useState("");
  const deferred = useDeferredValue(query);
  const index = useMemo(() => buildSearchIndex(source), [source]);
  const { results, total } = useMemo(
    () => searchIndex(index, deferred, limit),
    [index, deferred, limit],
  );
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const statusId = useId();
  const searching = normalizeQuery(deferred) !== "";

  const buttons = () =>
    Array.from(
      listRef.current?.querySelectorAll<HTMLButtonElement>(
        "button[data-result]",
      ) ?? [],
    );

  const open = (result: SearchResult) => {
    onOpenLink(result.link, designLinkToPath(result.link));
  };

  const onInputKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      buttons()[0]?.focus();
    } else if (event.key === "Enter") {
      const first = results[0];
      if (first !== undefined) {
        event.preventDefault();
        open(first);
      }
    } else if (event.key === "Escape" && query !== "") {
      event.preventDefault();
      setQuery("");
    }
  };

  const onResultKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    const list = buttons();
    const at = list.indexOf(event.currentTarget);
    let target: HTMLElement | undefined;
    if (event.key === "ArrowDown") {
      target = list[at + 1];
    } else if (event.key === "ArrowUp") {
      target = at > 0 ? list[at - 1] : (inputRef.current ?? undefined);
    } else if (event.key === "Home") {
      target = list[0];
    } else if (event.key === "End") {
      target = list[list.length - 1];
    } else if (event.key === "Escape") {
      target = inputRef.current ?? undefined;
    } else {
      return;
    }
    event.preventDefault();
    target?.focus();
  };

  let status = "";
  if (searching) {
    if (total === 0) {
      status = "No results";
    } else if (total > results.length) {
      status = `Showing ${results.length} of ${total} results`;
    } else {
      status = total === 1 ? "1 result" : `${total} results`;
    }
  }

  const transition = reduced
    ? { duration: 0 }
    : { duration: seconds(durations.fast), ease: easings.standard };

  return (
    <section aria-label="Search" className="flex min-h-0 flex-col gap-2">
      <div className="px-2">
        <input
          ref={inputRef}
          type="search"
          aria-label="Search project"
          aria-describedby={statusId}
          placeholder="Search pages, artboards, layers, text, components"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onInputKey}
          className="h-8 w-full rounded-md bg-input px-2 text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
        />
      </div>
      <p
        id={statusId}
        aria-live="polite"
        className="px-3 text-xs text-muted-foreground"
      >
        {status}
      </p>
      <ul
        ref={listRef}
        aria-label="Search results"
        className="flex min-h-0 flex-col overflow-y-auto px-1"
      >
        <AnimatePresence initial={false}>
          {results.map((result) => {
            const titleIsHit =
              !result.inContent && result.highlight.text === result.label;
            return (
              <motion.li
                key={result.key}
                initial={reduced ? false : { opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={transition}
              >
                <button
                  type="button"
                  data-result={result.key}
                  onClick={() => open(result)}
                  onKeyDown={onResultKey}
                  className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left text-sm outline-none hover:bg-accent focus-visible:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                >
                  <span className="mt-0.5">
                    <KindIcon kind={result.kind} />
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate">
                      <span className="sr-only">
                        {KIND_LABEL[result.kind]}:{" "}
                      </span>
                      {titleIsHit ? (
                        <Marked highlight={result.highlight} />
                      ) : (
                        result.label
                      )}
                    </span>
                    {titleIsHit ? null : (
                      <span className="truncate text-xs text-muted-foreground">
                        <Marked highlight={result.highlight} />
                      </span>
                    )}
                    <span className="truncate text-xs text-muted-foreground">
                      {where(result)}
                    </span>
                  </span>
                </button>
              </motion.li>
            );
          })}
        </AnimatePresence>
      </ul>
    </section>
  );
}
