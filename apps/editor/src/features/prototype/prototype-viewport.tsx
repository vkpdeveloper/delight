// The prototype viewport: the screen that shows and the overlays on top,
// each drawn by the artboard renderer as working UI, with the transitions a
// prototype names. It listens inside each screen's frame for what people do
// and hands it to the player, so the design runs as its interactions say.
//
// The viewport owns no chrome. A preview places it and adds its own
// controls (Back, Restart, flows), so a new Preview can reuse it as it is.

import type {
  Interaction,
  NodeId,
  Transition,
  TriggerKind,
} from "@delight/protocol";
import {
  AnimatePresence,
  type Transition as Motion,
  motion,
} from "motion/react";
import {
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ArtboardRenderer } from "@/features/preview/artboard-renderer";
import { FOCUSABLE } from "@/features/preview/components";
import { useReducedMotion } from "@/features/preview/motion";
import {
  createPreviewState,
  type PreviewStateStore,
} from "@/features/preview/state";
import type {
  AssetUrlResolver,
  ModeChoice,
  TailwindSourceLoader,
} from "@/features/preview/types";
import { cn } from "@/lib/utils";
import {
  AT_REST,
  choreography,
  easingCurve,
  hotspotIds,
  interactionsFor,
  matchesShortcut,
  type Pose,
  patchNodes,
} from "./model";
import {
  currentVisit,
  isCovered,
  type OverlayVisit,
  type PlayerChange,
  type Rect,
  type ScreenVisit,
  showingVisit,
  showingVisits,
  type Undo,
} from "./player";
import { smartAnimate } from "./smart-animate";
import type { PrototypePlayer, PrototypeSource } from "./use-prototype-player";

export interface PrototypeViewportProps {
  player: PrototypePlayer;
  source: PrototypeSource;
  /** CSS pixels the screens are laid out at. */
  width: number;
  /**
   * The viewport's height. Taller screens scroll inside it, and overlays
   * place themselves within it. Defaults to the showing screen's height.
   */
  height?: number;
  /** Draws the viewport smaller to fit; layout keeps `width`. */
  scale?: number;
  /** Preview mode overrides, on top of each screen's own modes. */
  modes: ModeChoice;
  assetUrl?: AssetUrlResolver;
  loadTailwind?: TailwindSourceLoader;
  /** Overrides the editor's reduced-motion preference. */
  reducedMotion?: boolean;
  /** Outlines every hotspot all the time, not only after a missed click. */
  showHotspots?: boolean;
  /**
   * How screens scroll: `touch` like a phone (no scrollbar taking width, a
   * thin indicator only while scrolling), `browser` with the browser's own
   * scrollbar, `quiet` with the editor's faint one.
   */
  scrolling?: Scrolling;
  /** Room each screen can scroll into past its end, as a device's safe area. */
  safeBottom?: number;
  /**
   * Also hears keys pressed anywhere in the window, outside a field, menu
   * or dialog, the way a full-window preview takes the keyboard.
   */
  windowKeys?: boolean;
  /**
   * A key the prototype did not use: no `keyDown` interaction matched it
   * and no overlay closed. A preview takes its own shortcuts from here.
   */
  onUnhandledKey?: (event: KeyboardEvent) => void;
  className?: string;
}

/** Menus, lists and dialogs of the editor's own. */
const POPUP =
  '[role="menu"],[role="listbox"],[role="dialog"]:not([data-prototype-overlay])';

/**
 * Whether one of them is open on screen. A closed select can keep its list
 * in the page, so only one that still takes up room counts.
 */
function popupOpen(doc: Document): boolean {
  for (const element of doc.querySelectorAll(POPUP)) {
    if (
      element.hasAttribute("hidden") ||
      element.hasAttribute("data-closed") ||
      element.hasAttribute("data-ending-style")
    ) {
      continue;
    }
    if (element.getClientRects().length > 0) return true;
    // Layout-free test runs have no boxes; an open popup says so itself.
    if (element.hasAttribute("data-open")) return true;
  }
  return false;
}

/** How long hotspots stay marked after a click that hit none. */
const FLASH_MS = 500;

/** How long a notice (a link to a missing screen, say) stays up. */
const NOTICE_MS = 2600;

/** Styles a prototype adds to each screen's document. */
const PROTOTYPE_CSS = `[data-prototype-hotspot] { cursor: pointer; }
[data-prototype-hotspot]:focus-visible { outline: 2px solid #1D4CF8; outline-offset: -2px; }
html[data-prototype-flash] [data-prototype-hotspot] { outline: 2px solid rgb(29 76 248 / 0.85); outline-offset: -2px; background-color: rgb(29 76 248 / 0.1); }
html[data-prototype-hints] [data-prototype-hotspot] { outline: 1.5px solid rgb(29 76 248 / 0.7); outline-offset: -1.5px; background-color: rgb(29 76 248 / 0.06); }
`;

function prototypeStyle(doc: Document): void {
  if (doc.head.querySelector("style[data-delight-prototype]")) return;
  const style = doc.createElement("style");
  style.setAttribute("data-delight-prototype", "");
  style.textContent = PROTOTYPE_CSS;
  doc.head.append(style);
}

/** A DOM node, from any frame's realm. */
function isDomNode(value: unknown): value is globalThis.Node {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as globalThis.Node).nodeType === "number"
  );
}

/** The layers under an event target, innermost first. */
function layerChain(target: EventTarget | null): { id: NodeId; el: Element }[] {
  const chain: { id: NodeId; el: Element }[] = [];
  if (!isDomNode(target)) return chain;
  let element: Element | null =
    target.nodeType === 1 ? (target as Element) : target.parentElement;
  while (element) {
    const layer: Element | null = element.closest("[data-node-id]");
    if (!layer) break;
    const id = layer.getAttribute("data-node-id");
    if (id) chain.push({ id, el: layer });
    element = layer.parentElement;
  }
  return chain;
}

function isEditable(target: EventTarget | null): boolean {
  if (!isDomNode(target) || target.nodeType !== 1) return false;
  const element = target as HTMLElement;
  const tag = element.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    element.isContentEditable
  );
}

function motionFor(
  transition: Transition | undefined,
  reduced: boolean,
): Motion {
  if (!transition || reduced) return { duration: 0 };
  const seconds = transition.durationMs / 1000;
  if (transition.easing === "spring") {
    return { type: "spring", duration: seconds, bounce: 0 };
  }
  return { duration: seconds, ease: easingCurve(transition.easing) };
}

function poseStyle(pose: Pose) {
  return {
    x: `${pose.x * 100}%`,
    y: `${pose.y * 100}%`,
    opacity: pose.opacity,
  };
}

interface Motionless {
  pose: Pose;
  transition: Motion;
  zIndex: number;
}

/** Where a screen starts or ends in a screen change, and on which layer. */
function screenMotion(
  change: PlayerChange,
  key: number,
  role: "enter" | "exit",
  reduced: boolean,
): Motionless {
  const still = { pose: AT_REST, transition: { duration: 0 }, zIndex: 1 };
  if (change.kind !== "screen" || !change.transition) {
    // Overlays and in-screen changes leave the screen where it is; a
    // screen change without a transition is instant.
    return still;
  }
  const transition = change.transition;
  const timing = motionFor(transition, reduced);
  if (reduced) return { ...still, transition: timing };
  if (transition.animation === "smart") {
    // Smart animate moves the new screen's own layers; the screens stay.
    return {
      pose: AT_REST,
      transition: timing,
      zIndex: role === "enter" ? 2 : 1,
    };
  }
  const steps = choreography(transition);
  const entering = change.to === key;
  if (!change.reverse) {
    if (role === "enter" && entering) {
      return {
        pose: steps.enterFrom,
        transition: timing,
        zIndex: steps.enterOnTop ? 2 : 1,
      };
    }
    return {
      pose: steps.exitTo,
      transition: timing,
      zIndex: steps.enterOnTop ? 1 : 2,
    };
  }
  // Back: the arrival played backwards.
  if (role === "enter" && entering) {
    return {
      pose: steps.exitTo,
      transition: timing,
      zIndex: steps.enterOnTop ? 1 : 2,
    };
  }
  return {
    pose: steps.enterFrom,
    transition: timing,
    zIndex: steps.enterOnTop ? 2 : 1,
  };
}

/** Where an overlay starts and ends: its own transition's way in. */
function overlayPose(
  overlay: OverlayVisit,
  transition: Transition | undefined,
): Pose {
  if (!transition) return AT_REST;
  const pose = choreography(transition).enterFrom;
  const edge = overlay.position !== "center" && overlay.position !== "anchor";
  // A dialog or menu that moves in also fades, so it never shows half cut.
  return edge || (pose.x === 0 && pose.y === 0)
    ? pose
    : { ...pose, opacity: 0 };
}

interface Placement {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Where an overlay sits in a viewport of `width` × `height`. */
export function placeOverlay(
  overlay: Pick<OverlayVisit, "position" | "anchor">,
  size: { width: number; height: number },
  viewport: { width: number; height: number },
): Placement {
  const width = Math.min(size.width, viewport.width);
  const height = Math.min(size.height, viewport.height);
  switch (overlay.position) {
    case "top":
      return { left: 0, top: 0, width: viewport.width, height };
    case "bottom":
      return {
        left: 0,
        top: viewport.height - height,
        width: viewport.width,
        height,
      };
    case "left":
      return { left: 0, top: 0, width, height: viewport.height };
    case "right":
      return {
        left: viewport.width - width,
        top: 0,
        width,
        height: viewport.height,
      };
    case "anchor": {
      const anchor = overlay.anchor;
      if (!anchor) {
        return {
          left: (viewport.width - width) / 2,
          top: (viewport.height - height) / 2,
          width,
          height,
        };
      }
      const gap = 4;
      const left = Math.max(0, Math.min(anchor.x, viewport.width - width));
      let top = anchor.y + anchor.height + gap;
      if (top + height > viewport.height && anchor.y - gap - height >= 0) {
        top = anchor.y - gap - height;
      }
      top = Math.max(0, Math.min(top, viewport.height - height));
      return { left, top, width, height };
    }
    default:
      return {
        left: (viewport.width - width) / 2,
        top: Math.max(0, (viewport.height - height) / 2),
        width,
        height,
      };
  }
}

/** What each screen's listeners call. Kept in a ref, so it is always fresh. */
interface Handlers {
  /** Runs a layer's interactions for a trigger; whether any ran. */
  fire(
    visitKey: number,
    nodeId: NodeId,
    kind: TriggerKind,
    element: Element | null,
  ): boolean;
  /** Takes back what a `while` trigger did. */
  release(visitKey: number, nodeId: NodeId, kind: TriggerKind): void;
  /** A click on a screen under an overlay. */
  outside(visitKey: number): void;
  keyDown(event: KeyboardEvent): void;
  flash(visitKey: number): void;
  covered(visitKey: number): boolean;
}

/** The latest change, for screens leaving under AnimatePresence. */
interface Custom {
  change: PlayerChange;
  reduced: boolean;
}

export function PrototypeViewport({
  player,
  source,
  width,
  height,
  scale = 1,
  modes,
  assetUrl,
  loadTailwind,
  reducedMotion,
  showHotspots = false,
  scrolling = "quiet",
  safeBottom = 0,
  windowKeys = false,
  onUnhandledKey,
  className,
}: PrototypeViewportProps) {
  const prefersReduced = useReducedMotion();
  const reduced = reducedMotion ?? prefersReduced;
  const { state } = player;
  const current = currentVisit(state);
  const currentArtboard = source.artboard(current.artboardId);
  const viewportHeight = Math.max(1, height ?? currentArtboard?.height ?? 800);
  const rootRef = useRef<HTMLElement>(null);
  const docs = useRef(new Map<number, Document>());
  const scrollers = useRef(new Map<number, HTMLDivElement>());
  const whileUndos = useRef(new Map<string, Undo[]>());
  const stores = useRef(new Map<number, PreviewStateStore>());
  const unhandledRef = useRef(onUnhandledKey);
  unhandledRef.current = onUnhandledKey;

  // One interactive state store per visit, so Back brings back what was
  // typed and ticked; stores for visits that are gone are dropped.
  const storeFor = useCallback((key: number) => {
    let store = stores.current.get(key);
    if (!store) {
      store = createPreviewState();
      stores.current.set(key, store);
    }
    return store;
  }, []);
  useEffect(() => {
    const alive = new Set<number>([
      ...state.history.map((visit) => visit.key),
      ...state.overlays.map((visit) => visit.key),
    ]);
    for (const key of stores.current.keys()) {
      if (!alive.has(key)) stores.current.delete(key);
    }
  }, [state]);

  const anchorOf = useCallback(
    (visitKey: number, element: Element | null): Rect | undefined => {
      const root = rootRef.current;
      const frame = docs.current.get(visitKey)?.defaultView?.frameElement;
      if (!element || !root || !frame) return undefined;
      const rootBox = root.getBoundingClientRect();
      // Whatever scales the viewport, its own or a preview's around it, the
      // drawn width over the laid-out width is the scale.
      const s =
        root.offsetWidth > 0 ? rootBox.width / root.offsetWidth || 1 : 1;
      const frameBox = frame.getBoundingClientRect();
      const box = element.getBoundingClientRect();
      return {
        x: (frameBox.left - rootBox.left) / s + box.left,
        y: (frameBox.top - rootBox.top) / s + box.top,
        width: box.width,
        height: box.height,
      };
    },
    [],
  );

  const scrollToNode = useCallback(
    (visitKey: number, nodeId: NodeId) => {
      if (!/^[A-Za-z0-9_]+$/.test(nodeId)) return;
      const doc = docs.current.get(visitKey);
      const element = doc?.querySelector(`[data-node-id="${nodeId}"]`);
      const scroller = scrollers.current.get(visitKey);
      if (!element || !scroller) return;
      const top = element.getBoundingClientRect().top - 16;
      scroller.scrollTo({
        top: Math.max(0, top),
        behavior: reduced ? "auto" : "smooth",
      });
    },
    [reduced],
  );

  const [flashing, setFlashing] = useState<number | null>(null);
  useEffect(() => {
    if (flashing === null) return;
    const doc = docs.current.get(flashing);
    doc?.documentElement.setAttribute("data-prototype-flash", "");
    const timer = window.setTimeout(() => {
      doc?.documentElement.removeAttribute("data-prototype-flash");
      setFlashing(null);
    }, FLASH_MS);
    return () => {
      window.clearTimeout(timer);
      doc?.documentElement.removeAttribute("data-prototype-flash");
    };
  }, [flashing]);

  // Hints: every hotspot outlined, in every screen and overlay that shows.
  useEffect(() => {
    for (const doc of docs.current.values()) {
      if (showHotspots) {
        doc.documentElement.setAttribute("data-prototype-hints", "");
      } else doc.documentElement.removeAttribute("data-prototype-hints");
    }
  });

  // A full-window preview hears keys pressed outside the screens too.
  useEffect(() => {
    if (!windowKeys) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      // A menu or list that is open, even one that has only just opened and
      // hasn't taken focus yet, owns its keys: Escape closes it, not Preview.
      if (popupOpen(document)) return;
      const target = event.target;
      if (target instanceof Element) {
        if (
          target.closest(
            '[role="menu"],[role="listbox"],[role="dialog"]:not([data-prototype-overlay]),input,textarea,select,[contenteditable="true"],[data-ending-style]',
          )
        ) {
          return;
        }
        // A focused button or link keeps Enter and Space for itself.
        if (
          (event.key === "Enter" || event.key === " ") &&
          target.closest("button,a[href],[role='button']")
        ) {
          return;
        }
      }
      handlers.current?.keyDown(event);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [windowKeys]);

  const runInteraction = useCallback(
    (
      visitKey: number,
      nodeId: NodeId,
      interaction: Interaction,
      element: Element | null,
    ): Undo | undefined => {
      const result = player.run(interaction.action, {
        nodeId,
        visitKey,
        anchor: anchorOf(visitKey, element),
      });
      if (result.url) {
        window.open(result.url, "_blank", "noopener,noreferrer");
      }
      if (result.scrollTo) {
        scrollToNode(result.scrollTo.visitKey, result.scrollTo.nodeId);
      }
      return result.undo;
    },
    [player, anchorOf, scrollToNode],
  );

  const handlers = useRef<Handlers | null>(null);
  handlers.current = {
    fire(visitKey, nodeId, kind, element) {
      const state = player.getState();
      if (!showingVisit(state, visitKey)) return false;
      const node = source.node(nodeId);
      if (!node) return false;
      const list = interactionsFor(node, kind);
      if (list.length === 0) return false;
      const holding = kind === "whileHovering" || kind === "whilePressing";
      const key = `${visitKey}|${nodeId}|${kind}`;
      if (holding && whileUndos.current.has(key)) return true;
      const undos: Undo[] = [];
      for (const interaction of list) {
        const undo = runInteraction(visitKey, nodeId, interaction, element);
        if (undo) undos.push(undo);
      }
      if (holding) whileUndos.current.set(key, undos);
      return true;
    },
    release(visitKey, nodeId, kind) {
      const key = `${visitKey}|${nodeId}|${kind}`;
      const undos = whileUndos.current.get(key);
      if (!undos) return;
      whileUndos.current.delete(key);
      for (const undo of [...undos].reverse()) player.undo(undo);
    },
    outside(visitKey) {
      const state = player.getState();
      const top = state.overlays[state.overlays.length - 1];
      if (top && top.key !== visitKey && top.closeOnOutsideClick) {
        player.closeOverlay();
      }
    },
    keyDown(event) {
      if (event.defaultPrevented) return;
      const state = player.getState();
      const typing =
        isEditable(event.target) &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        event.key !== "Escape";
      // Only the top screen hears keys: an open overlay holds the keyboard,
      // the way a modal dialog does.
      const top = showingVisits(state).at(-1);
      if (!typing && top) {
        for (const node of source.nodes(top.artboardId) ?? []) {
          for (const interaction of interactionsFor(node, "keyDown")) {
            const trigger = interaction.trigger;
            if (
              trigger.kind === "keyDown" &&
              matchesShortcut(trigger.shortcut, event)
            ) {
              event.preventDefault();
              for (const each of interactionsFor(node, "keyDown")) {
                if (
                  each.trigger.kind === "keyDown" &&
                  each.trigger.shortcut === trigger.shortcut
                ) {
                  runInteraction(top.key, node.id, each, null);
                }
              }
              return;
            }
          }
        }
      }
      if (event.key === "Escape" && state.overlays.length > 0) {
        event.preventDefault();
        player.closeOverlay();
        return;
      }
      if (!typing) unhandledRef.current?.(event);
    },
    flash(visitKey) {
      setFlashing(visitKey);
    },
    covered(visitKey) {
      return isCovered(player.getState(), visitKey);
    },
  };

  // Screens that wait a while before moving on: timers start when a visit
  // shows (and its layers have arrived) and stop when it goes. A timer that
  // ends while an overlay covers its screen waits until the overlay closes,
  // so a splash never moves on under a dialog people are reading.
  const timers = useRef(new Map<number, number[]>());
  const waiting = useRef(
    new Map<number, { nodeId: NodeId; interaction: Interaction }[]>(),
  );
  useEffect(() => {
    const showing = showingVisits(state);
    const keys = new Set(showing.map((visit) => visit.key));
    for (const [key, list] of timers.current) {
      if (keys.has(key)) continue;
      for (const timer of list) window.clearTimeout(timer);
      timers.current.delete(key);
      waiting.current.delete(key);
    }
    for (const [key, list] of waiting.current) {
      if (isCovered(state, key)) continue;
      waiting.current.delete(key);
      for (const { nodeId, interaction } of list) {
        runInteraction(key, nodeId, interaction, null);
      }
    }
    for (const visit of showing) {
      if (timers.current.has(visit.key)) continue;
      const nodes = source.nodes(visit.artboardId);
      if (!nodes) continue;
      const list: number[] = [];
      for (const node of nodes) {
        for (const interaction of interactionsFor(node, "afterDelay")) {
          if (interaction.trigger.kind !== "afterDelay") continue;
          list.push(
            window.setTimeout(() => {
              const now = player.getState();
              if (!showingVisit(now, visit.key)) return;
              if (isCovered(now, visit.key)) {
                const list = waiting.current.get(visit.key) ?? [];
                list.push({ nodeId: node.id, interaction });
                waiting.current.set(visit.key, list);
                return;
              }
              runInteraction(visit.key, node.id, interaction, null);
            }, interaction.trigger.delayMs),
          );
        }
      }
      timers.current.set(visit.key, list);
    }
  });
  useEffect(() => {
    const all = timers.current;
    return () => {
      for (const list of all.values()) {
        for (const timer of list) window.clearTimeout(timer);
      }
      all.clear();
    };
  }, []);

  // A `while` trigger whose visit went away is over.
  useEffect(() => {
    for (const key of [...whileUndos.current.keys()]) {
      const visitKey = Number(key.split("|")[0]);
      if (!showingVisit(state, visitKey)) whileUndos.current.delete(key);
    }
  }, [state]);

  const registerDoc = useCallback((key: number, doc: Document | null) => {
    if (doc) docs.current.set(key, doc);
    else docs.current.delete(key);
  }, []);
  const registerScroller = useCallback(
    (key: number, element: HTMLDivElement | null) => {
      if (element) scrollers.current.set(key, element);
      else scrollers.current.delete(key);
    },
    [],
  );

  // A notice goes away on its own.
  const notice = state.notice;
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => player.dismissNotice(), NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [notice, player]);

  const custom: Custom = { change: state.change, reduced };
  const viewport = { width, height: viewportHeight };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    // Keys pressed in a screen's frame arrive through that frame's own
    // listener; these are keys pressed on the viewport itself.
    if (windowKeys || event.target !== event.currentTarget) return;
    handlers.current?.keyDown(event.nativeEvent);
  };

  return (
    <section
      ref={rootRef}
      aria-roledescription="prototype"
      aria-label={`Prototype: ${currentArtboard?.name ?? "screen"}`}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      data-prototype-viewport=""
      className={cn("relative overflow-hidden outline-none", className)}
      style={{ width: width * scale, height: viewportHeight * scale }}
    >
      <div
        className="absolute top-0 left-0 overflow-hidden"
        style={{
          width,
          height: viewportHeight,
          transform: scale === 1 ? undefined : `scale(${scale})`,
          transformOrigin: "0 0",
        }}
      >
        <AnimatePresence initial={false} custom={custom}>
          <ScreenLayer
            key={current.key}
            visit={current}
            source={source}
            width={width}
            modes={modes}
            assetUrl={assetUrl}
            loadTailwind={loadTailwind}
            store={storeFor(current.key)}
            custom={custom}
            handlers={handlers}
            docs={docs}
            registerDoc={registerDoc}
            registerScroller={registerScroller}
            scrolling={scrolling}
            safeBottom={safeBottom}
          />
        </AnimatePresence>
        <AnimatePresence custom={custom}>
          {state.overlays.map((overlay, index) => (
            <OverlayLayer
              key={overlay.key}
              overlay={overlay}
              depth={index}
              source={source}
              viewport={viewport}
              modes={modes}
              assetUrl={assetUrl}
              loadTailwind={loadTailwind}
              store={storeFor(overlay.key)}
              custom={custom}
              handlers={handlers}
              registerDoc={registerDoc}
              registerScroller={registerScroller}
              scrolling={scrolling}
              safeBottom={safeBottom}
            />
          ))}
        </AnimatePresence>
      </div>
      <div
        role="status"
        aria-live="polite"
        className="pointer-events-none absolute inset-x-0 bottom-3 z-50 flex justify-center px-3"
      >
        {notice ? (
          <span
            data-prototype-notice=""
            className="rounded-full bg-foreground px-3 py-1 text-background text-xs shadow-md"
          >
            {notice}
          </span>
        ) : null}
      </div>
    </section>
  );
}

interface LayerCommon {
  source: PrototypeSource;
  modes: ModeChoice;
  assetUrl?: AssetUrlResolver;
  loadTailwind?: TailwindSourceLoader;
  store: PreviewStateStore;
  custom: Custom;
  handlers: { current: Handlers | null };
  registerDoc: (key: number, doc: Document | null) => void;
  registerScroller: (key: number, element: HTMLDivElement | null) => void;
  scrolling: Scrolling;
  safeBottom: number;
}

/** Listens inside one screen's frame and passes what people do on. */
function useScreenListeners(
  doc: Document | null,
  visitKey: number,
  handlers: { current: Handlers | null },
) {
  useEffect(() => {
    if (!doc) return;
    prototypeStyle(doc);
    const pressed = new Set<NodeId>();
    const covered = () => handlers.current?.covered(visitKey) ?? false;

    const onClick = (event: Event) => {
      const current = handlers.current;
      if (!current) return;
      if (covered()) {
        current.outside(visitKey);
        return;
      }
      for (const { id, el } of layerChain(event.target)) {
        if (current.fire(visitKey, id, "click", el)) return;
      }
      const target = event.target;
      const onControl =
        isDomNode(target) &&
        target.nodeType === 1 &&
        (target as Element).closest(`${FOCUSABLE}, label`) !== null;
      if (!onControl) current.flash(visitKey);
    };
    const onKeyDown = (event: Event) => {
      const current = handlers.current;
      if (!current) return;
      const key = event as KeyboardEvent;
      const target = key.target;
      if (
        (key.key === "Enter" || key.key === " ") &&
        isDomNode(target) &&
        target.nodeType === 1 &&
        (target as Element).matches('[data-prototype-hotspot][role="button"]')
      ) {
        const id = (target as Element).getAttribute("data-node-id");
        if (id && !covered()) {
          key.preventDefault();
          current.fire(visitKey, id, "click", target as Element);
          return;
        }
      }
      current.keyDown(key);
    };
    const onOver = (event: Event) => {
      const current = handlers.current;
      if (!current || covered()) return;
      const related = (event as PointerEvent).relatedTarget;
      for (const { id, el } of layerChain(event.target)) {
        if (isDomNode(related) && el.contains(related)) continue;
        current.fire(visitKey, id, "pointerEnter", el);
        current.fire(visitKey, id, "whileHovering", el);
      }
    };
    const onOut = (event: Event) => {
      const current = handlers.current;
      if (!current) return;
      const related = (event as PointerEvent).relatedTarget;
      for (const { id, el } of layerChain(event.target)) {
        if (isDomNode(related) && el.contains(related)) continue;
        current.release(visitKey, id, "whileHovering");
        if (!covered()) current.fire(visitKey, id, "pointerLeave", el);
      }
    };
    const onDown = (event: Event) => {
      const current = handlers.current;
      if (!current || covered()) return;
      for (const { id, el } of layerChain(event.target)) {
        if (current.fire(visitKey, id, "whilePressing", el)) pressed.add(id);
      }
    };
    const onUp = () => {
      const current = handlers.current;
      for (const id of pressed) current?.release(visitKey, id, "whilePressing");
      pressed.clear();
    };

    doc.addEventListener("click", onClick);
    doc.addEventListener("keydown", onKeyDown);
    doc.addEventListener("pointerover", onOver);
    doc.addEventListener("pointerout", onOut);
    doc.addEventListener("pointerdown", onDown);
    doc.addEventListener("pointerup", onUp);
    doc.addEventListener("pointercancel", onUp);
    return () => {
      doc.removeEventListener("click", onClick);
      doc.removeEventListener("keydown", onKeyDown);
      doc.removeEventListener("pointerover", onOver);
      doc.removeEventListener("pointerout", onOut);
      doc.removeEventListener("pointerdown", onDown);
      doc.removeEventListener("pointerup", onUp);
      doc.removeEventListener("pointercancel", onUp);
      onUp();
    };
  }, [doc, visitKey, handlers]);
}

/** One screen's layers as the visit shows them, and its hotspots. */
function useScreen(source: PrototypeSource, visit: ScreenVisit) {
  const artboard = source.artboard(visit.artboardId);
  const nodes = source.nodes(visit.artboardId);
  const library = source.library;
  const patched = useMemo(
    () => (nodes ? patchNodes(nodes, visit.state, library) : undefined),
    [nodes, visit.state, library],
  );
  const hotspots = useMemo(
    () => (nodes ? hotspotIds(nodes) : undefined),
    [nodes],
  );
  const previewSource = useMemo(
    () =>
      artboard && patched ? { artboard, nodes: patched, library } : undefined,
    [artboard, patched, library],
  );
  return { artboard, previewSource, hotspots };
}

function Quiet({ children }: { children: ReactNode }) {
  return (
    <div className="grid size-full min-h-24 place-items-center bg-background text-muted-foreground text-xs">
      {children}
    </div>
  );
}

interface ScreenLayerProps extends LayerCommon {
  visit: ScreenVisit;
  width: number;
  docs: { current: Map<number, Document> };
}

/** The showing screen, moving in and out with its transition. */
function ScreenLayer({
  visit,
  source,
  width,
  modes,
  assetUrl,
  loadTailwind,
  store,
  custom,
  handlers,
  docs,
  registerDoc,
  registerScroller,
  scrolling,
  safeBottom,
}: ScreenLayerProps) {
  const { artboard, previewSource, hotspots } = useScreen(source, visit);
  const [doc, setDoc] = useState<Document | null>(null);
  const [gutter, setGutter] = useState(0);
  const onDocument = useCallback(
    (next: Document | null) => {
      setDoc(next);
      registerDoc(visit.key, next);
    },
    [registerDoc, visit.key],
  );
  useScreenListeners(doc, visit.key, handlers);

  // Smart animate runs once the new screen has drawn.
  const change = custom.change;
  const smart =
    change.kind === "screen" &&
    change.to === visit.key &&
    change.transition?.animation === "smart" &&
    !custom.reduced
      ? { from: change.from, transition: change.transition }
      : undefined;
  const smartRan = useRef(false);
  useEffect(() => {
    if (!smart || !doc || smartRan.current || !previewSource) return;
    let frames = 0;
    let handle = 0;
    const tryRun = () => {
      const from = docs.current.get(smart.from);
      const ready = doc.querySelector("[data-artboard-id] [data-node-id]");
      if ((from && ready) || frames > 20) {
        smartRan.current = true;
        if (from && ready) smartAnimate(from, doc, smart.transition);
        return;
      }
      frames += 1;
      handle = window.requestAnimationFrame(tryRun);
    };
    handle = window.requestAnimationFrame(tryRun);
    return () => window.cancelAnimationFrame(handle);
  }, [smart, doc, docs, previewSource]);

  const variants = {
    enter: (value: Custom) => {
      const move = screenMotion(
        value.change,
        visit.key,
        "enter",
        value.reduced,
      );
      return { ...poseStyle(move.pose), zIndex: move.zIndex };
    },
    center: (value: Custom) => {
      const move = screenMotion(
        value.change,
        visit.key,
        "enter",
        value.reduced,
      );
      return {
        ...poseStyle(AT_REST),
        zIndex: move.zIndex,
        transition: { ...move.transition, zIndex: INSTANT },
      };
    },
    exit: (value: Custom) => {
      const move = screenMotion(value.change, visit.key, "exit", value.reduced);
      return {
        ...poseStyle(move.pose),
        zIndex: move.zIndex,
        transition: { ...move.transition, zIndex: INSTANT },
      };
    },
  };

  return (
    <motion.div
      custom={custom}
      variants={variants}
      initial="enter"
      animate="center"
      exit="exit"
      className="absolute inset-0"
      data-prototype-screen={visit.artboardId}
      data-prototype-visit={visit.key}
    >
      <Scroller
        visitKey={visit.key}
        register={registerScroller}
        scrolling={scrolling}
        safeBottom={safeBottom}
        className="absolute inset-0 bg-background"
        onGutter={setGutter}
      >
        {!artboard ? (
          <Quiet>This screen no longer exists.</Quiet>
        ) : !previewSource ? (
          <Quiet>Loading {artboard.name}…</Quiet>
        ) : (
          <ArtboardRenderer
            source={previewSource}
            mode="preview"
            width={Math.max(1, width - gutter)}
            modes={modes}
            selection={NO_SELECTION}
            state={store}
            assetUrl={assetUrl}
            loadTailwind={loadTailwind}
            hotspots={hotspots}
            onDocument={onDocument}
          />
        )}
      </Scroller>
    </motion.div>
  );
}

const NO_SELECTION: readonly NodeId[] = [];

/** Stacking changes at once, never as a tween. */
const INSTANT: Motion = { duration: 0 };

interface OverlayLayerProps extends LayerCommon {
  overlay: OverlayVisit;
  depth: number;
  viewport: { width: number; height: number };
}

/** An overlay with its backdrop, placed and moved as it says. */
function OverlayLayer({
  overlay,
  depth,
  source,
  viewport,
  modes,
  assetUrl,
  loadTailwind,
  store,
  custom,
  handlers,
  registerDoc,
  registerScroller,
  scrolling,
}: OverlayLayerProps) {
  const { artboard, previewSource, hotspots } = useScreen(source, overlay);
  const [doc, setDoc] = useState<Document | null>(null);
  const onDocument = useCallback(
    (next: Document | null) => {
      setDoc(next);
      registerDoc(overlay.key, next);
    },
    [registerDoc, overlay.key],
  );
  useScreenListeners(doc, overlay.key, handlers);

  const size = {
    width: artboard?.width ?? 360,
    height: artboard?.height ?? 240,
  };
  const place = placeOverlay(overlay, size, viewport);
  const edge = overlay.position !== "center" && overlay.position !== "anchor";
  const layoutWidth =
    edge && (overlay.position === "top" || overlay.position === "bottom")
      ? viewport.width
      : place.width;

  const transitionOf = (value: Custom): Transition | undefined => {
    const change = value.change;
    if (change.kind === "openOverlay" && change.key === overlay.key) {
      return change.transition;
    }
    if (change.kind === "closeOverlay" && change.key === overlay.key) {
      return change.transition;
    }
    if (change.kind === "swapOverlay" && change.to === overlay.key) {
      return change.transition;
    }
    return undefined;
  };
  const panelVariants = {
    enter: (value: Custom) =>
      poseStyle(
        value.reduced ? AT_REST : overlayPose(overlay, transitionOf(value)),
      ),
    center: (value: Custom) => ({
      ...poseStyle(AT_REST),
      transition: motionFor(transitionOf(value), value.reduced),
    }),
    exit: (value: Custom) => ({
      ...poseStyle(
        value.reduced ? AT_REST : overlayPose(overlay, transitionOf(value)),
      ),
      transition: motionFor(transitionOf(value), value.reduced),
    }),
  };
  const backdropVariants = {
    enter: { opacity: 0 },
    center: (value: Custom) => ({
      opacity: 1,
      transition: motionFor(transitionOf(value), value.reduced),
    }),
    exit: (value: Custom) => ({
      opacity: 0,
      transition: motionFor(transitionOf(value), value.reduced),
    }),
  };

  const panelStyle: CSSProperties = {
    left: place.left,
    top: place.top,
    width: place.width,
    height: place.height,
    zIndex: 10 + depth * 2 + 1,
  };

  return (
    <>
      <motion.div
        custom={custom}
        variants={backdropVariants}
        initial="enter"
        animate="center"
        exit="exit"
        aria-hidden="true"
        className={cn(
          "absolute inset-0",
          overlay.backdrop ? "bg-black/40" : "bg-transparent",
        )}
        style={{ zIndex: 10 + depth * 2 }}
        onPointerDown={(event) => {
          event.preventDefault();
          if (overlay.closeOnOutsideClick) handlers.current?.outside(-1);
        }}
        data-prototype-backdrop=""
      />
      <motion.div
        custom={custom}
        variants={panelVariants}
        initial="enter"
        animate="center"
        exit="exit"
        role="dialog"
        aria-label={artboard?.name ?? "Overlay"}
        className={cn(
          "absolute overflow-hidden bg-background shadow-lg",
          !edge && "rounded-lg",
        )}
        style={panelStyle}
        data-prototype-screen={overlay.artboardId}
        data-prototype-visit={overlay.key}
        data-prototype-overlay={overlay.position}
      >
        <Scroller
          visitKey={overlay.key}
          register={registerScroller}
          scrolling={scrolling}
          safeBottom={0}
          className="size-full"
        >
          {!artboard ? (
            <Quiet>This screen no longer exists.</Quiet>
          ) : !previewSource ? (
            <Quiet>Loading {artboard.name}…</Quiet>
          ) : (
            <ArtboardRenderer
              source={previewSource}
              mode="preview"
              width={layoutWidth}
              modes={modes}
              selection={NO_SELECTION}
              state={store}
              assetUrl={assetUrl}
              loadTailwind={loadTailwind}
              hotspots={hotspots}
              onDocument={onDocument}
            />
          )}
        </Scroller>
      </motion.div>
    </>
  );
}

// ---- scrolling

export type Scrolling = "quiet" | "touch" | "browser";

const SCROLL_CLASS: Record<Scrolling, string> = {
  quiet: "scrollbar-quiet",
  touch: "scrollbar-none",
  browser: "",
};

/** How long a touch scroll indicator stays after scrolling stops. */
const INDICATOR_MS = 900;

/** A screen's scrolling area, with a device's safe area past its end. */
function Scroller({
  visitKey,
  register,
  scrolling,
  safeBottom,
  className,
  onGutter,
  children,
}: {
  visitKey: number;
  register: (key: number, element: HTMLDivElement | null) => void;
  scrolling: Scrolling;
  safeBottom: number;
  className?: string;
  /** The width a scrollbar takes, so the screen lays out beside it. */
  onGutter?: (width: number) => void;
  children: ReactNode;
}) {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const gutterRef = useRef(onGutter);
  gutterRef.current = onGutter;
  useEffect(() => {
    if (!element || typeof ResizeObserver === "undefined") return;
    // A browser scrollbar that takes room narrows the page, as in a real
    // window; overlay scrollbars and touch scrolling take none.
    const observer = new ResizeObserver(() => read());
    const read = () => {
      // The content growing past the screen is what brings a scrollbar.
      for (const child of element.children) observer.observe(child);
      gutterRef.current?.(
        Math.max(0, element.offsetWidth - element.clientWidth),
      );
    };
    observer.observe(element);
    const added = new MutationObserver(read);
    added.observe(element, { childList: true });
    read();
    return () => {
      observer.disconnect();
      added.disconnect();
    };
  }, [element]);
  const ref = useCallback(
    (next: HTMLDivElement | null) => {
      register(visitKey, next);
      setElement(next);
    },
    [register, visitKey],
  );
  return (
    <>
      <div
        ref={ref}
        data-prototype-scroll={scrolling}
        className={cn(
          "overflow-x-hidden overflow-y-auto overscroll-contain",
          SCROLL_CLASS[scrolling],
          className,
        )}
      >
        {children}
        {safeBottom > 0 ? (
          <div
            aria-hidden="true"
            data-prototype-safe-area=""
            style={{ height: safeBottom }}
          />
        ) : null}
      </div>
      {scrolling === "touch" ? (
        <TouchIndicator target={element} inset={Math.max(3, safeBottom)} />
      ) : null}
    </>
  );
}

/**
 * A phone's scroll indicator: a thin bar over the content's edge that shows
 * while the screen scrolls and fades once it stops. It takes no width.
 */
function TouchIndicator({
  target,
  inset,
}: {
  target: HTMLDivElement | null;
  /** Kept clear at the top and bottom, inside rounded screen corners. */
  inset: number;
}) {
  const [bar, setBar] = useState<{ top: number; height: number } | null>(null);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!target) return;
    let timer = 0;
    const onScroll = () => {
      const { scrollTop, scrollHeight, clientHeight } = target;
      if (scrollHeight <= clientHeight + 1) {
        setShown(false);
        return;
      }
      const track = clientHeight - inset * 2;
      const height = Math.max(32, (track * clientHeight) / scrollHeight);
      const progress = scrollTop / (scrollHeight - clientHeight);
      setBar({ top: inset + progress * (track - height), height });
      setShown(true);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setShown(false), INDICATOR_MS);
    };
    target.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      target.removeEventListener("scroll", onScroll);
      window.clearTimeout(timer);
    };
  }, [target, inset]);
  if (!bar) return null;
  return (
    <span
      aria-hidden="true"
      data-prototype-scroll-indicator={shown ? "shown" : "hidden"}
      className={cn(
        "pointer-events-none absolute right-0.5 z-40 w-[3px] rounded-full bg-black/45 shadow-[inset_0_0_0_0.5px_rgb(255_255_255/0.4)] transition-opacity duration-200 ease-out motion-reduce:transition-none",
        shown ? "opacity-100" : "opacity-0",
      )}
      style={{ top: bar.top, height: bar.height }}
    />
  );
}
