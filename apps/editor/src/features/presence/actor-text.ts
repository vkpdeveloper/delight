// Words shown for an actor: initials, details, activity lines and a text
// color that stays readable on the actor's own color.

import type { Activity, Actor, ClientKind } from "@delight/protocol";
import {
  type AgentBrand,
  agentBrandLabel,
  agentBrandOf,
} from "@/components/agent-logo";
import { readableModelName } from "@/lib/model-name";

/** Two letters from a display name: `Amber Falcon` → `AF`. */
export function actorInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    return "?";
  }
  if (words.length === 1) {
    return words[0].slice(0, 2).toUpperCase();
  }
  return `${words[0][0]}${words[words.length - 1][0]}`.toUpperCase();
}

/** The client kind of an agent actor, or undefined for people and Delight. */
export function actorClientKind(actor: Actor): ClientKind | undefined {
  return actor.kind === "agent" ? actor.agent?.clientKind : undefined;
}

/**
 * The tool an agent runs in, for its logo and name, or undefined for people
 * and Delight.
 */
export function actorBrand(actor: Actor): AgentBrand | undefined {
  if (actor.kind !== "agent") return undefined;
  return agentBrandOf(actor.agent?.clientKind, actor.agent?.client.name);
}

/** The agent's tool as people say it, such as `Claude Code`. */
export function actorToolLabel(actor: Actor): string | undefined {
  const brand = actorBrand(actor);
  return brand === undefined ? undefined : agentBrandLabel(brand);
}

/**
 * The agent's model as a person would write it, such as `Claude Opus 5.5`,
 * or null when it didn't say. Reasoning effort is never shown.
 */
export function actorModelName(actor: Actor): string | null {
  return actor.kind === "agent" ? readableModelName(actor.agent?.model) : null;
}

export interface DetailRow {
  term: string;
  value: string;
}

/**
 * The rows of an actor's details: the agent's tool and its model, as a
 * person would say them. Client versions and reasoning effort stay out.
 */
export function actorDetailRows(actor: Actor): DetailRow[] {
  if (actor.kind === "agent") {
    return [
      { term: "Tool", value: actorToolLabel(actor) ?? "Agent" },
      { term: "Model", value: actorModelName(actor) ?? "Not reported" },
    ];
  }
  if (actor.kind === "system") {
    return [{ term: "Role", value: "Automatic" }];
  }
  return [{ term: "Role", value: "Person" }];
}

/** A one-line name for screen readers: `Amber Falcon, Codex`. */
export function actorAccessibleName(actor: Actor): string {
  const tool = actorToolLabel(actor);
  return tool === undefined
    ? actor.displayName
    : `${actor.displayName}, ${tool}`;
}

const ACTIVITY_WORDS: Record<Activity, string> = {
  idle: "idle",
  reading: "reading",
  writing: "writing",
  inspecting: "inspecting",
  reviewing: "reviewing",
};

/** The word for what an actor is doing. */
export function activityWord(activity: Activity): string {
  return ACTIVITY_WORDS[activity];
}

/**
 * The name and client as a label for a control that also shows them on
 * screen: `Amber Falcon, Codex`. Name and client stay in the order a person
 * sees them, so the words they say to press it are the start of its name
 * (WCAG 2.5.3). Parentheses would not do: the name check drops words in
 * brackets, which leaves the visible client out.
 */
function nameWithClient(actor: Actor): string {
  return actorAccessibleName(actor);
}

/** `Amber Falcon, Codex · writing`, or `Maya Chen · writing` for a person. */
export function formatActivityLine(actor: Actor, activity: Activity): string {
  return `${nameWithClient(actor)} · ${activityWord(activity)}`;
}

/**
 * A cursor's label while it shows what it is writing:
 * `Amber Falcon, Codex: Setting the title, writing`. The visible name,
 * client and write label come first and in order; the activity follows.
 */
export function formatWriteLine(
  actor: Actor,
  activity: Activity,
  label: string,
): string {
  return `${nameWithClient(actor)}: ${label}, ${activityWord(activity)}`;
}

/**
 * A cursor label's name, in the order its parts show: the agent's name,
 * tool and model, then what it is doing, such as
 * `Amber Falcon, Codex, GPT-6.3 Astra · writing`, or with the write's label
 * `Amber Falcon, Codex, GPT-6.3 Astra: Setting the title, writing`.
 */
export function formatCursorLine(
  actor: Actor,
  activity: Activity,
  label?: string,
): string {
  const model = actorModelName(actor);
  const who =
    model === null
      ? nameWithClient(actor)
      : `${nameWithClient(actor)}, ${model}`;
  return label === undefined || label === ""
    ? `${who} · ${activityWord(activity)}`
    : `${who}: ${label}, ${activityWord(activity)}`;
}

const DARK_TEXT = "#161615";
const LIGHT_TEXT = "#ffffff";
const BLACK_TEXT = "#000000";

function channel(value: number): number {
  const scaled = value / 255;
  return scaled <= 0.04045 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number | undefined {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (match === null) {
    return undefined;
  }
  const value = Number.parseInt(match[1], 16);
  const r = channel((value >> 16) & 0xff);
  const g = channel((value >> 8) & 0xff);
  const b = channel(value & 0xff);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: number, b: number): number {
  const [light, dark] = a > b ? [a, b] : [b, a];
  return (light + 0.05) / (dark + 0.05);
}

/** The contrast that small text needs (WCAG 1.4.3 AA). */
const SMALL_TEXT_CONTRAST = 4.5;

/**
 * White or near-black, whichever reads better on `background`. When
 * neither reaches 4.5:1, as on the pink #d6409f, pure black takes the
 * near-black's place, which gains the few points needed.
 */
export function readableTextColor(background: string): string {
  const bg = luminance(background);
  if (bg === undefined) {
    return LIGHT_TEXT;
  }
  const dark = luminance(DARK_TEXT) ?? 0;
  const light = luminance(LIGHT_TEXT) ?? 1;
  const onDark = contrast(bg, dark);
  const onLight = contrast(bg, light);
  if (Math.max(onDark, onLight) >= SMALL_TEXT_CONTRAST) {
    return onDark >= onLight ? DARK_TEXT : LIGHT_TEXT;
  }
  return contrast(bg, 0) >= onLight ? BLACK_TEXT : LIGHT_TEXT;
}
