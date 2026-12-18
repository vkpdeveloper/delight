// Runs the golden cases in crates/tailwind/fixtures/cases.json. The Rust
// crate runs the same file, so both languages map classes the same way.

import * as fs from "node:fs";
import { fileURLToPath } from "node:url";
import { LibrarySchema, PropValueSchema } from "@delight/protocol";
import { describe, expect, it } from "vitest";
import {
  applyClass,
  classesToProps,
  classify,
  type PropMap,
  propsToClasses,
  propToClass,
  sameValue,
  TailwindError,
  Theme,
} from "../src/index";

interface Case {
  theme: string;
  op: string;
  expect: Record<string, unknown>;
  classes?: string;
  class?: string;
  breakpoint?: string | null;
  props?: Record<string, unknown>;
  key?: string;
  value?: unknown;
  original?: string;
}

interface Fixture {
  themes: Record<string, { library?: unknown; modes?: Record<string, string> }>;
  cases: Case[];
}

const FIXTURE: Fixture = JSON.parse(
  fs.readFileSync(
    fileURLToPath(
      new URL("../../../crates/tailwind/fixtures/cases.json", import.meta.url),
    ),
    "utf8",
  ),
);

const THEMES = new Map(
  Object.entries(FIXTURE.themes).map(([name, spec]) => [
    name,
    spec.library === undefined
      ? Theme.tailwindDefault()
      : Theme.fromLibrary(LibrarySchema.parse(spec.library), spec.modes ?? {}),
  ]),
);

function props(value: unknown): PropMap {
  const out: PropMap = {};
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    out[key] = PropValueSchema.parse(v);
  }
  return out;
}

/** The value as JSON would carry it, without `undefined` fields. */
function json(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}

function checkProps(run: () => PropMap, expected: Record<string, unknown>) {
  if (expected.error !== undefined) {
    let code: unknown;
    try {
      const actual = run();
      code = { props: actual };
    } catch (error) {
      if (!(error instanceof TailwindError)) throw error;
      code = error.code;
    }
    expect(code).toEqual(expected.error);
    return;
  }
  const actual = run();
  const want = props(expected.props);
  expect(Object.keys(actual).sort()).toEqual(Object.keys(want).sort());
  for (const [key, value] of Object.entries(want)) {
    const have = actual[key];
    if (have === undefined || !sameValue(have, value)) {
      expect({ [key]: have }).toEqual({ [key]: value });
    }
  }
}

describe("golden cases", () => {
  it("has cases", () => {
    expect(FIXTURE.cases.length).toBeGreaterThan(0);
  });

  for (const [index, c] of FIXTURE.cases.entries()) {
    const label = c.classes ?? c.class ?? c.key ?? "";
    it(`case ${index} (${c.op} on ${c.theme}) ${label}`, () => {
      const theme = THEMES.get(c.theme);
      if (theme === undefined) throw new Error(`no theme ${c.theme}`);
      switch (c.op) {
        case "toProps":
          checkProps(
            () => classesToProps(c.classes as string, theme),
            c.expect,
          );
          break;
        case "applyClass":
          checkProps(() => {
            const node = props(c.props);
            applyClass(node, c.class as string, c.breakpoint, theme);
            return node;
          }, c.expect);
          break;
        case "classify":
          expect(json(classify(c.class as string, theme))).toEqual(c.expect);
          break;
        case "toClass":
          expect(
            json(
              propToClass(
                c.key as string,
                PropValueSchema.parse(c.value),
                theme,
                c.original,
              ),
            ),
          ).toEqual(c.expect);
          break;
        case "toClasses":
          expect(
            json(propsToClasses(props(c.props), theme, c.original)),
          ).toEqual(c.expect);
          break;
        default:
          throw new Error(`unknown op ${c.op}`);
      }
    });
  }
});
