// Reading, converting and writing colors for the editor's color fields and
// picker.
//
// People paste colors from everywhere: `ffda61`, `#ffda61`, `##ffda61` (a
// pasted `#` landing after the field's own), `#FFF`, `rgb(255 218 97)`,
// `hsl(45 100% 69%)`, `oklch(0.9 0.12 90)`, `color: white;`, `0xffda61`.
// `readColor` takes all of them and gives back one canonical value the
// document stores: `#rrggbb`, `#rrggbbaa`, or `oklch(L C H / A)` when the
// color came in as OKLCH or OKLab, so a token's color space survives an edit.

/** sRGB channels from 0 to 255 and alpha from 0 to 1. */
export interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

/** Hue in degrees, saturation and value from 0 to 1, alpha from 0 to 1. */
export interface Hsva {
  h: number;
  s: number;
  v: number;
  a: number;
}

/** Lightness from 0 to 1, chroma from 0, hue in degrees, alpha 0 to 1. */
export interface Oklch {
  l: number;
  c: number;
  h: number;
  a: number;
}

export type ColorSpace = "srgb" | "oklch";

export interface ParsedColor {
  /** The canonical value: `#rrggbb`, `#rrggbbaa` or `oklch(...)`. */
  value: string;
  space: ColorSpace;
  /** The color in sRGB, clipped to the gamut, for swatches and the picker. */
  rgba: Rgba;
  /** Only set for OKLCH colors. */
  oklch?: Oklch;
  /** Whether the text named an alpha (`#rrggbbaa`, `rgb(… / 50%)`). */
  explicitAlpha: boolean;
}

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

/** A number without float noise, at most `digits` decimals. */
function tidy(value: number, digits = 4): string {
  const rounded = Number(value.toFixed(digits));
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

const wrapHue = (hue: number) => ((hue % 360) + 360) % 360;

// ---- hex

const hexByte = (value: number) =>
  Math.round(clamp(value, 0, 255))
    .toString(16)
    .padStart(2, "0");

/** `#rrggbb`, or `#rrggbbaa` when the color is not fully opaque. */
export function rgbaToHex({ r, g, b, a }: Rgba): string {
  const alpha = Math.round(clamp(a, 0, 1) * 255);
  const base = `#${hexByte(r)}${hexByte(g)}${hexByte(b)}`;
  return alpha === 255 ? base : `${base}${hexByte(alpha)}`;
}

/**
 * Reads the hex digits of a color, without the `#`. One digit repeats six
 * times and two digits three times (`e` is `#eeeeee`, `e5` is `#e5e5e5`),
 * as in Figma; three and four digits widen to six and eight.
 */
function hexDigits(digits: string): Rgba | undefined {
  if (!/^[0-9a-f]+$/.test(digits)) return undefined;
  let full: string;
  switch (digits.length) {
    case 1:
      full = digits.repeat(6);
      break;
    case 2:
      full = digits.repeat(3);
      break;
    case 3:
    case 4:
      full = [...digits].map((digit) => digit + digit).join("");
      break;
    case 6:
    case 8:
      full = digits;
      break;
    default:
      return undefined;
  }
  const channel = (at: number) => Number.parseInt(full.slice(at, at + 2), 16);
  return {
    r: channel(0),
    g: channel(2),
    b: channel(4),
    a: full.length === 8 ? channel(6) / 255 : 1,
  };
}

// ---- conversions

/** HSV to sRGB, both with alpha. */
export function hsvToRgb({ h, s, v, a }: Hsva): Rgba {
  const hue = wrapHue(h) / 60;
  const chroma = v * s;
  const x = chroma * (1 - Math.abs((hue % 2) - 1));
  const m = v - chroma;
  const [r, g, b] =
    hue < 1
      ? [chroma, x, 0]
      : hue < 2
        ? [x, chroma, 0]
        : hue < 3
          ? [0, chroma, x]
          : hue < 4
            ? [0, x, chroma]
            : hue < 5
              ? [x, 0, chroma]
              : [chroma, 0, x];
  return { r: (r + m) * 255, g: (g + m) * 255, b: (b + m) * 255, a };
}

/**
 * sRGB to HSV. A grey has no hue of its own, so it keeps `hue` (the hue
 * the picker showed before), and black keeps `saturation` too.
 */
export function rgbToHsv(
  { r, g, b, a }: Rgba,
  keep: { hue?: number; saturation?: number } = {},
): Hsva {
  const red = r / 255;
  const green = g / 255;
  const blue = b / 255;
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const delta = max - min;
  let h = keep.hue ?? 0;
  if (delta > 1e-9) {
    if (max === red) h = 60 * (((green - blue) / delta) % 6);
    else if (max === green) h = 60 * ((blue - red) / delta + 2);
    else h = 60 * ((red - green) / delta + 4);
  }
  const s = max === 0 ? (keep.saturation ?? 0) : delta / max;
  return { h: wrapHue(h), s, v: max, a };
}

function hslToRgb(h: number, s: number, l: number, a: number): Rgba {
  const v = l + s * Math.min(l, 1 - l);
  const sv = v === 0 ? 0 : 2 * (1 - l / v);
  return hsvToRgb({ h, s: sv, v, a });
}

function hwbToRgb(h: number, w: number, black: number, a: number): Rgba {
  if (w + black >= 1) {
    const grey = (w / (w + black)) * 255;
    return { r: grey, g: grey, b: grey, a };
  }
  const v = 1 - black;
  return hsvToRgb({ h, s: 1 - w / v, v, a });
}

const toLinear = (channel: number) =>
  channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
const fromLinear = (channel: number) =>
  channel <= 0.0031308 ? 12.92 * channel : 1.055 * channel ** (1 / 2.4) - 0.055;

/** OKLCH to sRGB, clipped to the sRGB gamut. */
export function oklchToRgb({ l, c, h, a }: Oklch): Rgba {
  const radians = (h * Math.PI) / 180;
  const labA = c * Math.cos(radians);
  const labB = c * Math.sin(radians);
  const lms = [
    l + 0.3963377774 * labA + 0.2158037573 * labB,
    l - 0.1055613458 * labA - 0.0638541728 * labB,
    l - 0.0894841775 * labA - 1.291485548 * labB,
  ].map((value) => value ** 3);
  const [lc = 0, mc = 0, sc = 0] = lms;
  const linear = [
    4.0767416621 * lc - 3.3077115913 * mc + 0.2309699292 * sc,
    -1.2684380046 * lc + 2.6097574011 * mc - 0.3413193965 * sc,
    -0.0041960863 * lc - 0.7034186147 * mc + 1.707614701 * sc,
  ];
  const [r = 0, g = 0, b = 0] = linear.map(
    (channel) => clamp(fromLinear(clamp(channel, 0, 1)), 0, 1) * 255,
  );
  return { r, g, b, a };
}

/** sRGB to OKLCH. */
export function rgbToOklch({ r, g, b, a }: Rgba): Oklch {
  const [lr, lg, lb] = [r, g, b].map((channel) => toLinear(channel / 255));
  const red = lr ?? 0;
  const green = lg ?? 0;
  const blue = lb ?? 0;
  const l = Math.cbrt(
    0.4122214708 * red + 0.5363325363 * green + 0.0514459929 * blue,
  );
  const m = Math.cbrt(
    0.2119034982 * red + 0.6806995451 * green + 0.1073969566 * blue,
  );
  const s = Math.cbrt(
    0.0883024619 * red + 0.2817188376 * green + 0.6299787005 * blue,
  );
  const lightness = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const labA = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const labB = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  const chroma = Math.hypot(labA, labB);
  const hue =
    chroma < 1e-4 ? 0 : wrapHue((Math.atan2(labB, labA) * 180) / Math.PI);
  return { l: lightness, c: chroma < 1e-4 ? 0 : chroma, h: hue, a };
}

/** `oklch(L C H)` or `oklch(L C H / A)`. */
export function formatOklch({ l, c, h, a }: Oklch): string {
  const body = `${tidy(clamp(l, 0, 1))} ${tidy(Math.max(0, c))} ${tidy(wrapHue(h), 2)}`;
  const alpha = clamp(a, 0, 1);
  return alpha >= 1 ? `oklch(${body})` : `oklch(${body} / ${tidy(alpha, 3)})`;
}

// ---- functional notation

/** Splits `rgb(1, 2, 3 / 50%)` style arguments into channels and alpha. */
function splitArguments(
  body: string,
): { channels: string[]; alpha?: string } | undefined {
  const trimmed = body.trim();
  if (trimmed === "") return undefined;
  const [main, slashAlpha, extra] = trimmed.split("/");
  if (extra !== undefined || main === undefined) return undefined;
  const parts = main
    .split(/[\s,]+/)
    .map((part) => part.trim())
    .filter((part) => part !== "");
  if (slashAlpha !== undefined) {
    const alpha = slashAlpha.trim();
    if (alpha === "" || parts.length !== 3) return undefined;
    return { channels: parts, alpha };
  }
  if (parts.length === 4) {
    return { channels: parts.slice(0, 3), alpha: parts[3] };
  }
  return parts.length === 3 ? { channels: parts } : undefined;
}

const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/;

/** A plain number or percentage; `none` reads as zero. */
function readNumber(text: string, percentScale: number): number | undefined {
  if (text === "none") return 0;
  const percent = text.endsWith("%");
  const digits = percent ? text.slice(0, -1) : text;
  if (!NUMBER.test(digits)) return undefined;
  const value = Number(digits);
  if (!Number.isFinite(value)) return undefined;
  return percent ? (value / 100) * percentScale : value;
}

function readHue(text: string): number | undefined {
  if (text === "none") return 0;
  const match = /^(.*?)(deg|grad|rad|turn|°)?$/.exec(text);
  const digits = match?.[1] ?? "";
  if (!NUMBER.test(digits)) return undefined;
  const value = Number(digits);
  let degrees = value;
  switch (match?.[2]) {
    case "grad":
      degrees = value * 0.9;
      break;
    case "rad":
      degrees = (value * 180) / Math.PI;
      break;
    case "turn":
      degrees = value * 360;
      break;
  }
  return Number.isFinite(degrees) ? degrees : undefined;
}

function readAlpha(text: string | undefined): number | undefined {
  if (text === undefined) return 1;
  const value = readNumber(text, 1);
  return value === undefined ? undefined : clamp(value, 0, 1);
}

interface Functional {
  rgba: Rgba;
  oklch?: Oklch;
  explicitAlpha: boolean;
}

function readFunctional(name: string, body: string): Functional | undefined {
  const args = splitArguments(body);
  if (args === undefined) return undefined;
  const a = readAlpha(args.alpha);
  if (a === undefined) return undefined;
  const explicitAlpha = args.alpha !== undefined;
  const [first = "", second = "", third = ""] = args.channels;
  switch (name) {
    case "rgb":
    case "rgba": {
      const [r, g, b] = [first, second, third].map((part) =>
        readNumber(part, 255),
      );
      if (r === undefined || g === undefined || b === undefined) {
        return undefined;
      }
      return {
        rgba: {
          r: clamp(r, 0, 255),
          g: clamp(g, 0, 255),
          b: clamp(b, 0, 255),
          a,
        },
        explicitAlpha,
      };
    }
    case "hsl":
    case "hsla":
    case "hwb": {
      const h = readHue(first);
      // Percent signs are optional, as in the newer CSS syntax.
      const x = readNumber(second.endsWith("%") ? second : `${second}%`, 1);
      const y = readNumber(third.endsWith("%") ? third : `${third}%`, 1);
      if (h === undefined || x === undefined || y === undefined) {
        return undefined;
      }
      const rgba =
        name === "hwb"
          ? hwbToRgb(h, clamp(x, 0, 1), clamp(y, 0, 1), a)
          : hslToRgb(h, clamp(x, 0, 1), clamp(y, 0, 1), a);
      return { rgba, explicitAlpha };
    }
    case "oklch": {
      const l = readNumber(first, 1);
      const c = readNumber(second, 0.4);
      const h = readHue(third);
      if (l === undefined || c === undefined || h === undefined) {
        return undefined;
      }
      const oklch = { l: clamp(l, 0, 1), c: Math.max(0, c), h: wrapHue(h), a };
      return { rgba: oklchToRgb(oklch), oklch, explicitAlpha };
    }
    case "oklab": {
      const l = readNumber(first, 1);
      const labA = readNumber(second, 0.4);
      const labB = readNumber(third, 0.4);
      if (l === undefined || labA === undefined || labB === undefined) {
        return undefined;
      }
      const c = Math.hypot(labA, labB);
      const h =
        c < 1e-4 ? 0 : wrapHue((Math.atan2(labB, labA) * 180) / Math.PI);
      const oklch = { l: clamp(l, 0, 1), c, h, a };
      return { rgba: oklchToRgb(oklch), oklch, explicitAlpha };
    }
    default:
      return undefined;
  }
}

// ---- named colors

/** The CSS named colors, as `#rrggbb`. */
const NAMED: Record<string, string> = {
  aliceblue: "f0f8ff",
  antiquewhite: "faebd7",
  aqua: "00ffff",
  aquamarine: "7fffd4",
  azure: "f0ffff",
  beige: "f5f5dc",
  bisque: "ffe4c4",
  black: "000000",
  blanchedalmond: "ffebcd",
  blue: "0000ff",
  blueviolet: "8a2be2",
  brown: "a52a2a",
  burlywood: "deb887",
  cadetblue: "5f9ea0",
  chartreuse: "7fff00",
  chocolate: "d2691e",
  coral: "ff7f50",
  cornflowerblue: "6495ed",
  cornsilk: "fff8dc",
  crimson: "dc143c",
  cyan: "00ffff",
  darkblue: "00008b",
  darkcyan: "008b8b",
  darkgoldenrod: "b8860b",
  darkgray: "a9a9a9",
  darkgreen: "006400",
  darkgrey: "a9a9a9",
  darkkhaki: "bdb76b",
  darkmagenta: "8b008b",
  darkolivegreen: "556b2f",
  darkorange: "ff8c00",
  darkorchid: "9932cc",
  darkred: "8b0000",
  darksalmon: "e9967a",
  darkseagreen: "8fbc8f",
  darkslateblue: "483d8b",
  darkslategray: "2f4f4f",
  darkslategrey: "2f4f4f",
  darkturquoise: "00ced1",
  darkviolet: "9400d3",
  deeppink: "ff1493",
  deepskyblue: "00bfff",
  dimgray: "696969",
  dimgrey: "696969",
  dodgerblue: "1e90ff",
  firebrick: "b22222",
  floralwhite: "fffaf0",
  forestgreen: "228b22",
  fuchsia: "ff00ff",
  gainsboro: "dcdcdc",
  ghostwhite: "f8f8ff",
  gold: "ffd700",
  goldenrod: "daa520",
  gray: "808080",
  green: "008000",
  greenyellow: "adff2f",
  grey: "808080",
  honeydew: "f0fff0",
  hotpink: "ff69b4",
  indianred: "cd5c5c",
  indigo: "4b0082",
  ivory: "fffff0",
  khaki: "f0e68c",
  lavender: "e6e6fa",
  lavenderblush: "fff0f5",
  lawngreen: "7cfc00",
  lemonchiffon: "fffacd",
  lightblue: "add8e6",
  lightcoral: "f08080",
  lightcyan: "e0ffff",
  lightgoldenrodyellow: "fafad2",
  lightgray: "d3d3d3",
  lightgreen: "90ee90",
  lightgrey: "d3d3d3",
  lightpink: "ffb6c1",
  lightsalmon: "ffa07a",
  lightseagreen: "20b2aa",
  lightskyblue: "87cefa",
  lightslategray: "778899",
  lightslategrey: "778899",
  lightsteelblue: "b0c4de",
  lightyellow: "ffffe0",
  lime: "00ff00",
  limegreen: "32cd32",
  linen: "faf0e6",
  magenta: "ff00ff",
  maroon: "800000",
  mediumaquamarine: "66cdaa",
  mediumblue: "0000cd",
  mediumorchid: "ba55d3",
  mediumpurple: "9370db",
  mediumseagreen: "3cb371",
  mediumslateblue: "7b68ee",
  mediumspringgreen: "00fa9a",
  mediumturquoise: "48d1cc",
  mediumvioletred: "c71585",
  midnightblue: "191970",
  mintcream: "f5fffa",
  mistyrose: "ffe4e1",
  moccasin: "ffe4b5",
  navajowhite: "ffdead",
  navy: "000080",
  oldlace: "fdf5e6",
  olive: "808000",
  olivedrab: "6b8e23",
  orange: "ffa500",
  orangered: "ff4500",
  orchid: "da70d6",
  palegoldenrod: "eee8aa",
  palegreen: "98fb98",
  paleturquoise: "afeeee",
  palevioletred: "db7093",
  papayawhip: "ffefd5",
  peachpuff: "ffdab9",
  peru: "cd853f",
  pink: "ffc0cb",
  plum: "dda0dd",
  powderblue: "b0e0e6",
  purple: "800080",
  rebeccapurple: "663399",
  red: "ff0000",
  rosybrown: "bc8f8f",
  royalblue: "4169e1",
  saddlebrown: "8b4513",
  salmon: "fa8072",
  sandybrown: "f4a460",
  seagreen: "2e8b57",
  seashell: "fff5ee",
  sienna: "a0522d",
  silver: "c0c0c0",
  skyblue: "87ceeb",
  slateblue: "6a5acd",
  slategray: "708090",
  slategrey: "708090",
  snow: "fffafa",
  springgreen: "00ff7f",
  steelblue: "4682b4",
  tan: "d2b48c",
  teal: "008080",
  thistle: "d8bfd8",
  tomato: "ff6347",
  turquoise: "40e0d0",
  violet: "ee82ee",
  wheat: "f5deb3",
  white: "ffffff",
  whitesmoke: "f5f5f5",
  yellow: "ffff00",
  yellowgreen: "9acd32",
};

// ---- reading

/**
 * Trims what usually comes along with a pasted color: quotes, a CSS
 * declaration around it (`fill: #fff;`), `!important`, and case.
 */
function clean(text: string): string {
  let value = text.trim().toLowerCase();
  value = value.replace(/^["'`]+|["'`]+$/g, "").trim();
  value = value.replace(/[;,]+$/, "").trim();
  value = value.replace(/\s*!important\s*$/, "");
  const declaration = /^[a-z-]+\s*:\s*(.+)$/.exec(value);
  if (declaration?.[1] !== undefined) value = declaration[1].trim();
  return value.replace(/[;,]+$/, "").trim();
}

function fromRgba(rgba: Rgba, explicitAlpha: boolean): ParsedColor {
  const rounded = {
    r: Math.round(rgba.r),
    g: Math.round(rgba.g),
    b: Math.round(rgba.b),
    a: Math.round(clamp(rgba.a, 0, 1) * 255) / 255,
  };
  return {
    value: rgbaToHex(rounded),
    space: "srgb",
    rgba: rounded,
    explicitAlpha,
  };
}

/**
 * Reads any color a person types or pastes, or `undefined` when the text
 * is not a color. Hex may have any number of leading `#` (or none, or
 * `0x`), spaces between pairs, and one, two, three, four, six or eight
 * digits. `rgb()`, `hsl()` and `hwb()` become hex; `oklch()` and `oklab()`
 * stay OKLCH.
 */
export function readColor(text: string): ParsedColor | undefined {
  const value = clean(text);
  if (value === "") return undefined;

  if (value === "transparent") {
    return fromRgba({ r: 0, g: 0, b: 0, a: 0 }, true);
  }
  const named = NAMED[value];
  if (named !== undefined) {
    const rgba = hexDigits(named);
    return rgba && fromRgba(rgba, false);
  }

  const functional = /^([a-z]+)\s*\((.*)\)$/.exec(value);
  if (functional) {
    const read = readFunctional(functional[1] ?? "", functional[2] ?? "");
    if (read === undefined) return undefined;
    const numbers = [
      ...Object.values(read.rgba),
      ...(read.oklch ? Object.values(read.oklch) : []),
    ];
    if (!numbers.every(Number.isFinite)) return undefined;
    if (read.oklch) {
      return {
        value: formatOklch(read.oklch),
        space: "oklch",
        rgba: read.rgba,
        oklch: read.oklch,
        explicitAlpha: read.explicitAlpha,
      };
    }
    return fromRgba(read.rgba, read.explicitAlpha);
  }

  // `255, 218, 97` copied out of a color tool's RGB fields.
  if (/^\d{1,3}(\s*,\s*\d{1,3}){2}$/.test(value)) {
    return readColor(`rgb(${value})`);
  }

  const digits = value
    .replace(/^0x/, "")
    .replace(/^#+/, "")
    .replace(/\s+/g, "");
  const rgba = hexDigits(digits);
  if (rgba === undefined) return undefined;
  return fromRgba(rgba, digits.length === 4 || digits.length === 8);
}

/** The canonical value for any color text, or `undefined`. */
export function normalizeColor(text: string): string | undefined {
  return readColor(text)?.value;
}

/** The color as sRGB, transparent black when it can't be read. */
export function colorToRgba(value: string): Rgba {
  return readColor(value)?.rgba ?? { r: 0, g: 0, b: 0, a: 0 };
}

/** The alpha of a color, from 0 to 1. */
export function colorAlpha(value: string): number {
  const parsed = readColor(value);
  if (parsed === undefined) return 1;
  return parsed.oklch?.a ?? parsed.rgba.a;
}

/** The same color with a new alpha, in the same color space. */
export function withAlpha(parsed: ParsedColor, alpha: number): string {
  const a = clamp(alpha, 0, 1);
  if (parsed.oklch) return formatOklch({ ...parsed.oklch, a });
  return rgbaToHex({ ...parsed.rgba, a });
}

/**
 * The color without its alpha, as a hex field shows it next to a separate
 * alpha field: `#ffda61` or `oklch(0.9 0.12 90)`.
 */
export function opaqueText(parsed: ParsedColor): string {
  return withAlpha(parsed, 1);
}

/**
 * The value a color edit stores. A typed color without its own alpha keeps
 * the alpha the field had, as Figma's hex field keeps the opacity beside it.
 */
export function applyTypedColor(
  typed: ParsedColor,
  currentAlpha: number | undefined,
): string {
  if (typed.explicitAlpha || currentAlpha === undefined) return typed.value;
  return withAlpha(typed, currentAlpha);
}

/** An HSV color as a stored value, in the color space it should keep. */
export function hsvToValue(hsva: Hsva, space: ColorSpace): string {
  const rgba = hsvToRgb(hsva);
  if (space === "oklch") return formatOklch(rgbToOklch(rgba));
  return rgbaToHex({
    r: Math.round(rgba.r),
    g: Math.round(rgba.g),
    b: Math.round(rgba.b),
    a: Math.round(hsva.a * 255) / 255,
  });
}

/** CSS for a swatch: any stored value draws as itself. */
export function swatchCss(value: string | undefined): string {
  if (value === undefined) return "transparent";
  return readColor(value)?.value ?? value;
}

/** Alpha as the whole percent a field shows: 0.5 reads 50. */
export function alphaPercent(alpha: number): number {
  return Math.round(clamp(alpha, 0, 1) * 100);
}
