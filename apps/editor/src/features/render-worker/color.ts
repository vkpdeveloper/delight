// Turns the browser's computed colors into sRGB channels. Computed values
// can be in any color space (a token in `oklch()` stays `oklch()`), so a
// 1×1 canvas does the conversion; plain `rgb()` is read directly where no
// canvas is available.

import type { Rgba } from "./types";

export const TRANSPARENT: Rgba = { r: 0, g: 0, b: 0, a: 0 };
export const WHITE: Rgba = { r: 255, g: 255, b: 255, a: 1 };

const RGB =
  /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i;

/** Reads `rgb()` and `rgba()` in either syntax. */
export function parseRgb(value: string): Rgba | undefined {
  const match = RGB.exec(value.trim());
  if (!match) return undefined;
  const [, r, g, b, alpha] = match;
  let a = 1;
  if (alpha !== undefined) {
    a = alpha.endsWith("%")
      ? Number.parseFloat(alpha) / 100
      : Number.parseFloat(alpha);
  }
  return {
    r: Number.parseFloat(r ?? "0"),
    g: Number.parseFloat(g ?? "0"),
    b: Number.parseFloat(b ?? "0"),
    a: Number.isFinite(a) ? Math.min(1, Math.max(0, a)) : 1,
  };
}

/** Converts any CSS color a document computed into sRGB channels. */
export function colorReader(doc: Document): (value: string) => Rgba {
  const cache = new Map<string, Rgba>();
  let context: CanvasRenderingContext2D | null | undefined;
  return (value) => {
    const known = cache.get(value);
    if (known) return known;
    let color: Rgba | undefined;
    if (value === "" || value === "transparent") color = TRANSPARENT;
    else color = parseRgb(value);
    if (!color) {
      if (context === undefined) {
        try {
          const canvas = doc.createElement("canvas");
          canvas.width = 1;
          canvas.height = 1;
          context = canvas.getContext("2d", { willReadFrequently: true });
        } catch {
          context = null;
        }
      }
      if (context) {
        context.clearRect(0, 0, 1, 1);
        context.fillStyle = "#000";
        context.fillStyle = value;
        context.fillRect(0, 0, 1, 1);
        const [r = 0, g = 0, b = 0, a = 0] = context.getImageData(
          0,
          0,
          1,
          1,
        ).data;
        color = { r, g, b, a: a / 255 };
      }
    }
    const result = color ?? TRANSPARENT;
    cache.set(value, result);
    return result;
  };
}

/** Paints `top` over an opaque `below`. */
export function over(top: Rgba, below: Rgba): Rgba {
  const a = Math.min(1, Math.max(0, top.a));
  const mix = (t: number, b: number) => t * a + b * (1 - a);
  return {
    r: mix(top.r, below.r),
    g: mix(top.g, below.g),
    b: mix(top.b, below.b),
    a: 1,
  };
}
