// Splitting a class into its variants, utility, value and modifier, as
// Tailwind v4 writes them: `md:hover:-top-2`, `bg-primary/90`, `p-[18px]`,
// `w-(--sidebar-width)`, `text-sm/6`. Mirrors crates/tailwind/src/syntax.rs.

import { BREAKPOINTS } from "@delight/protocol";

/** A class split into variants and the utility. */
export interface ClassSyntax {
  /** Every variant prefix, in order (`md`, `hover`). */
  variants: string[];
  /** A leading or trailing `!`. */
  important: boolean;
  /** A leading `-`, as in `-top-2`. */
  negative: boolean;
  /** The utility without variants, `!` or `-`, such as `bg-primary/90`. */
  utility: string;
}

/** Splits `text` at `separator` where it is not inside brackets or parentheses. */
function splitTopLevel(text: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < text.length; index++) {
    const ch = text[index];
    if (ch === "[" || ch === "(") depth++;
    else if (ch === "]" || ch === ")") depth--;
    else if (ch === separator && depth === 0) {
      parts.push(text.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

const ALPHANUMERIC = /^[A-Za-z0-9]/;

/** Splits a class, or returns `undefined` when it is not a well-formed class. */
export function splitClass(className: string): ClassSyntax | undefined {
  if (className === "" || /\s/.test(className)) return undefined;
  const parts = splitTopLevel(className, ":");
  let utility = parts.pop() as string;
  if (parts.some((part) => part === "")) return undefined;
  let important = false;
  if (utility.startsWith("!")) {
    utility = utility.slice(1);
    important = true;
  } else if (utility.endsWith("!")) {
    utility = utility.slice(0, -1);
    important = true;
  }
  let negative = false;
  if (utility.startsWith("-")) {
    utility = utility.slice(1);
    negative = true;
  }
  if (!ALPHANUMERIC.test(utility)) return undefined;
  return { variants: parts, important, negative, utility };
}

/** Whether a variant is a responsive breakpoint (`sm` to `2xl`). */
export function isBreakpoint(variant: string): boolean {
  return BREAKPOINTS.some(([name]) => name === variant);
}

const STATE_VARIANTS = new Set([
  "hover",
  "focus",
  "focus-visible",
  "focus-within",
  "active",
  "visited",
  "target",
  "disabled",
  "enabled",
  "checked",
  "indeterminate",
  "default",
  "required",
  "optional",
  "valid",
  "invalid",
  "user-valid",
  "user-invalid",
  "in-range",
  "out-of-range",
  "placeholder-shown",
  "autofill",
  "read-only",
  "open",
  "inert",
  "first",
  "last",
  "only",
  "odd",
  "even",
  "first-of-type",
  "last-of-type",
  "only-of-type",
  "empty",
  "dark",
  "motion-safe",
  "motion-reduce",
  "contrast-more",
  "contrast-less",
  "print",
  "portrait",
  "landscape",
  "ltr",
  "rtl",
  "forced-colors",
  "starting",
  "before",
  "after",
  "placeholder",
  "file",
  "marker",
  "selection",
  "first-line",
  "first-letter",
  "backdrop",
  "details-content",
  "*",
  "**",
]);

const STATE_VARIANT_PREFIXES = [
  "group-",
  "peer-",
  "aria-",
  "data-",
  "has-",
  "not-",
  "in-",
  "supports-",
  "nth-",
  "max-",
  "min-",
  "@",
];

/**
 * Whether a variant is a state, pseudo-element or media variant Tailwind
 * knows (`hover`, `dark`, `aria-invalid`, `data-[state=open]`, `[&>svg]`).
 */
export function isStateVariant(variant: string): boolean {
  return (
    STATE_VARIANTS.has(variant) ||
    (variant.startsWith("[") && variant.endsWith("]")) ||
    STATE_VARIANT_PREFIXES.some(
      (prefix) => variant.length > prefix.length && variant.startsWith(prefix),
    )
  );
}

/** A utility's value. */
export type Value =
  /** A theme name or bare number: `4`, `primary`, `1.5`, `2xl`. */
  | { kind: "named"; name: string }
  /** `[...]`, with underscores turned into spaces and an optional type hint. */
  | { kind: "arbitrary"; hint: string | undefined; body: string }
  /** `(--name)` or `(hint:--name)`: a CSS variable. */
  | { kind: "var"; hint: string | undefined; name: string };

/** Splits a type hint such as `length:` off the front of an arbitrary value. */
function splitHint(text: string): [string | undefined, string] {
  const colon = text.indexOf(":");
  if (colon !== -1) {
    const hint = text.slice(0, colon);
    if (/^[a-z-]+$/.test(hint)) return [hint, text.slice(colon + 1)];
  }
  return [undefined, text];
}

/** Parses a value written after a utility root. */
export function parseValue(text: string): Value | undefined {
  if (text.startsWith("[") && text.endsWith("]") && text.length >= 2) {
    const inner = text.slice(1, -1);
    if (inner === "") return undefined;
    const [hint, body] = splitHint(inner);
    if (body === "") return undefined;
    return { kind: "arbitrary", hint, body: body.replaceAll("_", " ") };
  }
  if (text.startsWith("(") && text.endsWith(")") && text.length >= 2) {
    const [hint, name] = splitHint(text.slice(1, -1));
    if (!name.startsWith("--") || name.length < 3) return undefined;
    return { kind: "var", hint, name };
  }
  return /^[A-Za-z0-9._-]+$/.test(text)
    ? { kind: "named", name: text }
    : undefined;
}

/** Splits `value/modifier` at its last top-level slash. */
export function splitModifier(text: string): [string, string | undefined] {
  const parts = splitTopLevel(text, "/");
  if (parts.length < 2) return [text, undefined];
  const modifier = parts[parts.length - 1] as string;
  return [text.slice(0, text.length - modifier.length - 1), modifier];
}

/** The value of `var(--name)`, if the text is exactly that. */
export function cssVar(text: string): string | undefined {
  const trimmed = text.trim();
  if (!trimmed.startsWith("var(") || !trimmed.endsWith(")")) return undefined;
  const name = trimmed.slice(4, -1).trim();
  return name.startsWith("--") ? name : undefined;
}
