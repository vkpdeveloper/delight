// How a person likes Preview set up: the device, its size, the frame, hints
// and the sidebar. Kept in this browser, like the editor's other
// preferences, so the next Preview opens the way the last one closed.

import type { DeviceChoice, ScaleMode } from "./devices";
import {
  clampSize,
  devicePreset,
  MAX_HEIGHT,
  MAX_WIDTH,
  MIN_HEIGHT,
  MIN_WIDTH,
} from "./devices";

/** Behind the device: the editor's own canvas, or a fixed light or dark. */
export type StageBackground = "editor" | "light" | "dark";

export interface PreviewSettings {
  device: DeviceChoice;
  scaleMode: ScaleMode;
  showFrame: boolean;
  landscape: boolean;
  /** Hotspots outlined all the time. */
  hints: boolean;
  sidebar: boolean;
  background: StageBackground;
}

export const DEFAULT_SETTINGS: PreviewSettings = {
  device: { kind: "design" },
  scaleMode: "fit",
  showFrame: true,
  landscape: false,
  hints: false,
  sidebar: true,
  background: "editor",
};

const KEY = "delight.preview-settings";

function readDevice(value: unknown): DeviceChoice | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  switch (record.kind) {
    case "design":
    case "responsive":
      return { kind: record.kind };
    case "custom":
      return typeof record.width === "number" &&
        typeof record.height === "number"
        ? {
            kind: "custom",
            width: clampSize(record.width, MIN_WIDTH, MAX_WIDTH),
            height: clampSize(record.height, MIN_HEIGHT, MAX_HEIGHT),
          }
        : undefined;
    case "preset":
      return typeof record.id === "string" && devicePreset(record.id)
        ? { kind: "preset", id: record.id }
        : undefined;
    default:
      return undefined;
  }
}

/** Settings from storage, with anything unreadable left at its default. */
export function parseSettings(raw: string | null): PreviewSettings {
  if (!raw) return DEFAULT_SETTINGS;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return DEFAULT_SETTINGS;
  }
  if (typeof value !== "object" || value === null) return DEFAULT_SETTINGS;
  const record = value as Record<string, unknown>;
  const bool = (key: keyof PreviewSettings) =>
    typeof record[key] === "boolean"
      ? (record[key] as boolean)
      : (DEFAULT_SETTINGS[key] as boolean);
  const scale = record.scaleMode;
  const background = record.background;
  return {
    device: readDevice(record.device) ?? DEFAULT_SETTINGS.device,
    scaleMode:
      scale === "fit" ||
      scale === "fitWidth" ||
      scale === "fill" ||
      scale === "actual"
        ? scale
        : DEFAULT_SETTINGS.scaleMode,
    showFrame: bool("showFrame"),
    landscape: bool("landscape"),
    hints: bool("hints"),
    sidebar: bool("sidebar"),
    background:
      background === "editor" || background === "light" || background === "dark"
        ? background
        : DEFAULT_SETTINGS.background,
  };
}

export function loadSettings(): PreviewSettings {
  try {
    return parseSettings(window.localStorage.getItem(KEY));
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveSettings(settings: PreviewSettings): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(settings));
  } catch {
    // Storage can be unavailable; the settings then last for this session.
  }
}
