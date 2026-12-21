// Mirrors crates/protocol/src/prototype.rs: how screens and layers respond
// when people use them.
//
// A prototype is data, never code. A layer carries interactions: a trigger
// (what the person does), an action (what happens) and an optional intent
// that says in plain words what the interaction means for the product. An
// artboard may start a flow. Agents write interactions in the TSX subset as
// Delight's own `<Interaction>` element inside the layer people act on.

import { z } from "zod";
import { ArtboardIdSchema, NodeIdSchema, UintSchema } from "./ids";

/** Most interactions one layer may carry. */
export const MAX_INTERACTIONS = 32;
/** Longest `intent`, in characters. */
export const MAX_INTENT_CHARS = 120;
/** Longest flow name, in characters. */
export const MAX_FLOW_NAME_CHARS = 80;
/** Longest flow description, in characters. */
export const MAX_FLOW_DESCRIPTION_CHARS = 500;
/** Longest `openUrl` address, in bytes. */
export const MAX_URL_BYTES = 2048;
/** Longest key shortcut, in characters. */
export const MAX_SHORTCUT_CHARS = 32;
/** Longest `afterDelay` wait. */
export const MAX_DELAY_MS = 60_000;
/** Longest transition. */
export const MAX_DURATION_MS = 5_000;
/** A transition's length when none is given. */
export const DEFAULT_DURATION_MS = 300;
/** Address schemes `openUrl` accepts. */
export const URL_SCHEMES = ["https", "http", "mailto", "tel"] as const;
/** The TSX element that carries an interaction. */
export const INTERACTION_ELEMENT = "Interaction";
/** Modifier names a shortcut may start with. */
export const SHORTCUT_MODIFIERS = [
  "Mod",
  "Ctrl",
  "Meta",
  "Alt",
  "Shift",
] as const;

/** The start of a flow: a named path through the prototype. */
export const FlowSchema = z.object({
  name: z.string(),
  /** What the flow shows, for people and agents choosing one. */
  description: z.string().default(""),
});
export type Flow = z.infer<typeof FlowSchema>;

/** How the screens move. There is no `instant`: leave the transition out. */
export const AnimationSchema = z.enum([
  "dissolve",
  "push",
  "slideIn",
  "slideOut",
  "moveIn",
  "moveOut",
  "smart",
]);
export type Animation = z.infer<typeof AnimationSchema>;

/** A side of the screen. */
export const EdgeSchema = z.enum(["left", "right", "top", "bottom"]);
export type Edge = z.infer<typeof EdgeSchema>;

/** The pace of a transition. */
export const EasingSchema = z.enum([
  "linear",
  "easeIn",
  "easeOut",
  "easeInOut",
  "spring",
]);
export type Easing = z.infer<typeof EasingSchema>;

/** Where an overlay sits. */
export const OverlayPositionSchema = z.enum([
  "center",
  "top",
  "bottom",
  "left",
  "right",
  "anchor",
]);
export type OverlayPosition = z.infer<typeof OverlayPositionSchema>;

/** How one screen gives way to another. */
export const TransitionSchema = z.object({
  animation: AnimationSchema,
  /** The edge the new screen comes from, for directional animations. */
  from: EdgeSchema.optional(),
  durationMs: UintSchema.default(DEFAULT_DURATION_MS),
  easing: EasingSchema.default("easeOut"),
});
export type Transition = z.infer<typeof TransitionSchema>;

/** What a person does to start an interaction. */
export const TriggerSchema = z.discriminatedUnion("kind", [
  /** A click or a tap, or Enter or Space on a focused control. */
  z.object({ kind: z.literal("click") }),
  /** While the pointer is over the layer; undone when it leaves. */
  z.object({ kind: z.literal("whileHovering") }),
  /** While the layer is pressed; undone on release. */
  z.object({ kind: z.literal("whilePressing") }),
  z.object({ kind: z.literal("pointerEnter") }),
  z.object({ kind: z.literal("pointerLeave") }),
  /** A key pressed anywhere while the layer's screen shows. */
  z.object({ kind: z.literal("keyDown"), shortcut: z.string() }),
  /** Time passes after the layer's screen opens. */
  z.object({ kind: z.literal("afterDelay"), delayMs: UintSchema }),
]);
export type Trigger = z.infer<typeof TriggerSchema>;
export type TriggerKind = Trigger["kind"];

const ScalarSchema = z.union([z.boolean(), z.number(), z.string()]);

/** What happens. */
export const ActionSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("navigate"),
    artboardId: ArtboardIdSchema,
    transition: TransitionSchema.optional(),
  }),
  z.object({
    kind: z.literal("back"),
    transition: TransitionSchema.optional(),
  }),
  z.object({
    kind: z.literal("openOverlay"),
    artboardId: ArtboardIdSchema,
    position: OverlayPositionSchema.default("center"),
    backdrop: z.boolean().optional(),
    closeOnOutsideClick: z.boolean().optional(),
    transition: TransitionSchema.optional(),
  }),
  z.object({
    kind: z.literal("swapOverlay"),
    artboardId: ArtboardIdSchema,
    transition: TransitionSchema.optional(),
  }),
  z.object({
    kind: z.literal("closeOverlay"),
    transition: TransitionSchema.optional(),
  }),
  z.object({ kind: z.literal("scrollTo"), nodeId: NodeIdSchema }),
  z.object({ kind: z.literal("openUrl"), url: z.string() }),
  z.object({
    kind: z.literal("set"),
    nodeId: NodeIdSchema.optional(),
    name: z.string(),
    value: ScalarSchema,
  }),
  z.object({
    kind: z.literal("toggle"),
    nodeId: NodeIdSchema.optional(),
    name: z.string(),
  }),
  z.object({ kind: z.literal("show"), nodeId: NodeIdSchema }),
  z.object({ kind: z.literal("hide"), nodeId: NodeIdSchema }),
  z.object({ kind: z.literal("toggleVisibility"), nodeId: NodeIdSchema }),
]);
export type Action = z.infer<typeof ActionSchema>;
export type ActionKind = Action["kind"];

/** One way a layer responds: when `trigger` happens, run `action`. */
export const InteractionSchema = z.object({
  trigger: TriggerSchema,
  action: ActionSchema,
  /** What the interaction means for the product, in a few plain words. */
  intent: z.string().optional(),
});
export type Interaction = z.infer<typeof InteractionSchema>;

/** Every trigger kind, in the order the editor lists them. */
export const TRIGGER_KINDS: readonly TriggerKind[] = [
  "click",
  "whileHovering",
  "whilePressing",
  "pointerEnter",
  "pointerLeave",
  "keyDown",
  "afterDelay",
];

/** Every action kind, in the order the editor lists them. */
export const ACTION_KINDS: readonly ActionKind[] = [
  "navigate",
  "back",
  "openOverlay",
  "swapOverlay",
  "closeOverlay",
  "scrollTo",
  "openUrl",
  "set",
  "toggle",
  "show",
  "hide",
  "toggleVisibility",
];

/** Whether the animation comes from an edge. */
export function isDirectional(animation: Animation): boolean {
  return (
    animation === "push" ||
    animation === "slideIn" ||
    animation === "slideOut" ||
    animation === "moveIn" ||
    animation === "moveOut"
  );
}

/** The opposite side. */
export function oppositeEdge(edge: Edge): Edge {
  switch (edge) {
    case "left":
      return "right";
    case "right":
      return "left";
    case "top":
      return "bottom";
    case "bottom":
      return "top";
  }
}

/** A transition with `from` filled in for directional animations. */
export function normalizeTransition(transition: Transition): Transition {
  const { from: _from, ...rest } = transition;
  return isDirectional(transition.animation)
    ? { ...rest, from: transition.from ?? "right" }
    : rest;
}

/** Whether the action is undone when the trigger ends. */
export function isWhileTrigger(trigger: Trigger): boolean {
  return trigger.kind === "whileHovering" || trigger.kind === "whilePressing";
}

/** The screen an action shows, if any. */
export function actionArtboard(action: Action): string | undefined {
  switch (action.kind) {
    case "navigate":
    case "openOverlay":
    case "swapOverlay":
      return action.artboardId;
    default:
      return undefined;
  }
}

/** The layer an action names, if any. */
export function actionNode(action: Action): string | undefined {
  switch (action.kind) {
    case "scrollTo":
    case "show":
    case "hide":
    case "toggleVisibility":
      return action.nodeId;
    case "set":
    case "toggle":
      return action.nodeId;
    default:
      return undefined;
  }
}

/** Whether the action changes which screens show. */
export function changesScreens(action: Action): boolean {
  return (
    action.kind === "navigate" ||
    action.kind === "back" ||
    action.kind === "openOverlay" ||
    action.kind === "swapOverlay" ||
    action.kind === "closeOverlay"
  );
}

/** Whether `url` is an address `openUrl` accepts. */
export function isAllowedUrl(url: string): boolean {
  if (url.length === 0 || new TextEncoder().encode(url).length > MAX_URL_BYTES)
    return false;
  if (/[\s\p{Cc}]/u.test(url)) return false;
  const colon = url.indexOf(":");
  if (colon <= 0) return false;
  const scheme = url.slice(0, colon).toLowerCase();
  const rest = url.slice(colon + 1);
  if (!(URL_SCHEMES as readonly string[]).includes(scheme) || rest === "")
    return false;
  if (scheme === "http" || scheme === "https") {
    return rest.startsWith("//") && rest.length > 2;
  }
  return true;
}

/**
 * Short key names a shortcut may use, with the `KeyboardEvent.key` value each
 * stands for. Preview and the React export both read them this way.
 */
export const SHORTCUT_KEY_ALIASES: Readonly<Record<string, string>> = {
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

/** The `KeyboardEvent.key` value a shortcut's key name stands for. */
export function shortcutKey(name: string): string {
  return Object.hasOwn(SHORTCUT_KEY_ALIASES, name)
    ? (SHORTCUT_KEY_ALIASES[name] ?? name)
    : name;
}

/** Whether `shortcut` is a key name after optional `+`-joined modifiers. */
export function isValidShortcut(shortcut: string): boolean {
  if (shortcut === "" || [...shortcut].length > MAX_SHORTCUT_CHARS)
    return false;
  if (shortcut === "+") return true;
  const parts = shortcut.split("+");
  const key = parts.pop() ?? "";
  const single = [...key].length === 1;
  const keyOk =
    key !== "" &&
    (single
      ? /^[\p{L}\p{N}\p{P}\p{S}]$/u.test(key)
      : /^[A-Za-z0-9]+$/.test(key));
  const seen = new Set<string>();
  for (const modifier of parts) {
    if (
      !(SHORTCUT_MODIFIERS as readonly string[]).includes(modifier) ||
      seen.has(modifier)
    )
      return false;
    seen.add(modifier);
  }
  return keyOk;
}
