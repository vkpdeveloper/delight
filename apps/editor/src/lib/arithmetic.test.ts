import { describe, expect, it } from "vitest";
import { evaluateArithmetic } from "./arithmetic";

const value = (text: string, units: readonly string[] = []) =>
  evaluateArithmetic(text, units)?.value;

describe("evaluateArithmetic", () => {
  it("reads plain numbers", () => {
    expect(value("16")).toBe(16);
    expect(value(" 1.5 ")).toBe(1.5);
    expect(value(".5")).toBe(0.5);
    expect(value("-4")).toBe(-4);
  });

  it("does sums the way Figma's fields do", () => {
    expect(value("12*2")).toBe(24);
    expect(value("12 x 2")).toBe(24);
    expect(value("12×2")).toBe(24);
    expect(value("100/3")).toBeCloseTo(33.3333, 4);
    expect(value("100÷4")).toBe(25);
    expect(value("8+4*2")).toBe(16);
    expect(value("(8 + 4) * 2")).toBe(24);
    expect(value("10 − 3")).toBe(7);
    expect(value("-(2+3)")).toBe(-5);
  });

  it("keeps one unit through a sum", () => {
    const units = ["rem", "px", "em", "%"];
    expect(evaluateArithmetic("16px + 8", units)).toEqual({
      value: 24,
      unit: "px",
    });
    expect(evaluateArithmetic("1.5rem*2", units)).toEqual({
      value: 3,
      unit: "rem",
    });
    expect(evaluateArithmetic("50%", units)).toEqual({
      value: 50,
      unit: "%",
    });
    expect(evaluateArithmetic("16 px", units)).toEqual({
      value: 16,
      unit: "px",
    });
    expect(evaluateArithmetic("1rem + 2px", units)).toBeUndefined();
  });

  it("refuses anything that isn't a complete sum", () => {
    expect(value("")).toBeUndefined();
    expect(value("wide")).toBeUndefined();
    expect(value("12*")).toBeUndefined();
    expect(value("(1+2")).toBeUndefined();
    expect(value("1+2)")).toBeUndefined();
    expect(value("4/0")).toBeUndefined();
    expect(value("alert(1)")).toBeUndefined();
  });
});
