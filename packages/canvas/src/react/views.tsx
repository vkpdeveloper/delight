import {
  type CSSProperties,
  createElement,
  memo,
  type ReactNode,
  useCallback,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import type { CanvasEngine } from "../engine";
import type { ArtboardReveal } from "../reveal";
import { safeAttrs, safeStyle, safeTag, VOID_TAGS } from "../sanitize";
import type { CanvasStore } from "../store";
import type { CanvasNode, NodeId } from "../types";
import {
  ArtboardContext,
  type ArtboardScope,
  InstanceRootContext,
  type RenderInstance,
  useArtboardScope,
} from "./context";

/** Tags the browser lets hold a shadow root. */
const SHADOW_HOSTS = new Set([
  "article",
  "aside",
  "blockquote",
  "div",
  "footer",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "main",
  "nav",
  "p",
  "section",
  "span",
]);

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
  const register = useCallback(
    (el: HTMLElement | SVGElement) => engine.registerNode(id, el),
    [engine, id],
  );
  const ref = useCallback(
    (el: HTMLElement | SVGElement | null) => (el ? register(el) : undefined),
    [register],
  );
  if (!node) return null;

  const tag = safeTag(node.tag);
  const props: Record<string, unknown> = {
    ...safeAttrs(node),
    "data-node-id": id,
    className: node.className || undefined,
    style: nodeStyle(node),
  };
  if (node.slot) props.slot = node.slot;
  if (VOID_TAGS.has(tag)) return createElement(tag, { ...props, ref });

  let content: ReactNode = visibleChildren(node, reveal).map((child) => (
    <NodeView key={child} id={child} />
  ));
  if (node.kind === "instance" && renderInstance) {
    const drawing = renderInstance(node);
    if (drawing !== undefined) {
      if (!SHADOW_HOSTS.has(tag)) {
        // An element that can't hold a shadow root, such as a button,
        // shows the drawing in place of its children.
        content = drawing;
      } else {
        return (
          <InstanceView
            tag={tag}
            props={props}
            register={register}
            drawing={drawing}
          >
            {content}
          </InstanceView>
        );
      }
    }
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
  return createElement(tag, { ...props, ref }, content);
});

/** The shadow root an element holds, attaching one the first time. */
function shadowRootOf(el: HTMLElement): ShadowRoot | null {
  if (el.shadowRoot) return el.shadowRoot;
  try {
    return el.attachShadow({ mode: "open" });
  } catch {
    return null;
  }
}

/**
 * A linked instance drawn by the host: the host's drawing goes into the
 * element's own shadow root, and the instance's children stay in the light
 * tree as canvas layers, slotted into the drawing. The element is still the
 * layer the canvas measures, selects and moves.
 */
function InstanceView({
  tag,
  props,
  register,
  drawing,
  children,
}: {
  tag: string;
  props: Record<string, unknown>;
  register: (el: HTMLElement) => () => void;
  drawing: ReactNode;
  children: ReactNode;
}) {
  // `false` when the element can't hold a shadow root: the children then
  // draw as plain layers.
  const [root, setRoot] = useState<ShadowRoot | null | false>(null);
  const ref = useCallback(
    (el: HTMLElement | null) => {
      if (!el) return undefined;
      const unregister = register(el);
      setRoot(shadowRootOf(el) ?? false);
      return unregister;
    },
    [register],
  );
  return createElement(
    tag,
    { ...props, ref },
    children,
    root
      ? createPortal(
          <InstanceRootContext.Provider value={root}>
            {drawing}
          </InstanceRootContext.Provider>,
          root,
        )
      : null,
  );
}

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
