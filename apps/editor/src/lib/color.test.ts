import { describe, expect, it } from "vitest";
import {
  alphaPercent,
  applyTypedColor,
  colorAlpha,
  hsvToRgb,
  hsvToValue,
  normalizeColor,
  oklchToRgb,
  opaqueText,
  readColor,
  rgbaToHex,
  rgbToHsv,
  rgbToOklch,
  withAlpha,
} from "./color";

function read(text: string) {
  const parsed = readColor(text);
  if (parsed === undefined) throw new Error(`not a color: ${text}`);
  return parsed;
}

describe("readColor", () => {
  it("reads hex with any number of leading #, or none", () => {
    for (const text of [
      "ffda61",
      "#ffda61",
      "##ffda61",
      "###ffda61",
      "#FFDA61",
      " #ffda61 ",
      "# ffda61",
      "0xffda61",
      "ff da 61",
    ]) {
      expect(normalizeColor(text)).toBe("#ffda61");
    }
  });

  it("widens short hex, and repeats one or two digits like Figma", () => {
    expect(normalizeColor("fda")).toBe("#ffddaa");
    expect(normalizeColor("#abc")).toBe("#aabbcc");
    expect(normalizeColor("e")).toBe("#eeeeee");
    expect(normalizeColor("e5")).toBe("#e5e5e5");
    expect(normalizeColor("#fda8")).toBe("#ffddaa88");
    expect(normalizeColor("#ffda6180")).toBe("#ffda6180");
  });

  it("drops a full alpha from hex", () => {
    expect(normalizeColor("#ffda61ff")).toBe("#ffda61");
  });

  it("refuses text that is not a color", () => {
    for (const text of [
      "",
      "#",
      "##",
      "ffda6",
      "ffda611",
      "zzz",
      "#ggg",
      "rgb(1, 2)",
      "rgb(a, b, c)",
      "hsl()",
      "oklch(0.5 0.1)",
      "wide",
      "#ffda61 #000",
      "rgb(1e999 0 0)",
      "hsl(1e999 50% 50%)",
      "hsl(1e999deg 50% 50%)",
      "oklch(0.5 0.1 1e999)",
    ]) {
      expect(readColor(text), text).toBeUndefined();
    }
  });

  it("reads rgb() in both syntaxes and turns it into hex", () => {
    expect(normalizeColor("rgb(255, 218, 97)")).toBe("#ffda61");
    expect(normalizeColor("rgb(255 218 97)")).toBe("#ffda61");
    expect(normalizeColor("RGBA(255, 218, 97, 0.5)")).toBe("#ffda6180");
    expect(normalizeColor("rgb(255 218 97 / 50%)")).toBe("#ffda6180");
    expect(normalizeColor("rgb(100%, 0%, 0%)")).toBe("#ff0000");
    expect(normalizeColor("255, 218, 97")).toBe("#ffda61");
  });

  it("reads hsl() and hwb()", () => {
    expect(normalizeColor("hsl(0, 100%, 50%)")).toBe("#ff0000");
    expect(normalizeColor("hsl(120deg 100% 25%)")).toBe("#008000");
    expect(normalizeColor("hsla(240, 100%, 50%, 0.25)")).toBe("#0000ff40");
    expect(normalizeColor("hsl(0.5turn 100% 50%)")).toBe("#00ffff");
    expect(normalizeColor("hwb(0 0% 0%)")).toBe("#ff0000");
    expect(normalizeColor("hwb(0 50% 50%)")).toBe("#808080");
  });

  it("keeps OKLCH as OKLCH, tidied", () => {
    expect(normalizeColor("oklch(0.6 0.2 270)")).toBe("oklch(0.6 0.2 270)");
    expect(normalizeColor("OKLCH(62% 0.2 270deg)")).toBe("oklch(0.62 0.2 270)");
    expect(normalizeColor("oklch(0.55 0.2 277 / 0.9)")).toBe(
      "oklch(0.55 0.2 277 / 0.9)",
    );
    expect(normalizeColor("oklch(0.55 0.2 277 / 100%)")).toBe(
      "oklch(0.55 0.2 277)",
    );
    expect(read("oklch(0.55 0.2 277)").space).toBe("oklch");
  });

  it("turns OKLab into OKLCH", () => {
    expect(normalizeColor("oklab(0.5 0 0)")).toBe("oklch(0.5 0 0)");
  });

  it("reads names, transparent and pasted CSS", () => {
    expect(normalizeColor("white")).toBe("#ffffff");
    expect(normalizeColor("RebeccaPurple")).toBe("#663399");
    expect(normalizeColor("transparent")).toBe("#00000000");
    expect(normalizeColor("color: #ffda61;")).toBe("#ffda61");
    expect(normalizeColor("background-color: rgb(255 218 97);")).toBe(
      "#ffda61",
    );
    expect(normalizeColor('"#ffda61"')).toBe("#ffda61");
    expect(normalizeColor("#ffda61 !important")).toBe("#ffda61");
    expect(normalizeColor("color: #fff !important;")).toBe("#ffffff");
    expect(normalizeColor("color: #fff !important ;")).toBe("#ffffff");
  });

  it("knows whether the text named an alpha", () => {
    expect(read("#ffda61").explicitAlpha).toBe(false);
    expect(read("#ffda6180").explicitAlpha).toBe(true);
    expect(read("rgb(1 2 3 / 1)").explicitAlpha).toBe(true);
    expect(read("oklch(0.5 0.1 20)").explicitAlpha).toBe(false);
  });
});

describe("alpha", () => {
  it("reads and sets alpha in the color's own space", () => {
    expect(colorAlpha("#ffda6180")).toBeCloseTo(0.502, 3);
    expect(colorAlpha("oklch(0.5 0.1 20 / 0.25)")).toBe(0.25);
    expect(withAlpha(read("#ffda61"), 0.5)).toBe("#ffda6180");
    expect(withAlpha(read("oklch(0.5 0.1 20)"), 0.5)).toBe(
      "oklch(0.5 0.1 20 / 0.5)",
    );
    expect(opaqueText(read("#ffda6180"))).toBe("#ffda61");
    expect(alphaPercent(128 / 255)).toBe(50);
  });

  it("keeps the field's alpha when a typed color names none", () => {
    expect(applyTypedColor(read("00ff00"), 0.5)).toBe("#00ff0080");
    expect(applyTypedColor(read("#00ff0040"), 0.5)).toBe("#00ff0040");
    expect(applyTypedColor(read("00ff00"), undefined)).toBe("#00ff00");
  });
});

describe("conversions", () => {
  it("round-trips sRGB through HSV", () => {
    const rgba = { r: 255, g: 218, b: 97, a: 1 };
    const back = hsvToRgb(rgbToHsv(rgba));
    expect(rgbaToHex(back)).toBe("#ffda61");
  });

  it("keeps the hue of greys so the picker does not jump", () => {
    expect(rgbToHsv({ r: 128, g: 128, b: 128, a: 1 }, { hue: 200 }).h).toBe(
      200,
    );
  });

  it("turns OKLCH into sRGB and back", () => {
    expect(rgbaToHex(oklchToRgb({ l: 1, c: 0, h: 0, a: 1 }))).toBe("#ffffff");
    expect(rgbaToHex(oklchToRgb({ l: 0, c: 0, h: 0, a: 1 }))).toBe("#000000");
    const indigo = { r: 79, g: 70, b: 229, a: 1 };
    expect(rgbaToHex(oklchToRgb(rgbToOklch(indigo)))).toBe("#4f46e5");
  });

  it("writes a picked color in the space it should keep", () => {
    const hsva = rgbToHsv({ r: 255, g: 0, b: 0, a: 1 });
    expect(hsvToValue(hsva, "srgb")).toBe("#ff0000");
    expect(hsvToValue({ ...hsva, a: 0.5 }, "srgb")).toBe("#ff000080");
    expect(hsvToValue(hsva, "oklch")).toMatch(/^oklch\(0\.628 0\.2577 29\.2/);
  });
});
