// Arithmetic typed into a number field, as Figma reads it: `12*2`, `100/3`,
// `(8 + 4) * 2`, `-4`, `16px + 8`. Numbers may carry a unit suffix, and
// every unit in one expression must be the same. No `eval`: a small parser
// reads only numbers, units, `+ - * /` (and `× ÷ −`), and parentheses.

type Operator = "+" | "-" | "*" | "/";

type Token =
  | { kind: "number"; value: number; unit?: string }
  | { kind: "op"; value: Operator }
  | { kind: "paren"; value: "(" | ")" };

const OPERATORS: Record<string, Operator> = {
  "+": "+",
  "-": "-",
  "−": "-",
  "*": "*",
  "×": "*",
  x: "*",
  "/": "/",
  "÷": "/",
};

const NUMBER = /^(?:\d+\.?\d*|\.\d+)/;

function tokenize(text: string, units: readonly string[]): Token[] | undefined {
  const tokens: Token[] = [];
  let at = 0;
  while (at < text.length) {
    const char = text.charAt(at);
    if (/\s/.test(char)) {
      at += 1;
      continue;
    }
    const number = NUMBER.exec(text.slice(at));
    if (number) {
      at += number[0].length;
      // A unit may follow after a space, as in `16 px`.
      const rest = text.slice(at);
      const gap = /^\s*/.exec(rest)?.[0].length ?? 0;
      const unit = units.find((suffix) => rest.slice(gap).startsWith(suffix));
      if (unit !== undefined) at += gap + unit.length;
      tokens.push({ kind: "number", value: Number(number[0]), unit });
      continue;
    }
    if (char === "(" || char === ")") {
      tokens.push({ kind: "paren", value: char });
      at += 1;
      continue;
    }
    const operator = OPERATORS[char];
    if (operator === undefined) return undefined;
    tokens.push({ kind: "op", value: operator });
    at += 1;
  }
  return tokens;
}

export interface ArithmeticResult {
  value: number;
  /** The one unit suffix the expression used, if any. */
  unit?: string;
}

/**
 * Evaluates arithmetic with optional unit suffixes from `units` (put longer
 * suffixes first, so `rem` wins over `em`). Returns `undefined` for anything
 * that isn't a complete expression, mixes units, or divides by zero.
 */
export function evaluateArithmetic(
  text: string,
  units: readonly string[] = [],
): ArithmeticResult | undefined {
  const tokens = tokenize(text.trim().toLowerCase(), units);
  if (tokens === undefined || tokens.length === 0) return undefined;
  let at = 0;
  let unit: string | undefined;
  let failed = false;

  const expression = (): number => {
    let value = term();
    for (;;) {
      const token = tokens[at];
      if (token?.kind !== "op" || (token.value !== "+" && token.value !== "-"))
        return value;
      at += 1;
      const right = term();
      value = token.value === "+" ? value + right : value - right;
    }
  };

  const term = (): number => {
    let value = factor();
    for (;;) {
      const token = tokens[at];
      if (token?.kind !== "op" || (token.value !== "*" && token.value !== "/"))
        return value;
      at += 1;
      const right = factor();
      if (token.value === "/" && right === 0) failed = true;
      value = token.value === "*" ? value * right : value / right;
    }
  };

  const factor = (): number => {
    const token = tokens[at];
    if (token === undefined) {
      failed = true;
      return 0;
    }
    at += 1;
    if (token.kind === "op" && (token.value === "-" || token.value === "+")) {
      const value = factor();
      return token.value === "-" ? -value : value;
    }
    if (token.kind === "number") {
      if (token.unit !== undefined) {
        if (unit !== undefined && unit !== token.unit) failed = true;
        unit = token.unit;
      }
      return token.value;
    }
    if (token.kind === "paren" && token.value === "(") {
      const value = expression();
      const close = tokens[at];
      if (close?.kind !== "paren" || close.value !== ")") failed = true;
      at += 1;
      return value;
    }
    failed = true;
    return 0;
  };

  const value = expression();
  if (failed || at !== tokens.length || !Number.isFinite(value)) {
    return undefined;
  }
  return unit === undefined ? { value } : { value, unit };
}
