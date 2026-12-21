// What a prototype plays on in Preview: a device, the frame drawn around it
// and how big it shows. Plain data and arithmetic, so the layout is the same
// in the editor, in tests and on any screen size.

/** How a device frame is drawn. */
export type FrameStyle =
  "phone" | "phone-island" | "phone-hole" | "tablet" | "browser";

export type DeviceKind = "phone" | "tablet" | "desktop";

export interface DevicePreset {
  id: string;
  name: string;
  kind: DeviceKind;
  /** Portrait CSS pixels for phones and tablets, the window for desktops. */
  width: number;
  height: number;
  frame: FrameStyle;
}

/** Devices people preview on most, with their CSS viewport sizes. */
export const DEVICES: readonly DevicePreset[] = [
  {
    id: "iphone-16",
    name: "iPhone 16",
    kind: "phone",
    width: 393,
    height: 852,
    frame: "phone-island",
  },
  {
    id: "iphone-16-pro-max",
    name: "iPhone 16 Pro Max",
    kind: "phone",
    width: 440,
    height: 956,
    frame: "phone-island",
  },
  {
    id: "iphone-se",
    name: "iPhone SE",
    kind: "phone",
    width: 375,
    height: 667,
    frame: "phone",
  },
  {
    id: "pixel-9",
    name: "Pixel 9",
    kind: "phone",
    width: 412,
    height: 915,
    frame: "phone-hole",
  },
  {
    id: "galaxy-s24",
    name: "Galaxy S24",
    kind: "phone",
    width: 360,
    height: 780,
    frame: "phone-hole",
  },
  {
    id: "ipad-mini",
    name: "iPad mini",
    kind: "tablet",
    width: 744,
    height: 1133,
    frame: "tablet",
  },
  {
    id: "ipad-pro-11",
    name: "iPad Pro 11″",
    kind: "tablet",
    width: 834,
    height: 1194,
    frame: "tablet",
  },
  {
    id: "laptop",
    name: "Laptop",
    kind: "desktop",
    width: 1440,
    height: 900,
    frame: "browser",
  },
  {
    id: "desktop",
    name: "Desktop",
    kind: "desktop",
    width: 1920,
    height: 1080,
    frame: "browser",
  },
];

/**
 * What the prototype plays on: the screen's own size, a responsive width
 * people drag, a size they type, or a real device.
 */
export type DeviceChoice =
  | { kind: "design" }
  | { kind: "responsive" }
  | { kind: "custom"; width: number; height: number }
  | { kind: "preset"; id: string };

/** How the device is sized against the room it has. */
export type ScaleMode = "fit" | "fitWidth" | "fill" | "actual";

export const SCALE_MODES: readonly { id: ScaleMode; name: string }[] = [
  { id: "fit", name: "Fit to screen" },
  { id: "fitWidth", name: "Fit width" },
  { id: "fill", name: "Fill screen" },
  { id: "actual", name: "Actual size" },
];

export const MIN_WIDTH = 240;
export const MAX_WIDTH = 3840;
export const MIN_HEIGHT = 240;
export const MAX_HEIGHT = 4320;

export function clampSize(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

export function devicePreset(id: string): DevicePreset | undefined {
  return DEVICES.find((device) => device.id === id);
}

/** What a width reads as: a phone, a tablet or a desktop. */
export function kindOfWidth(width: number): DeviceKind {
  if (width <= 520) return "phone";
  if (width <= 1100) return "tablet";
  return "desktop";
}

/**
 * How tall a screen shows when it plays at its own size: as tall as it is,
 * but never taller than a real device of its width, so long pages scroll
 * inside the device the way they would on one.
 */
export function designHeight(width: number, height: number): number {
  const kind = kindOfWidth(width);
  const cap =
    kind === "phone"
      ? 956
      : kind === "tablet"
        ? 1366
        : Math.round((width * 10) / 16);
  return Math.max(1, Math.min(height, cap));
}

/** The bezel a frame style draws, in CSS pixels at the device's size. */
export interface FrameMetrics {
  style: FrameStyle | "none";
  top: number;
  right: number;
  bottom: number;
  left: number;
  /** The outer corner. */
  radius: number;
  /** The screen's own corner, which clips the prototype. */
  screenRadius: number;
}

const NO_FRAME: FrameMetrics = {
  style: "none",
  top: 0,
  right: 0,
  bottom: 0,
  left: 0,
  radius: 6,
  screenRadius: 6,
};

/** The browser's title bar. */
export const BROWSER_BAR = 40;

export function frameMetrics(
  style: FrameStyle | "none",
  landscape = false,
): FrameMetrics {
  switch (style) {
    case "phone":
    case "phone-island":
    case "phone-hole": {
      const bezel = 12;
      const radius = style === "phone" ? 44 : 58;
      return {
        style,
        top: bezel,
        right: bezel,
        bottom: bezel,
        left: bezel,
        radius,
        screenRadius: radius - bezel,
      };
    }
    case "tablet": {
      const bezel = landscape ? 20 : 18;
      return {
        style,
        top: bezel,
        right: bezel,
        bottom: bezel,
        left: bezel,
        radius: 40,
        screenRadius: 22,
      };
    }
    case "browser":
      return {
        style,
        top: BROWSER_BAR,
        right: 0,
        bottom: 0,
        left: 0,
        radius: 12,
        screenRadius: 0,
      };
    default:
      return NO_FRAME;
  }
}

/** The frame a size gets when it isn't a named device. */
export function frameForWidth(width: number): FrameStyle {
  const kind = kindOfWidth(width);
  return kind === "phone" ? "phone" : kind === "tablet" ? "tablet" : "browser";
}

export interface StageInput {
  device: DeviceChoice;
  /** The size the flow's first screen was designed at. */
  screen: { width: number; height: number };
  /** The room the stage has for the device, after its padding. */
  room: { width: number; height: number };
  scaleMode: ScaleMode;
  showFrame: boolean;
  landscape: boolean;
  /** The width people dragged to in Responsive. */
  responsiveWidth?: number;
}

export interface StageLayout {
  /** CSS pixels the prototype lays out at. */
  viewport: { width: number; height: number };
  frame: FrameMetrics;
  /** The device with its frame, before scaling. */
  outer: { width: number; height: number };
  scale: number;
  /** Phones and tablets can turn; other sizes can't. */
  canRotate: boolean;
  /** Responsive: the sides can be dragged. */
  resizable: boolean;
  /**
   * A phone or tablet: screens scroll the way they do on one, with no
   * scrollbar taking width and a thin indicator only while scrolling.
   * Otherwise they scroll like a browser window.
   */
  touch: boolean;
  /**
   * Room a screen can scroll into past its end, so nothing at its bottom
   * stays under the frame's rounded corners.
   */
  safeBottom: number;
}

/** How far a frame's rounded bottom corners reach into the screen. */
export function safeBottomOf(style: FrameStyle | "none"): number {
  switch (style) {
    case "phone-island":
    case "phone-hole":
      return 28;
    case "phone":
      return 20;
    case "tablet":
      return 12;
    default:
      return 0;
  }
}

/** Where everything on the stage goes, and how big it shows. */
export function stageLayout(input: StageInput): StageLayout {
  const { device, screen, room, scaleMode, showFrame, landscape } = input;
  const roomWidth = Math.max(1, room.width);
  const roomHeight = Math.max(1, room.height);
  let width: number;
  let height: number;
  let style: FrameStyle | "none" = "none";
  let canRotate = false;
  let resizable = false;
  let kind: DeviceKind;
  switch (device.kind) {
    case "preset": {
      const preset = devicePreset(device.id) ?? DEVICES[0];
      if (!preset) throw new Error("No devices.");
      canRotate = preset.kind !== "desktop";
      const turn = canRotate && landscape;
      kind = preset.kind;
      width = turn ? preset.height : preset.width;
      height = turn ? preset.width : preset.height;
      style = preset.frame;
      // A phone on its side hides the notch and the island.
      if (turn && style !== "tablet") style = "phone";
      break;
    }
    case "custom":
      width = clampSize(device.width, MIN_WIDTH, MAX_WIDTH);
      height = clampSize(device.height, MIN_HEIGHT, MAX_HEIGHT);
      kind = kindOfWidth(width);
      style = frameForWidth(width);
      break;
    case "responsive": {
      // Fills the room; people drag its sides to try other widths.
      resizable = true;
      const widest = Math.max(MIN_WIDTH, Math.floor(roomWidth));
      width = clampSize(
        input.responsiveWidth ?? widest,
        MIN_WIDTH,
        Math.max(MIN_WIDTH, widest),
      );
      height = Math.max(MIN_HEIGHT, Math.floor(roomHeight));
      return {
        viewport: { width, height },
        frame: NO_FRAME,
        outer: { width, height },
        scale: Math.min(1, roomWidth / width, roomHeight / height),
        canRotate: false,
        resizable,
        touch: kindOfWidth(width) !== "desktop",
        safeBottom: 0,
      };
    }
    default:
      width = Math.max(1, screen.width);
      height = designHeight(width, screen.height);
      kind = kindOfWidth(width);
      style = frameForWidth(width);
  }
  const frame = frameMetrics(showFrame ? style : "none", landscape);
  const outer = {
    width: width + frame.left + frame.right,
    height: height + frame.top + frame.bottom,
  };
  const fitWidth = roomWidth / outer.width;
  const fitHeight = roomHeight / outer.height;
  const scale =
    scaleMode === "actual"
      ? 1
      : scaleMode === "fitWidth"
        ? fitWidth
        : scaleMode === "fill"
          ? Math.min(fitWidth, fitHeight)
          : Math.min(1, fitWidth, fitHeight);
  return {
    viewport: { width, height },
    frame,
    outer,
    scale: Math.max(0.05, scale),
    canRotate,
    resizable,
    touch: kind !== "desktop",
    safeBottom: safeBottomOf(frame.style),
  };
}

/** The next scale mode, for the key that steps through them. */
export function nextScaleMode(mode: ScaleMode): ScaleMode {
  const index = SCALE_MODES.findIndex((item) => item.id === mode);
  return SCALE_MODES[(index + 1) % SCALE_MODES.length]?.id ?? "fit";
}

/** A device choice's name, for the picker and screen readers. */
export function deviceName(device: DeviceChoice): string {
  switch (device.kind) {
    case "design":
      return "Design size";
    case "responsive":
      return "Responsive";
    case "custom":
      return `${device.width} × ${device.height}`;
    default:
      return devicePreset(device.id)?.name ?? "Device";
  }
}
