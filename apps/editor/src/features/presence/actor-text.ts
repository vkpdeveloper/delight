// Words shown for an actor: initials, details, activity lines and a text
// color that stays readable on the actor's own color.

import {
  type Activity,
  type Actor,
  type ClientKind,
  clientKindLabel,
} from "@delight/protocol";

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

/** What a reasoning effort reads as; `unknown` means the host did not say. */
export function reasoningEffortLabel(effort: string): string {
  return effort === "unknown" || effort === "" ? "Not reported" : effort;
}

export interface DetailRow {
  term: string;
  value: string;
}

/** The rows of an actor's details: client, model and reasoning effort. */
export function actorDetailRows(actor: Actor): DetailRow[] {
  if (actor.kind === "agent" && actor.agent !== undefined) {
    const { client, clientKind, model, reasoningEffort } = actor.agent;
    return [
      {
        term: "Client",
        value: `${clientKindLabel(clientKind)} · ${client.name} ${client.version}`,
      },
      { term: "Model", value: model },
      {
        term: "Reasoning effort",
        value: reasoningEffortLabel(reasoningEffort),
      },
    ];
  }
  if (actor.kind === "system") {
    return [{ term: "Role", value: "Delight" }];
  }
  return [{ term: "Role", value: "Person" }];
}

/** A one-line name for screen readers: `Amber Falcon, Codex`. */
export function actorAccessibleName(actor: Actor): string {
  const kind = actorClientKind(actor);
  return kind === undefined
    ? actor.displayName
    : `${actor.displayName}, ${clientKindLabel(kind)}`;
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
