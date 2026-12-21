// What a prototype means, without playing it: the sentence for each
// interaction (the same words the runtime gives agents), the defaults a
// left-out field stands for, which layers respond to what, and how a
// screen's in-screen state changes the layers it draws.

import {
  type Action,
  type Animation,
  type Artboard,
  type ArtboardId,
  type ComponentDefinition,
  DEFAULT_DURATION_MS,
  type Easing,
  type Edge,
  type Interaction,
  isWhileTrigger,
  type Library,
  type Node,
  type NodeId,
  normalizeTransition,
  type OverlayPosition,
  type Page,
  type PageId,
  type ScalarValue,
  type Transition,
  type TriggerKind,
} from "@delight/protocol";

/** Names a sentence needs; undefined for a screen or layer that is gone. */
export interface PrototypeNames {
  screen(id: ArtboardId): string | undefined;
  layer(id: NodeId): string | undefined;
}

function seconds(ms: number): string {
  if (ms % 1000 === 0) {
    const s = ms / 1000;
    return s === 1 ? "1 second" : `${s} seconds`;
  }
  return `${ms} ms`;
}

const ANIMATION_WORDS: Record<Animation, string> = {
  dissolve: "dissolve",
  push: "push",
  slideIn: "slide in",
  slideOut: "slide out",
  moveIn: "move in",
  moveOut: "move out",
  smart: "smart animate",
};

const OVERLAY_WORDS: Record<OverlayPosition, string> = {
  center: "a dialog",
  top: "a panel along the top",
  bottom: "a sheet along the bottom",
  left: "a drawer on the left",
  right: "a drawer on the right",
  anchor: "a menu next to it",
};

function scalarWords(value: ScalarValue): string {
  if (typeof value === "boolean") return String(value);
  if (typeof value === "number") return String(value);
  return `“${value}”`;
}

/**
 * One interaction as a sentence, word for word what the runtime's
 * `describe` gives agents: `Click “Pay now” → go to Receipt (push from the
 * right)`. `on` names the layer the interaction is on.
 */
export function describeInteraction(
  interaction: Interaction,
  on: string,
  names: PrototypeNames,
): string {
  const trigger = interaction.trigger;
  let when = "";
  switch (trigger.kind) {
    case "click":
      when = `Click “${on}”`;
      break;
    case "whileHovering":
      when = `While hovering “${on}”`;
      break;
    case "whilePressing":
      when = `While pressing “${on}”`;
      break;
    case "pointerEnter":
      when = `Pointer onto “${on}”`;
      break;
    case "pointerLeave":
      when = `Pointer off “${on}”`;
      break;
    case "keyDown":
      when = `Press ${trigger.shortcut}`;
      break;
    case "afterDelay":
      when = `After ${seconds(trigger.delayMs)}`;
      break;
  }
  const screen = (id: ArtboardId) => names.screen(id) ?? "a missing screen";
  const layer = (id: NodeId | undefined) => {
    if (id === undefined) return `“${on}”`;
    const name = names.layer(id);
    return name === undefined ? "a missing layer" : `“${name}”`;
  };
  const how = (transition: Transition | undefined) => {
    if (!transition) return "";
    const normal = normalizeTransition(transition);
    const words = ANIMATION_WORDS[normal.animation];
    return normal.from ? ` (${words} from the ${normal.from})` : ` (${words})`;
  };
  const action = interaction.action;
  let what = "";
  switch (action.kind) {
    case "navigate":
      what = `go to ${screen(action.artboardId)}${how(action.transition)}`;
      break;
    case "back":
      what = `go back${how(action.transition)}`;
      break;
    case "openOverlay":
      what = `open ${screen(action.artboardId)} as ${OVERLAY_WORDS[action.position]}${how(action.transition)}`;
      break;
    case "swapOverlay":
      what = `swap the overlay for ${screen(action.artboardId)}${how(action.transition)}`;
      break;
    case "closeOverlay":
      what = `close the overlay${how(action.transition)}`;
      break;
    case "scrollTo":
      what = `scroll to ${layer(action.nodeId)}`;
      break;
    case "openUrl":
      what = `open ${action.url}`;
      break;
    case "set":
      what = `set ${action.name} of ${layer(action.nodeId)} to ${scalarWords(action.value)}`;
      break;
    case "toggle":
      what = `toggle ${action.name} of ${layer(action.nodeId)}`;
      break;
    case "show":
      what = `show ${layer(action.nodeId)}`;
      break;
    case "hide":
      what = `hide ${layer(action.nodeId)}`;
      break;
    case "toggleVisibility":
      what = `show or hide ${layer(action.nodeId)}`;
      break;
  }
  let sentence = `${when} → ${what}`;
  if (isWhileTrigger(trigger)) sentence += ", undone after";
  if (interaction.intent) sentence += `. Means: ${interaction.intent}`;
  return sentence;
}

// ---- defaults

/** The edge an edge overlay hangs from. */
export function overlayEdge(position: OverlayPosition): Edge | undefined {
  switch (position) {
    case "top":
    case "bottom":
    case "left":
    case "right":
      return position;
    default:
      return undefined;
  }
}

/** Whether the screen behind is dimmed when `backdrop` is left out. */
export function defaultBackdrop(position: OverlayPosition): boolean {
  return position !== "anchor";
}

/**
 * The transition an overlay opens with when it names none: a dissolve for
 * dialogs and menus, a move in from its edge for sheets and drawers.
 */
export function defaultOverlayTransition(
  position: OverlayPosition,
): Transition {
  const edge = overlayEdge(position);
  return edge
    ? {
        animation: "moveIn",
        from: edge,
        durationMs: DEFAULT_DURATION_MS,
        easing: "easeOut",
      }
    : {
        animation: "dissolve",
        durationMs: DEFAULT_DURATION_MS,
        easing: "easeOut",
      };
}

/** A fresh transition of an animation, with the contract's defaults. */
export function newTransition(animation: Animation): Transition {
  return normalizeTransition({
    animation,
    durationMs: DEFAULT_DURATION_MS,
    easing: "easeOut",
  });
}

// ---- which layers respond to what

/** A layer's interactions with one trigger, in order. */
export function interactionsFor(
  node: Pick<Node, "interactions">,
  kind: TriggerKind,
): Interaction[] {
  return (node.interactions ?? []).filter(
    (interaction) => interaction.trigger.kind === kind,
  );
}

/** Triggers that come from the pointer on one layer. */
const POINTER_TRIGGERS: ReadonlySet<TriggerKind> = new Set([
  "click",
  "whileHovering",
  "whilePressing",
  "pointerEnter",
  "pointerLeave",
]);

/** Layers people can point at to make something happen. */
export function hotspotIds(nodes: readonly Node[]): Set<NodeId> {
  const ids = new Set<NodeId>();
  for (const node of nodes) {
    if (
      (node.interactions ?? []).some((interaction) =>
        POINTER_TRIGGERS.has(interaction.trigger.kind),
      )
    ) {
      ids.add(node.id);
    }
  }
  return ids;
}

/** The screen an interaction shows, if any. */
export function targetScreen(interaction: Interaction): ArtboardId | undefined {
  const action = interaction.action;
  switch (action.kind) {
    case "navigate":
    case "openOverlay":
    case "swapOverlay":
      return action.artboardId;
    default:
      return undefined;
  }
}

/** Whether the action opens or swaps an overlay. */
export function isOverlayAction(action: Action): boolean {
  return action.kind === "openOverlay" || action.kind === "swapOverlay";
}

// ---- keys

/** Whether the person's platform uses Command for shortcuts. */
export function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  return /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent);
}

/** What a key press says about itself. */
export interface KeyPress {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

const KEY_ALIASES: Record<string, string> = {
  Esc: "Escape",
  Space: " ",
  Spacebar: " ",
  Return: "Enter",
  Del: "Delete",
  Up: "ArrowUp",
  Down: "ArrowDown",
  Left: "ArrowLeft",
  Right: "ArrowRight",
};

/**
 * Whether a key press is a shortcut such as `Escape`, `ArrowRight`, `k`,
 * `Mod+K` or `Shift+Enter`. `Mod` is Command on a Mac and Control elsewhere.
 * Modifiers the shortcut doesn't name must be up, except Shift on a key
 * that is a single symbol, which may need it to be typed at all.
 */
export function matchesShortcut(
  shortcut: string,
  press: KeyPress,
  mac = isMacPlatform(),
): boolean {
  if (shortcut === "") return false;
  const parts = shortcut === "+" ? ["+"] : shortcut.split("+");
  const named = parts.pop() ?? "";
  const key = KEY_ALIASES[named] ?? named;
  const wants = { meta: false, ctrl: false, alt: false, shift: false };
  for (const modifier of parts) {
    switch (modifier) {
      case "Mod":
        if (mac) wants.meta = true;
        else wants.ctrl = true;
        break;
      case "Meta":
        wants.meta = true;
        break;
      case "Ctrl":
        wants.ctrl = true;
        break;
      case "Alt":
        wants.alt = true;
        break;
      case "Shift":
        wants.shift = true;
        break;
      default:
        return false;
    }
  }
  if (press.metaKey !== wants.meta) return false;
  if (press.ctrlKey !== wants.ctrl) return false;
  if (press.altKey !== wants.alt) return false;
  const single = [...key].length === 1;
  const letter = single && /\p{L}/u.test(key);
  if (wants.shift) {
    if (!press.shiftKey) return false;
  } else if (press.shiftKey && (!single || letter)) {
    return false;
  }
  if (single) return press.key.toLowerCase() === key.toLowerCase();
  return press.key === key;
}

// ---- in-screen state

/** What one screen visit has changed on its layers. */
export interface ScreenState {
  /** Shown (true) or hidden (false), by layer. */
  visible: Readonly<Record<NodeId, boolean>>;
  /** Variant options and property values set on instances, by layer. */
  values: Readonly<Record<NodeId, Readonly<Record<string, ScalarValue>>>>;
}

export const EMPTY_SCREEN_STATE: ScreenState = { visible: {}, values: {} };

/** The definition an instance links to. */
export function definitionOf(
  library: Library,
  node: Node,
): ComponentDefinition | undefined {
  const componentId = node.instance?.componentId;
  if (!componentId) return undefined;
  return library.components.find((item) => item.id === componentId);
}

/** The value an instance shows for a variant axis or property. */
export function currentValue(
  library: Library,
  node: Node,
  name: string,
  override?: ScalarValue,
): ScalarValue | undefined {
  if (override !== undefined) return override;
  const definition = definitionOf(library, node);
  const axis = definition?.variants.find((item) => item.name === name);
  if (axis) return node.instance?.variants[name] ?? axis.defaultOption;
  const instanceValue = node.instance?.props[name];
  if (instanceValue !== undefined) return instanceValue;
  return definition?.properties.find((item) => item.name === name)
    ?.defaultValue;
}

/**
 * The value a `toggle` gives: the other of two variant options or enum
 * values, or the opposite of a boolean. Undefined when the name can't
 * toggle.
 */
export function toggledValue(
  library: Library,
  node: Node,
  name: string,
  current: ScalarValue | undefined,
): ScalarValue | undefined {
  const definition = definitionOf(library, node);
  const axis = definition?.variants.find((item) => item.name === name);
  if (axis) {
    if (axis.options.length !== 2) return undefined;
    const [first, second] = axis.options;
    if (!first || !second) return undefined;
    return current === first.name ? second.name : first.name;
  }
  const property = definition?.properties.find((item) => item.name === name);
  if (property?.type === "enum") {
    if (property.options.length !== 2) return undefined;
    const [first, second] = property.options;
    return current === first ? second : first;
  }
  if (property?.type === "boolean" || typeof current === "boolean") {
    return !(current === true || current === "true");
  }
  return undefined;
}

/**
 * The layers as a screen visit shows them: shown and hidden as it has set
 * them, and instances with the options and values it has set.
 */
export function patchNodes(
  nodes: readonly Node[],
  state: ScreenState,
  library: Library,
): Node[] {
  const visibleIds = Object.keys(state.visible);
  const valueIds = Object.keys(state.values);
  if (visibleIds.length === 0 && valueIds.length === 0) return [...nodes];
  return nodes.map((node) => {
    const visible = state.visible[node.id];
    const values = state.values[node.id];
    if (visible === undefined && values === undefined) return node;
    let next: Node = node;
    if (visible !== undefined && visible !== node.visible) {
      next = { ...next, visible };
    }
    if (values && next.instance) {
      const definition = definitionOf(library, next);
      const variants = { ...next.instance.variants };
      const props = { ...next.instance.props };
      for (const [name, value] of Object.entries(values)) {
        if (definition?.variants.some((axis) => axis.name === name)) {
          variants[name] = String(value);
        } else {
          props[name] = value;
        }
      }
      next = { ...next, instance: { ...next.instance, variants, props } };
    }
    return next;
  });
}

// ---- motion

/** The curve for a transition's easing, as motion takes it. */
export function easingCurve(
  easing: Easing,
): "linear" | [number, number, number, number] {
  switch (easing) {
    case "linear":
      return "linear";
    case "easeIn":
      return [0.4, 0, 1, 1];
    case "easeInOut":
      return [0.65, 0, 0.35, 1];
    case "easeOut":
    case "spring":
      return [0.2, 0.8, 0.2, 1];
  }
}

/** Where a screen sits in a transition, as a fraction of its own size. */
export interface Pose {
  x: number;
  y: number;
  opacity: number;
}

export const AT_REST: Pose = { x: 0, y: 0, opacity: 1 };

function towards(edge: Edge | undefined, amount: number): Pose {
  switch (edge) {
    case "left":
      return { x: -amount, y: 0, opacity: 1 };
    case "right":
      return { x: amount, y: 0, opacity: 1 };
    case "top":
      return { x: 0, y: -amount, opacity: 1 };
    case "bottom":
      return { x: 0, y: amount, opacity: 1 };
    default:
      return AT_REST;
  }
}

/**
 * How a forward screen change moves: where the new screen starts, where the
 * old one ends and which of the two is on top. The new screen comes from
 * `from`; the old one leaves the other way.
 */
export interface Choreography {
  enterFrom: Pose;
  exitTo: Pose;
  enterOnTop: boolean;
}

export function choreography(transition: Transition): Choreography {
  const normal = normalizeTransition(transition);
  const from = normal.from;
  const away = from
    ? ((
        { left: "right", right: "left", top: "bottom", bottom: "top" } as const
      )[from] as Edge)
    : undefined;
  switch (normal.animation) {
    case "push":
      return {
        enterFrom: towards(from, 1),
        exitTo: towards(away, 1),
        enterOnTop: true,
      };
    case "slideIn":
      return {
        enterFrom: towards(from, 1),
        exitTo: towards(away, 0.3),
        enterOnTop: true,
      };
    case "slideOut":
      return {
        enterFrom: towards(from, 0.3),
        exitTo: towards(away, 1),
        enterOnTop: false,
      };
    case "moveIn":
      return { enterFrom: towards(from, 1), exitTo: AT_REST, enterOnTop: true };
    case "moveOut":
      return {
        enterFrom: AT_REST,
        exitTo: towards(away, 1),
        enterOnTop: false,
      };
    case "dissolve":
    case "smart":
      return {
        enterFrom: { x: 0, y: 0, opacity: 0 },
        exitTo: AT_REST,
        enterOnTop: true,
      };
  }
}

// ---- flows

/** A flow and the screen it starts on. */
export interface FlowEntry {
  artboardId: ArtboardId;
  pageId: PageId;
  name: string;
  description: string;
  /** The starting screen's name. */
  screenName: string;
}

function byOrder(
  a: { order: string; id: string },
  b: { order: string; id: string },
): number {
  if (a.order !== b.order) return a.order < b.order ? -1 : 1;
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

/** Every flow in the project, in page order and then canvas order. */
export function flowsOf(
  pages: readonly Page[],
  artboards: Iterable<Artboard>,
): FlowEntry[] {
  const pageRank = new Map(
    [...pages].sort(byOrder).map((page, index) => [page.id, index] as const),
  );
  return [...artboards]
    .filter((artboard) => artboard.flow !== undefined)
    .sort((a, b) => {
      const rank =
        (pageRank.get(a.pageId) ?? Number.MAX_SAFE_INTEGER) -
        (pageRank.get(b.pageId) ?? Number.MAX_SAFE_INTEGER);
      return rank !== 0 ? rank : byOrder(a, b);
    })
    .map((artboard) => ({
      artboardId: artboard.id,
      pageId: artboard.pageId,
      name: artboard.flow?.name ?? "",
      description: artboard.flow?.description ?? "",
      screenName: artboard.name,
    }));
}
