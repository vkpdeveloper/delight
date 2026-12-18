// The picture on a project's card: its cover artboard, drawn by the same
// renderer the canvas uses. It is read once the card comes near view, drawn
// a few at a time, and read again only when the project's revision changes;
// until the new drawing is in, the old one stays.

import type { AssetId } from "@delight/protocol";
import {
  FileQuestionMark,
  FileX,
  ImageOff,
  LayoutTemplate,
  Lock,
} from "lucide-react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { Icon } from "@/components/ui/icon";
import {
  type AssetUrlResolver,
  ArtboardThumbnail,
  type DrawQueue,
} from "@/features/preview";
import type { CoverCache } from "./cover-cache";
import type { StartRow } from "./model";
import type { CoverData, StartApi } from "./types";

/** A drawing that never reports its styles gives its turn up after this. */
export const DRAW_TURN_MS = 8000;

/** How far outside the view a card starts reading its cover. */
const NEAR_VIEW = "400px";

export interface CoverContextValue {
  cache: CoverCache | null;
  queue: DrawQueue;
  contentUrl?: StartApi["contentUrl"];
}

export const CoverContext = createContext<CoverContextValue | null>(null);

/** True once the element has come within `NEAR_VIEW` of the screen. */
function useNearView<T extends Element>(): [
  (element: T | null) => void,
  boolean,
] {
  const [near, setNear] = useState(false);
  const observer = useRef<IntersectionObserver | null>(null);
  const ref = useCallback((element: T | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (element === null) return;
    if (typeof IntersectionObserver === "undefined") {
      setNear(true);
      return;
    }
    const watch = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setNear(true);
          watch.disconnect();
        }
      },
      { rootMargin: NEAR_VIEW },
    );
    watch.observe(element);
    observer.current = watch;
  }, []);
  useEffect(() => () => observer.current?.disconnect(), []);
  return [ref, near];
}

function assetResolver(
  data: CoverData,
  fileName: string,
  contentUrl: StartApi["contentUrl"],
): AssetUrlResolver | undefined {
  if (contentUrl === undefined) return undefined;
  const hashes = new Map<AssetId, string>(
    data.library.assets.map((asset) => [asset.id, asset.sha256]),
  );
  return (assetId) => {
    const sha256 = hashes.get(assetId);
    return sha256 === undefined ? undefined : contentUrl(fileName, sha256);
  };
}

type Placeholder = {
  icon: typeof ImageOff;
  label: string;
};

/** What a card shows when it has no drawing, or none yet. */
export function placeholderFor(row: StartRow): Placeholder | null {
  switch (row.status) {
    case "missing":
      return { icon: FileQuestionMark, label: "File missing" };
    case "newerFormat":
      return { icon: Lock, label: "Newer version" };
    case "unsupported":
    case "unreadable":
      return { icon: FileX, label: "Can't read file" };
    case "ready":
      break;
  }
  if (row.artboards === 0) {
    return { icon: LayoutTemplate, label: "No artboards yet" };
  }
  if (row.cover === undefined) return { icon: ImageOff, label: "No preview" };
  return null;
}

function Still({ icon, label }: Placeholder) {
  return (
    <div
      className="flex size-full flex-col items-center justify-center gap-1.5 text-muted-foreground text-xs"
      data-cover-placeholder={label}
    >
      <Icon icon={icon} className="size-5" />
      <span>{label}</span>
    </div>
  );
}

interface Layer {
  revision: string;
  data: CoverData;
  /** Waiting for its styles, drawn, or its styles could not load. */
  status: "drawing" | "ready" | "failed";
}

/**
 * The cover of one project, filling its parent. It is decorative: the card
 * around it carries the project's name and actions.
 */
export function ProjectCover({ row }: { row: StartRow }) {
  const context = useContext(CoverContext);
  const [ref, near] = useNearView<HTMLDivElement>();
  const [layers, setLayers] = useState<Layer[]>([]);
  const [failed, setFailed] = useState(false);
  const [turn, setTurn] = useState<string | null>(null);

  const still = placeholderFor(row);
  const cache = context?.cache ?? null;
  const revision = row.revision ?? "current";
  const wanted = still === null && cache !== null && near;

  // Read the cover at the row's revision, unless it is already here.
  useEffect(() => {
    if (!wanted || cache === null) return;
    if (layers.some((layer) => layer.revision === revision)) return;
    let live = true;
    cache.load(row.fileName, revision).then(
      (data) => {
        if (!live) return;
        setFailed(false);
        setLayers((current) =>
          current.some((layer) => layer.revision === revision)
            ? current
            : [...current, { revision, data, status: "drawing" }],
        );
      },
      () => {
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [wanted, cache, row.fileName, revision, layers]);

  // Draw the newest waiting layer once the queue gives it a turn.
  const waiting = layers.findLast((layer) => layer.status === "drawing");
  const queue = context?.queue;
  useEffect(() => {
    if (waiting === undefined || queue === undefined) return;
    let release: (() => void) | undefined;
    const cancel = queue.enqueue((done) => {
      release = done;
      setTurn(waiting.revision);
    });
    const timer = window.setTimeout(() => release?.(), DRAW_TURN_MS);
    return () => {
      window.clearTimeout(timer);
      cancel();
      release?.();
    };
  }, [waiting, queue]);

  const settle = useCallback(
    (settled: string, status: "ready" | "failed") => {
      setLayers((current) => {
        const index = current.findIndex((layer) => layer.revision === settled);
        if (index < 0) return current;
        const marked = current.map((layer) =>
          layer.revision === settled ? { ...layer, status } : layer,
        );
        // A drawn cover replaces every older one under it.
        return status === "ready" ? marked.slice(index) : marked;
      });
    },
    [],
  );

  const contentUrl = context?.contentUrl;
  const ready = layers.some((layer) => layer.status === "ready");
  const latest = layers.at(-1);
  const broken =
    still === null &&
    !ready &&
    ((failed && layers.length === 0) || latest?.status === "failed");
  const state =
    still !== null
      ? "placeholder"
      : ready
        ? "drawn"
        : broken
          ? "failed"
          : "loading";

  return (
    <div
      ref={ref}
      className="relative size-full overflow-hidden"
      data-cover-state={state}
    >
      {still !== null ? <Still {...still} /> : null}
      {broken ? <Still icon={ImageOff} label="No preview" /> : null}
      {state === "loading" ? (
        <div
          aria-hidden="true"
          className="absolute inset-3 rounded-md bg-foreground/[0.04] motion-safe:animate-pulse"
        />
      ) : null}
      {still === null
        ? layers.map((layer) =>
            layer.status === "ready" ||
            (layer.status === "drawing" && layer.revision === turn) ? (
              <ArtboardThumbnail
                key={layer.revision}
                className="absolute inset-0"
                source={layer.data}
                assetUrl={assetResolver(layer.data, row.fileName, contentUrl)}
                onSettled={(status) => settle(layer.revision, status)}
              />
            ) : null,
          )
        : null}
    </div>
  );
}
