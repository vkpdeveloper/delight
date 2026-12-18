// The live canvas in the shell's canvas slot: the project's current page,
// agents' cursors and activity tags over it, edits out as writes, and
// Preview drawn from the same data.

import {
  type CanvasCommit,
  type CanvasEngine,
  type CanvasNode,
  DelightCanvas,
} from "@delight/canvas";
import {
  type ArtboardId,
  newArtboardId,
  newNodeId,
  type Op,
  type PropValue,
} from "@delight/protocol";
import {
  type PointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { LiveAttributionOverlay } from "@/features/attribution/live";
import {
  ArtboardActivityLayer,
  type Box,
  type CanvasTransform,
  CursorLayer,
} from "@/features/presence";
import { PreviewStage } from "@/features/preview";
import type {
  CanvasController,
  CanvasInsets,
  CanvasSlotProps,
  EditorTool,
} from "@/shell/canvas-contract";
import { useEditor } from "@/shell/context";
import { canvasCommitToWrite } from "./canvas-edits";
import { useLiveSession, useLiveVersion } from "./context";

const NO_AGENTS: never[] = [];

function px(value: number): PropValue {
  return { kind: "number", value: Math.round(value), unit: "px" };
}

/** A placeholder for a linked component, until components draw on the canvas. */
function InstanceBox({ name }: { name: string }): ReactNode {
  return (
    <span
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        minHeight: 24,
        padding: "4px 8px",
        border: "1px dashed rgb(127 127 127 / 0.5)",
        borderRadius: 6,
        font: "500 12px/1.2 var(--font-sans, system-ui)",
        color: "rgb(127 127 127)",
      }}
    >
      {name}
    </span>
  );
}

/** What a creation tool makes where the person clicks. */
function creationOps(
  tool: EditorTool,
  pageId: string,
  point: { x: number; y: number },
  artboard: { id: ArtboardId; x: number; y: number } | null,
): { ops: Op[]; select: string; label: string } | null {
  if (tool === "artboard" || !artboard) {
    if (tool !== "artboard") return null;
    const id = newArtboardId();
    return {
      ops: [
        {
          op: "createArtboard",
          id,
          pageId,
          name: "Artboard",
          x: Math.round(point.x),
          y: Math.round(point.y),
          width: 1280,
          height: 800,
          modes: {},
        },
      ],
      select: id,
      label: "Add artboard",
    };
  }
  const x = point.x - artboard.x;
  const y = point.y - artboard.y;
  const id = newNodeId();
  const base: Record<string, PropValue> = {
    position: { kind: "string", value: "absolute" },
    x: px(x),
    y: px(y),
  };
  let node: Extract<Op, { op: "insertNodes" }>["nodes"][number];
  let label: string;
  switch (tool) {
    case "text":
      label = "Add text";
      node = {
        id,
        kind: "text",
        name: "Text",
        props: {
          ...base,
          content: { kind: "string", value: "Text" },
          fontSize: px(16),
          widthMode: { kind: "string", value: "hug" },
        },
      };
      break;
    case "frame":
      label = "Add frame";
      node = {
        id,
        kind: "frame",
        name: "Frame",
        props: {
          ...base,
          width: px(240),
          height: px(160),
          fill: { kind: "color", value: "#ffffff" },
          stroke: { kind: "color", value: "#d4d4d8" },
          strokeWidth: px(1),
        },
      };
      break;
    case "rectangle":
    case "ellipse":
    case "line":
      label = `Add ${tool}`;
      node = {
        id,
        kind: "shape",
        name:
          tool === "rectangle"
            ? "Rectangle"
            : tool === "ellipse"
              ? "Ellipse"
              : "Line",
        props: {
          ...base,
          shapeType: { kind: "string", value: tool },
          width: px(tool === "line" ? 160 : 120),
          height: px(tool === "line" ? 2 : 120),
          fill: {
            kind: "color",
            value: tool === "line" ? "#18181b" : "#e4e4e7",
          },
        },
      };
      break;
    default:
      return null;
  }
  return {
    ops: [
      {
        op: "insertNodes",
        parent: { artboardId: artboard.id },
        position: { kind: "end" },
        nodes: [node],
      },
    ],
    select: id,
    label,
  };
}

export function LiveCanvasSlot(props: CanvasSlotProps) {
  const session = useLiveSession();
  const [engine, setEngine] = useState<CanvasEngine | null>(null);
  const latest = useRef(props);
  latest.current = props;
  const applyingSelection = useRef(false);
  const version = useLiveVersion(session);

  // The page comes first, so the canvas mounts with it loaded.
  useLayoutEffect(() => {
    session.setPage(props.pageId);
  }, [session, props.pageId]);

  // Tool and mode.
  useEffect(() => {
    engine?.setTool(props.tool === "pan" ? "pan" : "select");
  }, [engine, props.tool]);

  // Selection from the shell (layers, links, search) shows on the canvas,
  // and again once the layers it names arrive.
  const selection = props.selection;
  useEffect(() => {
    if (!engine) return;
    const apply = () => {
      const current = latest.current.selection;
      const known = current.filter((id) => engine.store.has(id));
      applyingSelection.current = true;
      try {
        engine.setSelection(known, { announce: false });
      } finally {
        applyingSelection.current = false;
      }
    };
    apply();
    if (selection.every((id) => engine.store.has(id))) return;
    return engine.store.onChange(apply);
  }, [engine, selection]);

  const onSelectionChange = useCallback((ids: readonly string[]) => {
    if (applyingSelection.current) return;
    const current = latest.current.selection;
    if (
      ids.length === current.length &&
      ids.every((id, i) => id === current[i])
    ) {
      return;
    }
    latest.current.onSelectionChange([...ids]);
  }, []);

  const onCommit = useCallback(
    (commit: CanvasCommit) => {
      const pageId = latest.current.pageId;
      const view = session.view();
      const write = canvasCommitToWrite(commit, {
        store: session.canvasStore,
        pageId,
        artboard: (id) => view.artboards.get(id),
        node: (id) => session.findNode(id, view),
      });
      if (write.ops.length === 0) {
        // Nothing the runtime can take (a layer in flow, say): put it back.
        session.flushCanvas();
        return;
      }
      session.write(write.ops, write.label, write.provisional);
    },
    [session],
  );

  // Zoom and the controller the shell drives.
  useEffect(() => {
    if (!engine) return;
    const report = () => latest.current.onZoomChange(engine.getCamera().zoom);
    report();
    return engine.subscribeCamera(report);
  }, [engine]);

  const onReady = useCallback((next: CanvasEngine) => {
    setEngine(next);
    const controller: CanvasController = {
      zoomIn: () => next.zoomIn(),
      zoomOut: () => next.zoomOut(),
      zoomTo: (zoom) => next.zoomTo(zoom),
      fitPage: () => next.fitPage(),
      fitSelection: () => next.fitSelection(),
      reveal: (nodeId) => {
        const run = () => next.scrollIntoView([nodeId]);
        if (next.store.has(nodeId)) run();
        else {
          const stop = next.store.onChange(() => {
            if (!next.store.has(nodeId)) return;
            stop();
            requestAnimationFrame(run);
          });
          setTimeout(stop, 8000);
        }
      },
    };
    latest.current.onReady(controller);
  }, []);

  useEffect(() => () => latest.current.onReady(null), []);

  // Follow: keep the followed agent's target in view.
  const follow = props.followActorId;
  useEffect(() => {
    if (!engine || !follow) return;
    let lastKey = "";
    const sync = () => {
      const entry = session.presence.get(follow);
      if (!entry || entry.leaving) return;
      const cursor = entry.state.cursor;
      const target =
        cursor?.kind === "node"
          ? cursor.nodeId
          : (cursor?.artboardId ?? entry.state.artboardId);
      if (!target) return;
      const key = `${target}`;
      if (key === lastKey || !engine.store.has(target)) return;
      lastKey = key;
      engine.scrollIntoView([target]);
    };
    sync();
    return session.presence.subscribe(sync);
  }, [engine, follow, session]);

  // Presence overlay: canvas-space boxes and the camera transform.
  const camera = useSyncExternalStore(
    engine ? engine.subscribeCamera : noopSubscribe,
    engine ? engine.getCamera : defaultCamera,
    engine ? engine.getCamera : defaultCamera,
  );
  const transform = useMemo<CanvasTransform>(
    () => ({ x: camera.x, y: camera.y, scale: camera.zoom }),
    [camera],
  );
  const resolveNodeBox = useCallback(
    (_artboardId: string, nodeId: string): Box | undefined =>
      engine?.measure(nodeId) ?? engine?.locate(nodeId) ?? undefined,
    [engine],
  );
  const resolveArtboardBox = useCallback(
    (artboardId: string): Box | undefined =>
      engine?.displayFrame(artboardId) ?? undefined,
    [engine],
  );

  // Creation tools: a click places a new artboard or layer.
  const onPointerDownCapture = (event: PointerEvent<HTMLDivElement>) => {
    const current = latest.current;
    const tool = current.tool;
    if (tool === "select" || tool === "pan" || !engine) {
      if (
        event.target instanceof Element &&
        !event.target.closest("[data-presence-ui]")
      ) {
        current.onUserNavigate();
      }
      return;
    }
    if (current.mode !== "edit" || event.button !== 0) return;
    const viewportPoint = engine.clientToViewport(event.clientX, event.clientY);
    const point = engine.screenToPage(viewportPoint);
    const artboardId = engine.artboardAt(point);
    const frame = artboardId ? engine.store.getFrame(artboardId) : undefined;
    const plan = creationOps(
      tool,
      current.pageId,
      point,
      artboardId && frame ? { id: artboardId, x: frame.x, y: frame.y } : null,
    );
    if (!plan) return;
    event.preventDefault();
    event.stopPropagation();
    session.write(plan.ops, plan.label);
    current.onToolChange("select");
    current.onSelectionChange([plan.select]);
  };

  const renderInstance = useCallback(
    (node: CanvasNode) => <InstanceBox name={node.name} />,
    [],
  );

  const preview = props.mode === "preview";
  const view = session.view();
  void version;

  return (
    <div
      className="absolute inset-0"
      onPointerDownCapture={onPointerDownCapture}
      onWheelCapture={() => latest.current.onUserNavigate()}
      data-live-canvas=""
      data-page-id={props.pageId}
    >
      <DelightCanvas
        store={session.canvasStore}
        mode={props.presenting ? "preview" : "edit"}
        insets={props.insets}
        motion={props.agentMotion ? "auto" : "reduced"}
        onCommit={onCommit}
        onSelectionChange={onSelectionChange}
        createId={newNodeId}
        agents={NO_AGENTS}
        renderInstance={renderInstance}
        onReady={onReady}
        label="Design canvas"
        style={{ position: "absolute", inset: 0 }}
      >
        {engine ? (
          <div
            data-presence-ui=""
            style={{ position: "absolute", inset: 0, pointerEvents: "none" }}
          >
            <ArtboardActivityLayer
              store={session.presence}
              resolveArtboardBox={resolveArtboardBox}
              transform={transform}
              pageId={props.pageId}
              selfActorId={session.selfActorId}
              onActivateActor={(actorId) => followFromCanvas(actorId)}
            />
            <CursorLayer
              store={session.presence}
              resolveNodeBox={resolveNodeBox}
              resolveArtboardBox={resolveArtboardBox}
              transform={transform}
              pageId={props.pageId}
              selfActorId={session.selfActorId}
              reducedMotion={props.agentMotion ? undefined : true}
              onActivateActor={(actorId) => followFromCanvas(actorId)}
            />
            <LiveAttributionOverlay
              pageId={props.pageId}
              resolveNodeBox={resolveNodeBox}
              transform={transform}
              reducedMotion={props.agentMotion ? undefined : true}
            />
          </div>
        ) : null}
      </DelightCanvas>
      {preview ? (
        <LivePreview
          pageId={props.pageId}
          selection={props.selection}
          onSelectionChange={props.onSelectionChange}
          artboards={session.artboardsOnPage(props.pageId, view)}
          insets={props.insets}
        />
      ) : null}
    </div>
  );
}

/** Following from a cursor or tag goes through the shell's own action. */
function followFromCanvas(actorId: string): void {
  window.dispatchEvent(
    new CustomEvent("delight:follow", { detail: { actorId } }),
  );
}

function noopSubscribe(): () => void {
  return () => {};
}

function defaultCamera() {
  return DEFAULT_CAMERA;
}

const DEFAULT_CAMERA = { x: 0, y: 0, zoom: 1 };

/** Preview: the artboard in focus, drawn as working UI. */
function LivePreview({
  pageId,
  selection,
  onSelectionChange,
  artboards,
  insets,
}: {
  pageId: string;
  selection: readonly string[];
  onSelectionChange: (ids: string[]) => void;
  artboards: readonly { id: ArtboardId }[];
  insets: CanvasInsets;
}) {
  const session = useLiveSession();
  const { actions } = useEditor();
  // Clear of the shell's bars and sheet, and scrollable for tall artboards.
  const frame = {
    paddingTop: insets.top,
    paddingRight: insets.right,
    paddingBottom: insets.bottom,
    paddingLeft: insets.left,
  };
  const view = session.view();
  const focusId = useMemo(() => {
    for (const id of selection) {
      if (view.artboards.has(id)) return id;
      for (const [artboardId, nodes] of view.nodes) {
        if (nodes.has(id)) return artboardId;
      }
    }
    return artboards[0]?.id;
  }, [selection, view, artboards]);
  const artboard = focusId ? view.artboards.get(focusId) : undefined;
  const nodes = focusId ? view.nodes.get(focusId) : undefined;
  const source = useMemo(
    () =>
      artboard
        ? {
            artboard,
            nodes: nodes ? [...nodes.values()] : [],
            library: view.library,
          }
        : null,
    [artboard, nodes, view.library],
  );
  if (!source) {
    return (
      <div
        className="absolute inset-0 grid place-items-center bg-background text-sm text-muted-foreground"
        style={frame}
      >
        This page has no artboards to preview.
      </div>
    );
  }
  return (
    <div
      className="absolute inset-0 overflow-x-hidden overflow-y-auto bg-background"
      style={frame}
      data-page-id={pageId}
    >
      <PreviewStage
        source={source}
        mode="preview"
        onModeChange={(mode) => {
          if (mode === "edit") actions.setMode("edit");
        }}
        selection={selection}
        onSelectionChange={onSelectionChange}
        className="h-full"
      />
    </div>
  );
}
