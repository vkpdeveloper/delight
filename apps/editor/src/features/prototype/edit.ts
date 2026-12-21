// Editing a prototype without playing it: the choices the Prototype panel
// offers, the interaction a new pick makes, and the writes that save it.
// Everything here is plain data in and out, so the panel stays thin.

import {
  type Action,
  type ActionKind,
  type Artboard,
  type ArtboardId,
  type ComponentDefinition,
  type ComponentProperty,
  type Interaction,
  isAllowedUrl,
  isValidShortcut,
  type Library,
  MAX_DELAY_MS,
  MAX_DURATION_MS,
  MAX_FLOW_DESCRIPTION_CHARS,
  MAX_FLOW_NAME_CHARS,
  MAX_INTENT_CHARS,
  MAX_INTERACTIONS,
  type Node,
  type NodeId,
  normalizeTransition,
  type Op,
  type Page,
  type PageId,
  type ScalarValue,
  type Transition,
  type Trigger,
  type TriggerKind,
} from "@delight/protocol";
import { defaultOverlayTransition, definitionOf } from "./model";

// ---- words for the pickers

export const TRIGGER_LABELS: Record<TriggerKind, string> = {
  click: "Click",
  whileHovering: "While hovering",
  whilePressing: "While pressing",
  pointerEnter: "Pointer enters",
  pointerLeave: "Pointer leaves",
  keyDown: "Key press",
  afterDelay: "After a delay",
};

export const ACTION_LABELS: Record<ActionKind, string> = {
  navigate: "Go to a screen",
  back: "Go back",
  openOverlay: "Open an overlay",
  swapOverlay: "Swap the overlay",
  closeOverlay: "Close the overlay",
  scrollTo: "Scroll to a layer",
  openUrl: "Open a link",
  set: "Set a variant or property",
  toggle: "Toggle a variant or property",
  show: "Show a layer",
  hide: "Hide a layer",
  toggleVisibility: "Show or hide a layer",
};

export const ANIMATION_LABELS: Record<Transition["animation"], string> = {
  dissolve: "Dissolve",
  push: "Push",
  slideIn: "Slide in",
  slideOut: "Slide out",
  moveIn: "Move in",
  moveOut: "Move out",
  smart: "Smart animate",
};

export const EDGE_LABELS: Record<NonNullable<Transition["from"]>, string> = {
  right: "From the right",
  left: "From the left",
  top: "From the top",
  bottom: "From the bottom",
};

export const EASING_LABELS: Record<Transition["easing"], string> = {
  easeOut: "Ease out",
  easeIn: "Ease in",
  easeInOut: "Ease in and out",
  linear: "Linear",
  spring: "Spring",
};

export const POSITION_LABELS: Record<
  Extract<Action, { kind: "openOverlay" }>["position"],
  string
> = {
  center: "Center",
  top: "Top",
  bottom: "Bottom",
  left: "Left",
  right: "Right",
  anchor: "Next to the layer",
};

// ---- what the pickers list

export interface ScreenChoice {
  id: ArtboardId;
  name: string;
}

export interface ScreenGroup {
  pageId: PageId;
  pageName: string;
  screens: ScreenChoice[];
}

function byOrder(
  a: { order: string; id: string },
  b: { order: string; id: string },
): number {
  if (a.order !== b.order) return a.order < b.order ? -1 : 1;
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

/** Every screen, grouped by page in page order, for a destination picker. */
export function screenGroups(
  pages: readonly Page[],
  artboards: readonly Artboard[],
): ScreenGroup[] {
  const groups: ScreenGroup[] = [];
  for (const page of [...pages].sort(byOrder)) {
    const screens = artboards
      .filter((artboard) => artboard.pageId === page.id)
      .sort(byOrder)
      .map((artboard) => ({ id: artboard.id, name: artboard.name }));
    if (screens.length > 0) {
      groups.push({ pageId: page.id, pageName: page.name, screens });
    }
  }
  return groups;
}

/** A variant axis or property an action can set, with what it takes. */
export interface SettableName {
  name: string;
  /** Variant axis options or enum values; empty for free values. */
  options: string[];
  type: "variant" | ComponentProperty["type"];
}

/** What `set` can change on an instance. */
export function settableNames(
  definition: ComponentDefinition | undefined,
): SettableName[] {
  if (!definition) return [];
  return [
    ...definition.variants.map((axis) => ({
      name: axis.name,
      options: axis.options.map((option) => option.name),
      type: "variant" as const,
    })),
    ...definition.properties.map((property) => ({
      name: property.name,
      options: property.type === "enum" ? [...property.options] : [],
      type: property.type,
    })),
  ];
}

/** What `toggle` can flip: two-option axes and enums, and booleans. */
export function toggleableNames(
  definition: ComponentDefinition | undefined,
): SettableName[] {
  return settableNames(definition).filter((entry) =>
    entry.type === "boolean"
      ? true
      : (entry.type === "variant" || entry.type === "enum") &&
        entry.options.length === 2,
  );
}

/** Instances on a screen that `set` (or `toggle`) can change. */
export function instanceTargets(
  nodes: readonly Node[],
  library: Library,
  toggle: boolean,
): Node[] {
  return nodes.filter((node) => {
    const definition = definitionOf(library, node);
    const names = toggle
      ? toggleableNames(definition)
      : settableNames(definition);
    return names.length > 0;
  });
}

/** A value `set` can give a name: a fitting first pick. */
export function defaultValueFor(entry: SettableName): ScalarValue {
  switch (entry.type) {
    case "variant":
    case "enum":
      return entry.options[1] ?? entry.options[0] ?? "";
    case "boolean":
      return true;
    case "number":
      return 0;
    default:
      return "";
  }
}

// ---- building interactions

/** A trigger of `kind`, keeping what the old one had where it fits. */
export function triggerOf(kind: TriggerKind, previous?: Trigger): Trigger {
  if (previous?.kind === kind) return previous;
  switch (kind) {
    case "keyDown":
      return { kind, shortcut: "Enter" };
    case "afterDelay":
      return { kind, delayMs: 2000 };
    default:
      return { kind };
  }
}

/** What a new action needs to point at: screens, layers and the library. */
export interface ActionContext {
  /** The layer the interaction is on. */
  node: Node;
  /** The screens in picker order. */
  screens: readonly ScreenChoice[];
  /** The layers of the layer's own screen. */
  layers: readonly Node[];
  library: Library;
}

function screenOf(action: Action | undefined): ArtboardId | undefined {
  switch (action?.kind) {
    case "navigate":
    case "openOverlay":
    case "swapOverlay":
      return action.artboardId;
    default:
      return undefined;
  }
}

function layerOf(action: Action | undefined): NodeId | undefined {
  switch (action?.kind) {
    case "scrollTo":
    case "show":
    case "hide":
    case "toggleVisibility":
      return action.nodeId;
    default:
      return undefined;
  }
}

/** The first screen other than the layer's own, or its own. */
function defaultScreen(context: ActionContext): ArtboardId | undefined {
  const own = context.node.artboardId;
  return (
    context.screens.find((screen) => screen.id !== own)?.id ??
    context.screens[0]?.id
  );
}

/** The first other layer on the screen, or the layer itself. */
function defaultLayer(context: ActionContext): NodeId {
  return (
    context.layers.find((layer) => layer.id !== context.node.id)?.id ??
    context.node.id
  );
}

/**
 * An action of `kind`, keeping the old one's screen, layer and transition
 * where they fit. Undefined when nothing on the screen can take it, such
 * as `set` with no component instances.
 */
export function actionOf(
  kind: ActionKind,
  context: ActionContext,
  previous?: Action,
): Action | undefined {
  if (previous?.kind === kind) return previous;
  const transition = previous ? actionTransition(previous) : undefined;
  const timing = transition ? { transition } : {};
  const screen = screenOf(previous) ?? defaultScreen(context);
  const layer = layerOf(previous) ?? defaultLayer(context);
  switch (kind) {
    case "navigate":
      return screen
        ? { kind: "navigate", artboardId: screen, ...timing }
        : undefined;
    case "swapOverlay":
      return screen
        ? { kind: "swapOverlay", artboardId: screen, ...timing }
        : undefined;
    case "openOverlay":
      return screen
        ? { kind: "openOverlay", artboardId: screen, position: "center" }
        : undefined;
    case "back":
      return { kind: "back", ...timing };
    case "closeOverlay":
      return { kind: "closeOverlay", ...timing };
    case "scrollTo":
      return { kind: "scrollTo", nodeId: layer };
    case "show":
      return { kind: "show", nodeId: layer };
    case "hide":
      return { kind: "hide", nodeId: layer };
    case "toggleVisibility":
      return { kind: "toggleVisibility", nodeId: layer };
    case "openUrl":
      return { kind: "openUrl", url: "https://example.com" };
    case "set":
    case "toggle":
      return instanceAction(kind === "toggle", context);
  }
}

/** A first `set` or `toggle`: the layer itself, or the first instance. */
function instanceAction(
  toggle: boolean,
  context: ActionContext,
): Action | undefined {
  const own = instanceTargets([context.node], context.library, toggle);
  const target =
    own[0] ?? instanceTargets(context.layers, context.library, toggle)[0];
  if (!target) return undefined;
  const definition = definitionOf(context.library, target);
  const names = toggle
    ? toggleableNames(definition)
    : settableNames(definition);
  const first = names[0];
  if (!first) return undefined;
  const on = target.id === context.node.id ? {} : { nodeId: target.id };
  if (toggle) return { kind: "toggle", name: first.name, ...on };
  return {
    kind: "set",
    name: first.name,
    value: defaultValueFor(first),
    ...on,
  };
}

/** The transition an action names, if it can name one. */
export function actionTransition(action: Action): Transition | undefined {
  switch (action.kind) {
    case "navigate":
    case "back":
    case "openOverlay":
    case "swapOverlay":
    case "closeOverlay":
      return action.transition;
    default:
      return undefined;
  }
}

/** The action with `transition` set, or left out for instant. */
export function setTransition(
  action: Action,
  transition: Transition | undefined,
): Action {
  if (!takesTransition(action)) return action;
  const next = { ...action } as Action & { transition?: Transition };
  if (transition) next.transition = normalizeTransition(transition);
  else delete next.transition;
  return next;
}

/** Whether the action can carry a transition. */
export function takesTransition(action: Action): boolean {
  return (
    action.kind === "navigate" ||
    action.kind === "back" ||
    action.kind === "openOverlay" ||
    action.kind === "swapOverlay" ||
    action.kind === "closeOverlay"
  );
}

/** The transition an overlay plays when it names none. */
export function overlayDefaultTransition(
  action: Action,
): Transition | undefined {
  return action.kind === "openOverlay"
    ? defaultOverlayTransition(action.position)
    : undefined;
}

/** Whether two interactions say the same thing. */
export function sameInteraction(a: Interaction, b: Interaction): boolean {
  return canonical(a) === canonical(b);
}

function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (item && typeof item === "object" && !Array.isArray(item)) {
      const sorted: Record<string, unknown> = {};
      for (const key of Object.keys(item).sort()) {
        const field = (item as Record<string, unknown>)[key];
        if (field !== undefined) sorted[key] = field;
      }
      return sorted;
    }
    return item;
  });
}

/**
 * A first interaction for a layer: a click that goes to another screen,
 * or one of a few others when the layer already has that. Undefined when
 * the layer has them all, or has as many as a layer may.
 */
export function newInteraction(
  existing: readonly Interaction[],
  context: ActionContext,
): Interaction | undefined {
  if (existing.length >= MAX_INTERACTIONS) return undefined;
  const candidates: Interaction[] = [];
  const own = context.node.artboardId;
  for (const screen of context.screens) {
    if (screen.id === own) continue;
    candidates.push({
      trigger: { kind: "click" },
      action: { kind: "navigate", artboardId: screen.id },
    });
  }
  candidates.push(
    { trigger: { kind: "click" }, action: { kind: "back" } },
    { trigger: { kind: "click" }, action: { kind: "closeOverlay" } },
    {
      trigger: { kind: "keyDown", shortcut: "Escape" },
      action: { kind: "back" },
    },
  );
  // A quick start that only differs in how it moves is not a new one.
  const essence = (item: Interaction) =>
    canonical({
      trigger: item.trigger,
      action: setTransition(item.action, undefined),
    });
  const taken = new Set(existing.map(essence));
  return candidates.find((candidate) => !taken.has(essence(candidate)));
}

// ---- checking

/** Why an interaction can't be saved yet, or undefined when it can. */
export function problemWith(interaction: Interaction): string | undefined {
  const { trigger, action } = interaction;
  if (trigger.kind === "keyDown" && !isValidShortcut(trigger.shortcut)) {
    return "Write a key such as Escape, ArrowDown or k, after optional modifiers joined by +, such as Mod+K.";
  }
  if (
    trigger.kind === "afterDelay" &&
    (!Number.isInteger(trigger.delayMs) ||
      trigger.delayMs < 0 ||
      trigger.delayMs > MAX_DELAY_MS)
  ) {
    return `A delay is a whole number of milliseconds up to ${MAX_DELAY_MS}.`;
  }
  if (interaction.intent !== undefined) {
    if (interaction.intent.trim() === "")
      return "Say what it means, or leave it empty.";
    if ([...interaction.intent].length > MAX_INTENT_CHARS) {
      return `Keep the meaning to ${MAX_INTENT_CHARS} characters.`;
    }
  }
  const transition = actionTransition(action);
  if (
    transition &&
    (!Number.isInteger(transition.durationMs) ||
      transition.durationMs < 0 ||
      transition.durationMs > MAX_DURATION_MS)
  ) {
    return `A transition lasts a whole number of milliseconds up to ${MAX_DURATION_MS}.`;
  }
  if (action.kind === "openUrl" && !isAllowedUrl(action.url)) {
    return "Use a full https://, http://, mailto: or tel: address.";
  }
  if ((action.kind === "set" || action.kind === "toggle") && !action.name) {
    return "Pick a variant or property.";
  }
  return undefined;
}

/** Why a flow name can't be saved, or undefined when it can. */
export function flowProblem(
  name: string,
  description: string,
): string | undefined {
  if (name.trim() === "") return "A flow needs a name.";
  if ([...name].length > MAX_FLOW_NAME_CHARS) {
    return `Keep the name to ${MAX_FLOW_NAME_CHARS} characters.`;
  }
  if ([...description].length > MAX_FLOW_DESCRIPTION_CHARS) {
    return `Keep the description to ${MAX_FLOW_DESCRIPTION_CHARS} characters.`;
  }
  return undefined;
}

// ---- writes

/** Replaces a layer's interactions; an empty list removes them all. */
export function interactionsOp(
  nodeId: NodeId,
  interactions: Interaction[],
): Op {
  return { op: "patchNode", nodeId, set: {}, unset: [], interactions };
}

/** Makes an artboard the start of a flow, or renames its flow. */
export function flowOp(
  artboardId: ArtboardId,
  name: string,
  description: string,
): Op {
  return {
    op: "updateArtboard",
    artboardId,
    flow: { name: name.trim(), description: description.trim() },
  };
}

/** Makes an artboard an ordinary screen again. */
export function removeFlowOp(artboardId: ArtboardId): Op {
  return { op: "updateArtboard", artboardId, removeFlow: true };
}

/** A list with one item moved by `by` places, or unchanged at an end. */
export function moved<T>(list: readonly T[], index: number, by: -1 | 1): T[] {
  const target = index + by;
  if (
    index < 0 ||
    index >= list.length ||
    target < 0 ||
    target >= list.length
  ) {
    return [...list];
  }
  const next = [...list];
  const [item] = next.splice(index, 1);
  if (item !== undefined) next.splice(target, 0, item);
  return next;
}

/** A flow name that no other flow uses yet. */
export function newFlowName(taken: readonly string[]): string {
  const used = new Set(taken.map((name) => name.trim().toLowerCase()));
  if (!used.has("flow")) return "Flow";
  for (let index = 2; ; index += 1) {
    const name = `Flow ${index}`;
    if (!used.has(name.toLowerCase())) return name;
  }
}
