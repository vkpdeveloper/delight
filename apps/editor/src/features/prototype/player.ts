// The prototype player's state machine: which screen shows, which overlays
// sit on top, what each screen visit has changed, and the change the view
// should animate next. Pure functions over plain data, so every rule here
// is tested without a browser.
//
// A visit is one stay on a screen. Its in-screen state (shown and hidden
// layers, set and toggled values) belongs to the visit, so going forward to
// a screen starts it fresh and going back brings the earlier visit back as
// it was, the way a browser's back button does.

import {
  type Action,
  type ArtboardId,
  isAllowedUrl,
  type Library,
  type Node,
  type NodeId,
  type OverlayPosition,
  type ScalarValue,
  type Transition,
} from "@delight/protocol";
import {
  currentValue,
  defaultBackdrop,
  defaultOverlayTransition,
  EMPTY_SCREEN_STATE,
  type ScreenState,
  toggledValue,
} from "./model";

/** A rectangle in the player's viewport, in CSS pixels. */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** One stay on a screen. */
export interface ScreenVisit {
  /** Unique within a player session, for keys and timers. */
  key: number;
  artboardId: ArtboardId;
  state: ScreenState;
  /** How the visit arrived, played in reverse when it leaves by Back. */
  arrival?: Transition;
}

/** A screen shown on top of the current one. */
export interface OverlayVisit extends ScreenVisit {
  position: OverlayPosition;
  backdrop: boolean;
  closeOnOutsideClick: boolean;
  /** For `anchor`: the box of the layer that opened it. */
  anchor?: Rect;
}

/** The change the view animates next. */
export type PlayerChange =
  | { kind: "start" }
  | {
      kind: "screen";
      from: number;
      to: number;
      transition?: Transition;
      /** Play `transition` backwards: Back undoing an arrival. */
      reverse: boolean;
    }
  | { kind: "openOverlay"; key: number; transition?: Transition }
  | {
      kind: "closeOverlay";
      key: number;
      transition?: Transition;
      reverse: boolean;
    }
  | { kind: "swapOverlay"; from: number; to: number; transition?: Transition }
  | { kind: "state"; key: number };

export interface PlayerState {
  /** The screen Restart goes back to. */
  start: ArtboardId;
  /** Visits in order; the last one is showing. Never empty. */
  history: readonly ScreenVisit[];
  /** Overlays from the bottom up. */
  overlays: readonly OverlayVisit[];
  nextKey: number;
  change: PlayerChange;
  /** A short note for people, such as a link to a missing screen. */
  notice?: string;
}

/** What actions need to know about the project. */
export interface PlayerContext {
  library: Library;
  /** Whether a screen exists. */
  hasScreen(id: ArtboardId): boolean;
  /** A layer, from any screen the player knows. */
  node(id: NodeId): Node | undefined;
}

/** Where an interaction ran from. */
export interface RunFrom {
  /** The layer the interaction is on. */
  nodeId: NodeId;
  /** The visit that layer showed in. */
  visitKey: number;
  /** The layer's box, for overlays anchored to it. */
  anchor?: Rect;
}

/** How to take back what a `whileHovering` or `whilePressing` did. */
export type Undo =
  | {
      kind: "visible";
      visitKey: number;
      nodeId: NodeId;
      before: boolean | undefined;
    }
  | {
      kind: "value";
      visitKey: number;
      nodeId: NodeId;
      name: string;
      before: ScalarValue | undefined;
    }
  | { kind: "overlay"; key: number }
  | { kind: "back"; key: number };

export interface RunResult {
  state: PlayerState;
  undo?: Undo;
  /** An address to open in a new tab. */
  url?: string;
  /** A layer to scroll into view, in the visit that shows it. */
  scrollTo?: { visitKey: number; nodeId: NodeId };
}

export const MISSING_SCREEN =
  "This link goes to a screen that no longer exists.";
export const MISSING_LAYER =
  "This interaction names a layer that no longer exists.";

/** A player at the start of a screen. */
export function startPlayer(start: ArtboardId): PlayerState {
  return {
    start,
    history: [{ key: 1, artboardId: start, state: EMPTY_SCREEN_STATE }],
    overlays: [],
    nextKey: 2,
    change: { kind: "start" },
  };
}

/** The visit on screen under any overlays. */
export function currentVisit(state: PlayerState): ScreenVisit {
  const visit = state.history[state.history.length - 1];
  if (!visit) throw new Error("A player always has a screen.");
  return visit;
}

/** Every visit showing, from the bottom up: the screen, then its overlays. */
export function showingVisits(state: PlayerState): ScreenVisit[] {
  return [currentVisit(state), ...state.overlays];
}

/** The visit with this key, if it is showing. */
export function showingVisit(
  state: PlayerState,
  key: number,
): ScreenVisit | undefined {
  return showingVisits(state).find((visit) => visit.key === key);
}

/** Whether the visit is under an overlay, so it only reacts to closing it. */
export function isCovered(state: PlayerState, key: number): boolean {
  const showing = showingVisits(state);
  const index = showing.findIndex((visit) => visit.key === key);
  return index >= 0 && index < showing.length - 1;
}

/** Whether Back has somewhere to go. */
export function canGoBack(state: PlayerState): boolean {
  return state.overlays.length > 0 || state.history.length > 1;
}

/** The visit, of those showing, whose screen holds a layer: topmost first. */
export function visitHolding(
  state: PlayerState,
  nodeId: NodeId,
  ctx: PlayerContext,
): ScreenVisit | undefined {
  const node = ctx.node(nodeId);
  if (!node) return undefined;
  const showing = showingVisits(state);
  for (let index = showing.length - 1; index >= 0; index -= 1) {
    const visit = showing[index];
    if (visit && visit.artboardId === node.artboardId) return visit;
  }
  return undefined;
}

function withNotice(state: PlayerState, notice: string): PlayerState {
  return { ...state, notice };
}

/** Replaces one showing visit's in-screen state. */
function withVisitState(
  state: PlayerState,
  key: number,
  next: ScreenState,
): PlayerState {
  const history = state.history.map((visit) =>
    visit.key === key ? { ...visit, state: next } : visit,
  );
  const overlays = state.overlays.map((visit) =>
    visit.key === key ? { ...visit, state: next } : visit,
  );
  return {
    ...state,
    history,
    overlays,
    change: { kind: "state", key },
    notice: undefined,
  };
}

function setVisible(
  visitState: ScreenState,
  nodeId: NodeId,
  visible: boolean | undefined,
): ScreenState {
  const next: Record<NodeId, boolean> = { ...visitState.visible };
  if (visible === undefined) delete next[nodeId];
  else next[nodeId] = visible;
  return { ...visitState, visible: next };
}

function setValue(
  visitState: ScreenState,
  nodeId: NodeId,
  name: string,
  value: ScalarValue | undefined,
): ScreenState {
  const forNode: Record<string, ScalarValue> = {
    ...visitState.values[nodeId],
  };
  if (value === undefined) delete forNode[name];
  else forNode[name] = value;
  const values: Record<NodeId, Readonly<Record<string, ScalarValue>>> = {
    ...visitState.values,
  };
  if (Object.keys(forNode).length === 0) delete values[nodeId];
  else values[nodeId] = forNode;
  return { ...visitState, values };
}

/** Goes to a screen, closing any overlays. */
export function navigate(
  state: PlayerState,
  artboardId: ArtboardId,
  transition?: Transition,
): PlayerState {
  const from = currentVisit(state);
  const visit: ScreenVisit = {
    key: state.nextKey,
    artboardId,
    state: EMPTY_SCREEN_STATE,
    arrival: transition,
  };
  return {
    ...state,
    history: [...state.history, visit],
    overlays: [],
    nextKey: state.nextKey + 1,
    change: {
      kind: "screen",
      from: from.key,
      to: visit.key,
      transition,
      reverse: false,
    },
    notice: undefined,
  };
}

/** Closes the top overlay, or returns to the previous screen. */
export function back(state: PlayerState, transition?: Transition): PlayerState {
  if (state.overlays.length > 0) return closeOverlay(state, transition);
  if (state.history.length < 2) return state;
  const leaving = currentVisit(state);
  const history = state.history.slice(0, -1);
  const returning = history[history.length - 1];
  if (!returning) return state;
  return {
    ...state,
    history,
    change: {
      kind: "screen",
      from: leaving.key,
      to: returning.key,
      transition: transition ?? leaving.arrival,
      reverse: transition === undefined,
    },
    notice: undefined,
  };
}

/** Opens a screen as an overlay. */
export function openOverlay(
  state: PlayerState,
  options: {
    artboardId: ArtboardId;
    position: OverlayPosition;
    backdrop?: boolean;
    closeOnOutsideClick?: boolean;
    transition?: Transition;
    anchor?: Rect;
  },
): PlayerState {
  const transition =
    options.transition ?? defaultOverlayTransition(options.position);
  const overlay: OverlayVisit = {
    key: state.nextKey,
    artboardId: options.artboardId,
    state: EMPTY_SCREEN_STATE,
    arrival: transition,
    position: options.position,
    backdrop: options.backdrop ?? defaultBackdrop(options.position),
    closeOnOutsideClick: options.closeOnOutsideClick ?? true,
    anchor: options.position === "anchor" ? options.anchor : undefined,
  };
  return {
    ...state,
    overlays: [...state.overlays, overlay],
    nextKey: state.nextKey + 1,
    change: { kind: "openOverlay", key: overlay.key, transition },
    notice: undefined,
  };
}

/** Closes the top overlay. */
export function closeOverlay(
  state: PlayerState,
  transition?: Transition,
): PlayerState {
  const top = state.overlays[state.overlays.length - 1];
  if (!top) return state;
  return {
    ...state,
    overlays: state.overlays.slice(0, -1),
    change: {
      kind: "closeOverlay",
      key: top.key,
      transition: transition ?? top.arrival,
      reverse: transition === undefined,
    },
    notice: undefined,
  };
}

/** Closes one overlay wherever it is in the stack. */
function closeOverlayKey(state: PlayerState, key: number): PlayerState {
  const overlay = state.overlays.find((visit) => visit.key === key);
  if (!overlay) return state;
  return {
    ...state,
    overlays: state.overlays.filter((visit) => visit.key !== key),
    change: {
      kind: "closeOverlay",
      key,
      transition: overlay.arrival,
      reverse: true,
    },
    notice: undefined,
  };
}

/** Replaces the top overlay, or opens one in the middle when none is open. */
export function swapOverlay(
  state: PlayerState,
  artboardId: ArtboardId,
  transition?: Transition,
): PlayerState {
  const top = state.overlays[state.overlays.length - 1];
  if (!top) {
    return openOverlay(state, { artboardId, position: "center", transition });
  }
  const overlay: OverlayVisit = {
    ...top,
    key: state.nextKey,
    artboardId,
    state: EMPTY_SCREEN_STATE,
    // The swap itself plays `transition`, or none. The overlay still sits
    // where the first one came in, so closing it leaves the same way: a
    // swapped bottom sheet still slides down.
    arrival: transition ?? top.arrival,
  };
  return {
    ...state,
    overlays: [...state.overlays.slice(0, -1), overlay],
    nextKey: state.nextKey + 1,
    change: { kind: "swapOverlay", from: top.key, to: overlay.key, transition },
    notice: undefined,
  };
}

/** Starts again at the first screen, as it was designed. */
export function restart(state: PlayerState): PlayerState {
  return goTo(state, state.start);
}

/**
 * Starts again at a screen, such as a flow's first one. A preview stepping
 * through a flow passes a transition (played backwards with `reverse`) and
 * `keepStart`, so Restart still returns to where the flow begins.
 */
export function goTo(
  state: PlayerState,
  artboardId: ArtboardId,
  options: {
    transition?: Transition;
    reverse?: boolean;
    keepStart?: boolean;
  } = {},
): PlayerState {
  const from = currentVisit(state);
  const visit: ScreenVisit = {
    key: state.nextKey,
    artboardId,
    state: EMPTY_SCREEN_STATE,
  };
  return {
    start: options.keepStart ? state.start : artboardId,
    history: [visit],
    overlays: [],
    nextKey: state.nextKey + 1,
    change: {
      kind: "screen",
      from: from.key,
      to: visit.key,
      transition: options.transition,
      reverse: options.reverse ?? false,
    },
  };
}

/** Clears the notice. */
export function dismissNotice(state: PlayerState): PlayerState {
  return state.notice === undefined ? state : { ...state, notice: undefined };
}

/** Runs one action from a layer. */
export function runAction(
  state: PlayerState,
  action: Action,
  ctx: PlayerContext,
  from: RunFrom,
): RunResult {
  switch (action.kind) {
    case "navigate": {
      if (!ctx.hasScreen(action.artboardId)) {
        return { state: withNotice(state, MISSING_SCREEN) };
      }
      const next = navigate(state, action.artboardId, action.transition);
      return {
        state: next,
        undo: { kind: "back", key: currentVisit(next).key },
      };
    }
    case "back":
      return { state: back(state, action.transition) };
    case "openOverlay": {
      if (!ctx.hasScreen(action.artboardId)) {
        return { state: withNotice(state, MISSING_SCREEN) };
      }
      const next = openOverlay(state, {
        artboardId: action.artboardId,
        position: action.position,
        backdrop: action.backdrop,
        closeOnOutsideClick: action.closeOnOutsideClick,
        transition: action.transition,
        anchor: from.anchor,
      });
      const opened = next.overlays[next.overlays.length - 1];
      return {
        state: next,
        undo: opened ? { kind: "overlay", key: opened.key } : undefined,
      };
    }
    case "swapOverlay": {
      if (!ctx.hasScreen(action.artboardId)) {
        return { state: withNotice(state, MISSING_SCREEN) };
      }
      return {
        state: swapOverlay(state, action.artboardId, action.transition),
      };
    }
    case "closeOverlay":
      return { state: closeOverlay(state, action.transition) };
    case "openUrl":
      return isAllowedUrl(action.url)
        ? { state: dismissNotice(state), url: action.url }
        : { state };
    case "scrollTo": {
      const visit = visitHolding(state, action.nodeId, ctx);
      if (!visit) return { state: withNotice(state, MISSING_LAYER) };
      return {
        state: dismissNotice(state),
        scrollTo: { visitKey: visit.key, nodeId: action.nodeId },
      };
    }
    case "show":
    case "hide":
    case "toggleVisibility": {
      const node = ctx.node(action.nodeId);
      const visit = visitHolding(state, action.nodeId, ctx);
      if (!node || !visit) return { state: withNotice(state, MISSING_LAYER) };
      const before = visit.state.visible[action.nodeId];
      const shown = before ?? node.visible;
      const visible =
        action.kind === "show" ? true : action.kind === "hide" ? false : !shown;
      return {
        state: withVisitState(
          state,
          visit.key,
          setVisible(visit.state, action.nodeId, visible),
        ),
        undo: {
          kind: "visible",
          visitKey: visit.key,
          nodeId: action.nodeId,
          before,
        },
      };
    }
    case "set":
    case "toggle": {
      const nodeId = action.nodeId ?? from.nodeId;
      const node = ctx.node(nodeId);
      const visit = visitHolding(state, nodeId, ctx);
      if (!node || !visit) return { state: withNotice(state, MISSING_LAYER) };
      const before = visit.state.values[nodeId]?.[action.name];
      const value =
        action.kind === "set"
          ? action.value
          : toggledValue(
              ctx.library,
              node,
              action.name,
              currentValue(ctx.library, node, action.name, before),
            );
      if (value === undefined) return { state };
      return {
        state: withVisitState(
          state,
          visit.key,
          setValue(visit.state, nodeId, action.name, value),
        ),
        undo: {
          kind: "value",
          visitKey: visit.key,
          nodeId,
          name: action.name,
          before,
        },
      };
    }
  }
}

/** Takes back what a `while` trigger did, when it still can. */
export function applyUndo(state: PlayerState, undo: Undo): PlayerState {
  switch (undo.kind) {
    case "visible": {
      const visit = showingVisit(state, undo.visitKey);
      if (!visit) return state;
      return withVisitState(
        state,
        visit.key,
        setVisible(visit.state, undo.nodeId, undo.before),
      );
    }
    case "value": {
      const visit = showingVisit(state, undo.visitKey);
      if (!visit) return state;
      return withVisitState(
        state,
        visit.key,
        setValue(visit.state, undo.nodeId, undo.name, undo.before),
      );
    }
    case "overlay":
      return closeOverlayKey(state, undo.key);
    case "back":
      return currentVisit(state).key === undo.key && state.overlays.length === 0
        ? back(state)
        : state;
  }
}
