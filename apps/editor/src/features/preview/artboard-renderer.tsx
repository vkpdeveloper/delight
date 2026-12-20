import type { NodeId } from "@delight/protocol";
import {
  type CSSProperties,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { cn } from "@/lib/utils";
import { frameStyle, PreviewFrame } from "./frame";
import { RenderNode } from "./render";
import { RenderContext, type RenderEnvironment } from "./render-context";
import { PreviewStateContext, type PreviewStateStore } from "./state";
import {
  collectClasses,
  loadBundledTailwind,
  tailwindCompiler,
} from "./tailwind";
import { effectiveModes, tailwindThemeCss, tokenCss } from "./tokens";
import { buildTree } from "./tree";
import type {
  AssetUrlResolver,
  ModeChoice,
  PreviewSource,
  StageMode,
  StylesStatus,
  TailwindSourceLoader,
} from "./types";

/** Iris, the editor's selection color. */
export const SELECTION_COLOR = "#1D4CF8";

/** Events edit mode keeps from reaching the design. */
const BLOCKED_EVENTS = [
  "click",
  "dblclick",
  "auxclick",
  "contextmenu",
  "mousedown",
  "mouseup",
  "pointerup",
  "keydown",
  "keyup",
  "keypress",
  "beforeinput",
  "input",
  "change",
  "submit",
  "dragstart",
] as const;

export interface ArtboardRendererProps {
  source: PreviewSource;
  mode: StageMode;
  /** CSS pixels the artboard is laid out at; the saved width is unchanged. */
  width: number;
  /** Mode overrides on top of the artboard's own modes. */
  modes: ModeChoice;
  selection: readonly NodeId[];
  /** Edit mode: a node was picked, or the empty artboard (null). */
  onSelect?: (nodeId: NodeId | null, additive: boolean) => void;
  /** The interactive state of the current preview session. */
  state: PreviewStateStore;
  /** Changing it remounts the design, dropping any element state. */
  sessionKey?: string;
  assetUrl?: AssetUrlResolver;
  loadTailwind?: TailwindSourceLoader;
  selectionColor?: string;
  onStylesStatus?: (status: StylesStatus) => void;
  /** Layers a prototype responds to, marked in Preview. */
  hotspots?: ReadonlySet<NodeId>;
  /**
   * Receives the frame's document once it is ready, and null when it goes,
   * so a prototype player can listen to what people do inside it.
   */
  onDocument?: (doc: Document | null) => void;
  className?: string;
  style?: CSSProperties;
}

function safeColor(color: string): string {
  return /^#[0-9a-fA-F]{3,8}$/.test(color) ? color : SELECTION_COLOR;
}

/**
 * Draws one artboard as real elements inside a sandboxed frame. In edit mode
 * the pointer selects nodes and nothing in the design reacts; in preview mode
 * the design runs: fields take input, dialogs open and focus moves the way
 * the exported UI's will.
 */
export function ArtboardRenderer({
  source,
  mode,
  width,
  modes,
  selection,
  onSelect,
  state,
  sessionKey,
  assetUrl,
  loadTailwind = loadBundledTailwind,
  selectionColor = SELECTION_COLOR,
  onStylesStatus,
  hotspots,
  onDocument,
  className,
  style,
}: ArtboardRendererProps) {
  return (
    <PreviewFrame
      title={`${source.artboard.name} ${mode === "preview" ? "preview" : "design"}`}
      width={width}
      height={source.artboard.height}
      focusable={mode === "preview"}
      className={cn("block border-0 bg-transparent", className)}
      style={style}
    >
      {(doc) => (
        <FrameContent
          doc={doc}
          source={source}
          mode={mode}
          modes={modes}
          selection={selection}
          onSelect={onSelect}
          state={state}
          sessionKey={sessionKey}
          assetUrl={assetUrl}
          loadTailwind={loadTailwind}
          selectionColor={safeColor(selectionColor)}
          onStylesStatus={onStylesStatus}
          hotspots={hotspots}
          onDocument={onDocument}
        />
      )}
    </PreviewFrame>
  );
}

interface FrameContentProps
  extends Omit<ArtboardRendererProps, "width" | "className" | "style"> {
  doc: Document;
  loadTailwind: TailwindSourceLoader;
  selectionColor: string;
}

function FrameContent({
  doc,
  source,
  mode,
  modes,
  selection,
  onSelect,
  state,
  sessionKey,
  assetUrl,
  loadTailwind,
  selectionColor,
  onStylesStatus,
  hotspots,
  onDocument,
}: FrameContentProps) {
  const { artboard, nodes, library } = source;
  const tree = useMemo(() => buildTree(nodes), [nodes]);
  const chosenModes = useMemo(
    () => effectiveModes(library, artboard.modes, modes),
    [library, artboard.modes, modes],
  );
  const selected = useMemo(() => new Set(selection), [selection]);
  const environment = useMemo<RenderEnvironment>(
    () => ({
      library,
      modes: chosenModes,
      mode,
      selection: selected,
      assetUrl,
      hotspots,
    }),
    [library, chosenModes, mode, selected, assetUrl, hotspots],
  );

  // Hands the document to whoever plays a prototype in it.
  const documentRef = useRef(onDocument);
  documentRef.current = onDocument;
  useEffect(() => {
    documentRef.current?.(doc);
    return () => documentRef.current?.(null);
  }, [doc]);
  const themeCss = useMemo(() => tailwindThemeCss(library), [library]);

  // Project tokens, in the modes being shown.
  useLayoutEffect(() => {
    frameStyle(doc, "tokens").textContent = tokenCss(library, chosenModes);
  }, [doc, library, chosenModes]);

  // The editor's own marks: the selection outline in edit mode only.
  useLayoutEffect(() => {
    frameStyle(doc, "chrome").textContent =
      mode === "edit"
        ? `[data-delight-selected] { outline: 2px solid ${selectionColor}; outline-offset: 1px; }\n* { cursor: default !important; }\n`
        : "";
  }, [doc, mode, selectionColor]);

  // Tailwind CSS for exactly the classes in the document, rebuilt as it changes.
  const statusRef = useRef(onStylesStatus);
  statusRef.current = onStylesStatus;
  useEffect(() => {
    let cancelled = false;
    let scheduled = false;
    let observer: MutationObserver | undefined;
    const style = frameStyle(doc, "tailwind");
    statusRef.current?.("loading");
    tailwindCompiler(loadTailwind, themeCss).then(
      (compiler) => {
        if (cancelled) return;
        const rebuild = () => {
          scheduled = false;
          if (cancelled) return;
          const css = compiler.build(collectClasses(doc.body));
          if (style.textContent !== css) style.textContent = css;
        };
        rebuild();
        statusRef.current?.("ready");
        const View = doc.defaultView?.MutationObserver ?? MutationObserver;
        observer = new View(() => {
          if (scheduled) return;
          scheduled = true;
          queueMicrotask(rebuild);
        });
        observer.observe(doc.body, {
          subtree: true,
          childList: true,
          attributes: true,
          attributeFilter: ["class"],
        });
      },
      () => {
        if (!cancelled) statusRef.current?.("failed");
      },
    );
    return () => {
      cancelled = true;
      observer?.disconnect();
    };
  }, [doc, loadTailwind, themeCss]);

  // Edit mode: the pointer selects and nothing in the design reacts.
  const selectRef = useRef(onSelect);
  selectRef.current = onSelect;
  useEffect(() => {
    if (mode !== "edit") return;
    const onPointerDown = (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
      const target = event.target as Element | null;
      const hit = target?.closest?.("[data-node-id]");
      const id = hit?.getAttribute("data-node-id") ?? null;
      const additive = (event as MouseEvent).shiftKey === true;
      selectRef.current?.(id, additive);
    };
    const block = (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
    };
    const blur = (event: Event) => {
      const target = event.target as HTMLElement | null;
      target?.blur?.();
    };
    doc.addEventListener("pointerdown", onPointerDown, true);
    for (const type of BLOCKED_EVENTS) doc.addEventListener(type, block, true);
    doc.addEventListener("focusin", blur, true);
    const active = doc.activeElement as HTMLElement | null;
    if (active && active !== doc.body) active.blur?.();
    return () => {
      doc.removeEventListener("pointerdown", onPointerDown, true);
      for (const type of BLOCKED_EVENTS) {
        doc.removeEventListener(type, block, true);
      }
      doc.removeEventListener("focusin", blur, true);
    };
  }, [doc, mode]);

  // Forms never navigate the preview, in either mode.
  useEffect(() => {
    const onSubmit = (event: Event) => event.preventDefault();
    doc.addEventListener("submit", onSubmit);
    return () => doc.removeEventListener("submit", onSubmit);
  }, [doc]);

  // Edit mode keeps the first selected node in view inside the frame only,
  // so the editor's camera never moves.
  useEffect(() => {
    const id = selection[0];
    if (mode !== "edit" || !id || !/^[A-Za-z0-9_]+$/.test(id)) return;
    const first = doc.querySelector(`[data-node-id="${id}"]`);
    const scroller = doc.scrollingElement;
    const view = doc.defaultView;
    if (!first || !scroller || !view) return;
    const rect = first.getBoundingClientRect();
    const margin = 16;
    let delta = 0;
    if (rect.top < 0) delta = rect.top - margin;
    else if (rect.bottom > view.innerHeight) {
      delta = Math.min(
        rect.top - margin,
        rect.bottom - view.innerHeight + margin,
      );
    }
    if (delta !== 0) scroller.scrollTop += delta;
  }, [doc, mode, selection]);

  return (
    <RenderContext.Provider value={environment}>
      <PreviewStateContext.Provider value={state}>
        <div
          key={sessionKey}
          data-artboard-id={artboard.id}
          className="relative w-full font-sans antialiased"
          style={{
            minHeight: artboard.height,
            background: "var(--background, #ffffff)",
            color: "var(--foreground, #0a0a0a)",
          }}
        >
          {tree.map((item) => (
            <RenderNode key={item.node.id} item={item} />
          ))}
        </div>
      </PreviewStateContext.Provider>
    </RenderContext.Provider>
  );
}
