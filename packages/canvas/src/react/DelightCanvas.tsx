import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { Camera } from "../camera";
import {
  CanvasEngine,
  type CanvasEngineOptions,
  type MotionPreference,
} from "../engine";
import type { LodConfig } from "../lod";
import type { CanvasStore } from "../store";
import type {
  AgentPresence,
  CanvasCommit,
  CanvasIntent,
  CanvasMode,
  Insets,
  NodeId,
} from "../types";
import { EngineContext, type RenderInstance } from "./context";
import { CANVAS_CSS } from "./styles";
import { ArtboardView } from "./views";

export interface DelightCanvasProps {
  /** The page to show. Give a store, or an engine made with one. */
  store?: CanvasStore;
  /** An engine the host made itself, to call it from outside. */
  engine?: CanvasEngine;
  mode?: CanvasMode;
  /** Space taken by floating panels, so fitting and revealing avoid them. */
  insets?: Partial<Insets>;
  lod?: Partial<LodConfig>;
  motion?: MotionPreference;
  /** The person's own edits, already applied, with ops to undo them. */
  onCommit?: (commit: CanvasCommit) => void;
  onIntent?: (intent: CanvasIntent) => void;
  onSelectionChange?: (ids: readonly NodeId[]) => void;
  createId?: () => NodeId;
  /** A controlled selection. Leave it out to let the canvas keep its own. */
  selection?: readonly NodeId[];
  /** Agents on this page, with what they're working on. */
  agents?: readonly AgentPresence[];
  renderInstance?: RenderInstance;
  /** Where the camera starts. Defaults to fitting the page. */
  initialCamera?: "fit" | Camera;
  onReady?: (engine: CanvasEngine) => void;
  className?: string;
  style?: CSSProperties;
  /** Accessible name of the canvas. */
  label?: string;
  /**
   * Host UI over the canvas in screen space, such as a follow pill. Pointer
   * and key input on it doesn't reach the canvas.
   */
  children?: ReactNode;
}

function engineOptions(
  props: DelightCanvasProps,
): Omit<CanvasEngineOptions, "store"> {
  return {
    mode: props.mode,
    insets: props.insets,
    lod: props.lod,
    motion: props.motion,
    onCommit: props.onCommit,
    onIntent: props.onIntent,
    onSelectionChange: props.onSelectionChange,
    createId: props.createId,
  };
}

function createEngine(props: DelightCanvasProps): CanvasEngine {
  if (props.engine) return props.engine;
  if (!props.store) {
    throw new Error("DelightCanvas needs a store or an engine.");
  }
  return new CanvasEngine({ store: props.store, ...engineOptions(props) });
}

/**
 * The Delight canvas. Pan and zoom never re-render React: the engine moves
 * one transform per frame. Artboards near the viewport are real HTML; the
 * rest are pictures or plain bounds drawn on a canvas underneath.
 */
export function DelightCanvas(props: DelightCanvasProps): ReactNode {
  const [engine] = useState(() => createEngine(props));
  const owned = props.engine === undefined;

  const rootRef = useRef<HTMLDivElement>(null);
  const overviewRef = useRef<HTMLCanvasElement>(null);
  const worldRef = useRef<HTMLDivElement>(null);
  const flightRef = useRef<HTMLDivElement>(null);
  const chromeRef = useRef<HTMLCanvasElement>(null);
  const cursorsRef = useRef<HTMLDivElement>(null);
  const tagsRef = useRef<HTMLDivElement>(null);
  const liveRef = useRef<HTMLDivElement>(null);
  const attachedOnce = useRef(false);
  const initialCamera = useRef(props.initialCamera ?? "fit");
  const onReady = useRef(props.onReady);
  onReady.current = props.onReady;

  // Latest callbacks and settings, every render.
  useLayoutEffect(() => {
    engine.setOptions(engineOptions(props));
  });

  useLayoutEffect(() => {
    const root = rootRef.current;
    const overview = overviewRef.current;
    const world = worldRef.current;
    const flight = flightRef.current;
    const chrome = chromeRef.current;
    const cursors = cursorsRef.current;
    const tags = tagsRef.current;
    const live = liveRef.current;
    if (!root || !overview || !world || !flight || !chrome) return;
    if (!cursors || !tags || !live) return;
    // Set here rather than in JSX: the canvas is a keyboard surface.
    root.tabIndex = 0;
    root.dataset.mode = engine.mode;
    const first = !attachedOnce.current;
    attachedOnce.current = true;
    engine.attach(
      { root, overview, chrome, world, flight, cursors, tags, live },
      first ? initialCamera.current : undefined,
    );
    if (first) onReady.current?.(engine);
    return () => {
      if (owned) engine.destroy();
      else engine.detach();
    };
  }, [engine, owned]);

  const selection = props.selection;
  useEffect(() => {
    if (selection) engine.setSelection(selection, { announce: false });
  }, [engine, selection]);

  const agents = props.agents;
  useEffect(() => {
    if (agents) engine.setAgents(agents);
  }, [engine, agents]);

  const entries = useSyncExternalStore(
    engine.subscribeDetail,
    engine.getDetail,
    engine.getDetail,
  );

  return (
    <EngineContext.Provider value={engine}>
      <style href="delight-canvas" precedence="default">
        {CANVAS_CSS}
      </style>
      <div
        ref={rootRef}
        className={
          props.className ? `dl-canvas ${props.className}` : "dl-canvas"
        }
        style={props.style}
        role="application"
        aria-roledescription="canvas"
        aria-label={props.label ?? "Canvas"}
      >
        {/* Painted surfaces have no fallback content, so assistive tech skips
            them; the live region below announces selection changes. */}
        <canvas ref={overviewRef} className="dl-canvas-surface" />
        <div ref={worldRef} className="dl-world">
          {entries.map((entry) => (
            <ArtboardView
              key={entry.key}
              id={entry.id}
              engine={engine}
              renderInstance={props.renderInstance}
            />
          ))}
        </div>
        <div ref={flightRef} className="dl-flight" aria-hidden="true" />
        <canvas ref={chromeRef} className="dl-canvas-surface" />
        <div ref={tagsRef} className="dl-layer" />
        <div ref={cursorsRef} className="dl-layer" aria-hidden="true" />
        <div ref={liveRef} className="dl-visually-hidden" aria-live="polite" />
        {props.children ? (
          <div className="dl-overlay" data-canvas-ui="">
            {props.children}
          </div>
        ) : null}
      </div>
    </EngineContext.Provider>
  );
}
