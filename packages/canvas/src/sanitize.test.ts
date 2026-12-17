import { describe, expect, it } from "vitest";
import { safeAttrs, safeStyle, safeTag, safeUrl } from "./sanitize";

describe("safeTag", () => {
  it("allows HTML and SVG layout tags and falls back to div", () => {
    expect(safeTag("SECTION")).toBe("section");
    expect(safeTag("path")).toBe("path");
    expect(safeTag("script")).toBe("div");
    expect(safeTag("iframe")).toBe("div");
    expect(safeTag(undefined)).toBe("div");
  });
});

describe("safeUrl", () => {
  it("allows web links, mail, phone and relative paths", () => {
    expect(safeUrl("https://example.com/a", false)).toBe(
      "https://example.com/a",
    );
    expect(safeUrl("mailto:a@example.com", false)).toBe("mailto:a@example.com");
    expect(safeUrl("/images/a.png", true)).toBe("/images/a.png");
  });

  it("blocks script links, even with hidden characters", () => {
    expect(safeUrl("javascript:alert(1)", false)).toBeNull();
    expect(safeUrl(" jav\tascript:alert(1)", false)).toBeNull();
    expect(safeUrl("JAVASCRIPT:alert(1)", true)).toBeNull();
    expect(safeUrl("vbscript:x", true)).toBeNull();
  });

  it("allows inline images only where images load", () => {
    const png = "data:image/png;base64,AAAA";
    expect(safeUrl(png, true)).toBe(png);
    expect(safeUrl(png, false)).toBeNull();
    expect(safeUrl("data:text/html;base64,AAAA", true)).toBeNull();
  });
});

describe("safeStyle", () => {
  it("keeps ordinary styles and custom properties", () => {
    expect(
      safeStyle({ padding: 8, backgroundColor: "#fff", "--accent": "red" }),
    ).toEqual({ padding: 8, backgroundColor: "#fff", "--accent": "red" });
  });

  it("drops styles that could run code or load pages", () => {
    expect(
      safeStyle({
        width: "expression(alert(1))",
        backgroundImage: "url(javascript:alert(1))",
        background: "url('https://example.com/a.png')",
        "font-size": 12,
        height: Number.NaN,
      }),
    ).toEqual({ background: "url('https://example.com/a.png')" });
  });
});

describe("safeAttrs", () => {
  it("drops event handlers and attributes the tag doesn't take", () => {
    expect(
      safeAttrs({
        tag: "button",
        attrs: { onclick: "alert(1)", type: "submit", href: "/x", title: "Go" },
      }),
    ).toEqual({ type: "submit", title: "Go" });
  });

  it("maps form values to defaults so inputs stay editable", () => {
    expect(
      safeAttrs({
        tag: "input",
        attrs: { value: "hi", checked: "true", disabled: "false" },
      }),
    ).toEqual({ defaultValue: "hi", defaultChecked: true, disabled: false });
  });

  it("checks link and image addresses and decodes images off the main thread", () => {
    expect(safeAttrs({ tag: "a", attrs: { href: "javascript:x" } })).toEqual(
      {},
    );
    expect(
      safeAttrs({ tag: "img", attrs: { src: "/a.png", alt: "A" } }),
    ).toEqual({
      src: "/a.png",
      alt: "A",
      decoding: "async",
      draggable: "false",
    });
  });

  it("keeps aria attributes and maps SVG names", () => {
    expect(
      safeAttrs({
        tag: "svg",
        attrs: {
          viewbox: "0 0 24 24",
          "stroke-width": "2",
          "aria-hidden": "true",
        },
      }),
    ).toEqual({
      viewBox: "0 0 24 24",
      strokeWidth: "2",
      "aria-hidden": "true",
    });
  });
});
