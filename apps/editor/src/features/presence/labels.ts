// Keeps cursor labels legible when several actors work close together: each
// label is pushed down below any label it would overlap, in a stable order.

import type { PresenceState } from "@delight/protocol";
import { actorBrand, actorModelName } from "./actor-text";

/** Gap between stacked labels, in screen pixels. */
export const LABEL_GAP = 4;

/**
 * A crisp edge inside a cursor label or activity tag and a soft two-layer
 * shadow under it. A Tailwind shadow, not an inline one, so the keyboard
 * focus ring still draws over it.
 */
export const LABEL_SHADOW =
  "shadow-[inset_0_0_0_1px_rgb(255_255_255/0.18),0_1px_2px_rgb(0_0_0/0.14),0_6px_16px_-4px_rgb(0_0_0/0.24)]";
/** Where a label sits relative to its cursor's tip, in screen pixels. */
export const LABEL_OFFSET = { x: 12, y: 16 } as const;
const LINE_HEIGHT = 22;
/**
 * What a write label adds to the cursor label: a 2px gap, a 16px line and
 * 3px more padding below, so two lines are 43px tall.
 */
const SECOND_LINE_HEIGHT = 21;

export interface LabelRect {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

function overlaps(a: LabelRect, b: LabelRect): boolean {
  return (
    a.x < b.x + b.width &&
    b.x < a.x + a.width &&
    a.y < b.y + b.height &&
    b.y < a.y + a.height
  );
}

/**
 * Vertical offsets that stop labels overlapping. Labels are placed top to
 * bottom, then left to right, then by id, so the result is stable.
 */
export function stackLabels(rects: readonly LabelRect[]): Map<string, number> {
  const order = [...rects].sort(
    (a, b) => a.y - b.y || a.x - b.x || a.id.localeCompare(b.id),
  );
  const placed: LabelRect[] = [];
  const offsets = new Map<string, number>();
  for (const rect of order) {
    let offset = 0;
    let moved = true;
    while (moved) {
      moved = false;
      const candidate = { ...rect, y: rect.y + offset };
      for (const other of placed) {
        if (overlaps(candidate, other)) {
          offset = other.y + other.height + LABEL_GAP - rect.y;
          moved = true;
          break;
        }
      }
    }
    placed.push({ ...rect, y: rect.y + offset });
    offsets.set(rect.id, offset);
  }
  return offsets;
}

/** Whether a cursor shows the write's label as a second line. */
export function showsWriteLabel(state: PresenceState): boolean {
  return (
    state.actor.kind === "agent" &&
    state.activity !== "idle" &&
    state.label !== undefined &&
    state.label !== ""
  );
}

/** An estimate of a cursor label's size, good enough to keep labels apart. */
export function estimateLabelSize(state: PresenceState): {
  width: number;
  height: number;
} {
  const nameWidth = state.actor.displayName.length * 7;
  const logoWidth = actorBrand(state.actor) === undefined ? 0 : 14;
  const model = actorModelName(state.actor);
  const modelWidth = model === null ? 0 : 6 + Math.min(model.length, 28) * 6;
  let width = 20 + nameWidth + logoWidth + modelWidth;
  let height = LINE_HEIGHT;
  if (showsWriteLabel(state)) {
    const label = state.label ?? "";
    width = Math.max(width, 16 + Math.min(label.length, 40) * 6);
    height += SECOND_LINE_HEIGHT;
  }
  return { width, height };
}
