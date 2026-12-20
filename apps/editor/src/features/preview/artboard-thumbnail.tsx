// A small, still picture of a whole artboard: the artboard drawn by the same
// renderer the canvas and preview use, laid out at its own width and scaled
// down to fit a box. It never takes focus, the pointer or the screen
// reader; the control around it carries the name and the action.
//
// Drawing an artboard costs a frame and a Tailwind build, so a page with
// many thumbnails draws them a few at a time through a `DrawQueue`, and only
// once they come near view.

import {
  type CSSProperties,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { cn } from "@/lib/utils";
import { ArtboardRenderer } from "./artboard-renderer";
import { createPreviewState } from "./state";
import { fitArtboard, PAGE_WIDTH } from "./thumbnail-layout";
import type {
  AssetUrlResolver,
  ModeChoice,
  PreviewSource,
  StylesStatus,
  TailwindSourceLoader,
} from "./types";

export interface ArtboardThumbnailProps {
  source: PreviewSource;
  /** Mode overrides on top of the artboard's own, such as the theme. */
  modes?: ModeChoice;
  assetUrl?: AssetUrlResolver;
  loadTailwind?: TailwindSourceLoader;
  /** Called once the drawing's styles are in, or could not load. */
  onSettled?: (status: Exclude<StylesStatus, "loading">) => void;
  className?: string;
  style?: CSSProperties;
}

const NO_MODES: ModeChoice = {};

/**
 * The artboard scaled into the box this element fills. It fades in once its
 * styles are in, so a half-styled drawing never shows.
 */
export function ArtboardThumbnail({
  source,
  modes = NO_MODES,
  assetUrl,
  loadTailwind,
  onSettled,
  className,
  style,
}: ArtboardThumbnailProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ width: 0, height: 0 });
  const [status, setStatus] = useState<StylesStatus>("loading");
  const state = useMemo(() => createPreviewState(), []);

  useLayoutEffect(() => {
    const element = boxRef.current;
    if (!element) return;
    const read = () =>
      setBox((current) =>
        current.width === element.clientWidth &&
        current.height === element.clientHeight
          ? current
          : { width: element.clientWidth, height: element.clientHeight },
      );
    read();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(read);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const settledRef = useRef(onSettled);
  settledRef.current = onSettled;
  useEffect(() => {
    if (status !== "loading") settledRef.current?.(status);
  }, [status]);

  const { artboard } = source;
  const fit = fitArtboard(artboard, box);
  const whole = artboard.width < PAGE_WIDTH;
  return (
    <div
      ref={boxRef}
      aria-hidden="true"
      inert
      data-artboard-thumbnail={artboard.id}
      data-styles={status}
      className={cn(
        "pointer-events-none relative size-full select-none overflow-hidden",
        className,
      )}
      style={style}
    >
      {box.width > 0 ? (
        <div
          className={cn(
            "absolute top-0 left-0 origin-top-left transition-opacity duration-200 motion-reduce:transition-none",
            status === "ready" ? "opacity-100" : "opacity-0",
          )}
          style={{
            width: artboard.width,
            height: artboard.height,
            transform: `translate(${fit.x}px, ${fit.y}px) scale(${fit.scale})`,
          }}
        >
          <ArtboardRenderer
            source={source}
            mode="edit"
            width={artboard.width}
            modes={modes}
            selection={[]}
            state={state}
            assetUrl={assetUrl}
            loadTailwind={loadTailwind}
            onStylesStatus={setStatus}
          />
        </div>
      ) : null}
      {box.width > 0 && whole && status === "ready" ? (
        // The edge of an artboard shown whole, drawn at screen size so it
        // stays a crisp hairline whatever the scale.
        <div
          className="absolute rounded-[2px] inset-ring inset-ring-border"
          style={{
            left: fit.x,
            top: fit.y,
            width: artboard.width * fit.scale,
            height: artboard.height * fit.scale,
          }}
        />
      ) : null}
    </div>
  );
}
