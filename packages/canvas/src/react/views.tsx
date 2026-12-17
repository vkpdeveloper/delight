import {
  type CSSProperties,
  createElement,
  memo,
  type ReactNode,
  useCallback,
  useMemo,
  useSyncExternalStore,
} from "react";
import type { CanvasEngine } from "../engine";
import type { ArtboardReveal } from "../reveal";
import { safeAttrs, safeStyle, safeTag, VOID_TAGS } from "../sanitize";
import type { CanvasStore } from "../store";
import type { CanvasNode, NodeId } from "../types";
import {
  ArtboardContext,
  type ArtboardScope,
  type RenderInstance,
  useArtboardScope,
} from "./context";

function noSubscription(): () => void {
  return () => {};
}

function useNode(store: CanvasStore, id: NodeId): CanvasNode | undefined {
  const subscribe = useCallback(
    (listener: () => void) => store.subscribeNode(id, listener),
    [store, id],
  );
  const read = useCallback(() => store.getNode(id), [store, id]);
  return useSyncExternalStore(subscribe, read, read);
}

/**
 * Re-renders a parent when more of its children are revealed. The number
 * only changes while the artboard is mounting, so a finished artboard never
 * re-renders from here.
 */
function useRevealRevision(reveal: ArtboardReveal | null, id: NodeId): number {
  const subscribe = useCallback(
    (listener: () => void) =>
      reveal ? reveal.subscribe(id, listener) : noSubscription(),
    [reveal, id],
  );
  const read = useCallback(
    () => (reveal ? reveal.revision(id) : -1),
    [reveal, id],
  );
  return useSyncExternalStore(subscribe, read, read);
}

function visibleChildren(
  node: CanvasNode,
  reveal: ArtboardReveal | null,
): readonly NodeId[] {
  if (!reveal || reveal.complete) return node.children;
  return node.children.filter(reveal.isRevealed);
}

function nodeStyle(node: CanvasNode): CSSProperties | undefined {
  const style = safeStyle(node.style) as CSSProperties | undefined;
  if (!node.hidden) return style;
  return { ...style, display: "none" };
}

/**
 * One node of an artboard as real HTML. Each node subscribes to its own
 * record, so a change to one node re-renders that node only.
 */
export const NodeView = memo(function NodeView({ id }: { id: NodeId }) {
  const { engine, reveal, renderInstance } = useArtboardScope();
  const node = useNode(engine.store, id);
  useRevealRevision(reveal, id);
  const ref = useCallback(
    (el: HTMLElement | SVGElement | null) => {
      if (el) return engine.registerNode(id, el);
      return undefined;
    },
    [engine, id],
  );
  if (!node) return null;

  const tag = safeTag(node.tag);
  const props: Record<string, unknown> = {
    ...safeAttrs(node),
    ref,
    "data-node-id": id,
    className: node.className || undefined,
    style: nodeStyle(node),
  };
  if (VOID_TAGS.has(tag)) return createElement(tag, props);

  let content: ReactNode = visibleChildren(node, reveal).map((child) => (
    <NodeView key={child} id={child} />
  ));
  if (node.kind === "instance" && renderInstance) {
    const rendered = renderInstance(node);
    if (rendered !== undefined) content = rendered;
  }
  if (node.kind === "text" && node.text) {
    content =
      node.children.length > 0 ? (
        <>
          {node.text}
          {content}
        </>
      ) : (
        node.text
      );
  }
  return createElement(tag, props, content);
});

function useMode(engine: CanvasEngine) {
  return useSyncExternalStore(
    engine.subscribeMode,
    engine.getMode,
    engine.getMode,
  );
}

/**
 * An artboard placed on the page. It mounts hidden; the engine shows it once
 * its content is in, over the picture it drew while the artboard was away.
 */
export const ArtboardView = memo(function ArtboardView({
  id,
  engine,
  renderInstance,
}: {
  id: NodeId;
  engine: CanvasEngine;
  renderInstance: RenderInstance | undefined;
}) {
  const node = useNode(engine.store, id);
  const mode = useMode(engine);
  // The reveal belongs to this mount: the artboard's key changes on every
  // mount, so it is read once.
  const reveal = useMemo(() => engine.getReveal(id), [engine, id]);
  useRevealRevision(reveal, id);
  const scope = useMemo<ArtboardScope>(
    () => ({ engine, reveal, renderInstance }),
    [engine, reveal, renderInstance],
  );
  const ref = useCallback(
    (el: HTMLDivElement | null) => {
      if (el) return engine.registerArtboard(id, el);
      return undefined;
    },
    [engine, id],
  );
  if (!node?.frame) return null;

  const frame = node.frame;
  const style: CSSProperties = {
    ...(safeStyle(node.style) as CSSProperties | undefined),
    position: "absolute",
    left: frame.x,
    top: frame.y,
    width: frame.width,
    height: frame.height,
  };
  if (node.hidden) style.display = "none";
  return (
    <ArtboardContext.Provider value={scope}>
      <div
        ref={ref}
        className={
          node.className ? `dl-artboard ${node.className}` : "dl-artboard"
        }
        data-artboard-id={id}
        style={style}
        data-name={node.name}
        inert={mode === "edit"}
      >
        {visibleChildren(node, reveal).map((child) => (
          <NodeView key={child} id={child} />
        ))}
      </div>
    </ArtboardContext.Provider>
  );
});
