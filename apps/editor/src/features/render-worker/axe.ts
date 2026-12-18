// Runs axe-core on a drawn artboard. The preview frame allows no script of
// its own, so axe runs in a scratch copy of that document: the same styles,
// the same elements, laid out at the same width, in a frame that is never
// shown and is removed afterwards.

import type { NodeId } from "@delight/protocol";
import type { AxeViolation } from "./types";

/** The axe-core rules whose findings Delight reports. */
export const AXE_RULES = [
  "area-alt",
  "aria-command-name",
  "aria-dialog-name",
  "aria-input-field-name",
  "aria-meter-name",
  "aria-progressbar-name",
  "aria-toggle-field-name",
  "aria-tooltip-name",
  "button-name",
  "image-alt",
  "input-button-name",
  "input-image-alt",
  "label",
  "link-name",
  "object-alt",
  "role-img-alt",
  "select-name",
  "summary-name",
  "svg-img-alt",
  "target-size",
] as const;

const AXE_TIMEOUT_MS = 15_000;

/** What axe-core returns for one violation, as far as Delight reads it. */
export interface AxeResult {
  id: string;
  impact?: string | null;
  help: string;
  nodes: { element?: Element; failureSummary?: string }[];
}

interface AxeApi {
  run(
    context: Element,
    options: Record<string, unknown>,
  ): Promise<{ violations: AxeResult[] }>;
  getRules(): { ruleId: string }[];
}

/** Ties each finding to the node that drew the failing element. */
export function toViolations(results: readonly AxeResult[]): AxeViolation[] {
  return results.map((result) => ({
    id: result.id,
    ...(result.impact ? { impact: result.impact } : {}),
    help: result.help,
    nodes: result.nodes.map((node) => {
      const owner = node.element?.closest?.("[data-node-id]");
      const nodeId = owner?.getAttribute("data-node-id") as NodeId | null;
      return {
        ...(nodeId ? { nodeId } : {}),
        summary: (node.failureSummary ?? "").replace(/\s+/g, " ").trim(),
      };
    }),
  }));
}

let axeSource: Promise<string> | undefined;

/** The bundled axe-core script, loaded once, on first use. */
function loadAxe(): Promise<string> {
  axeSource ??= import("axe-core/axe.min.js?raw").then(
    (module) => module.default,
  );
  return axeSource;
}

function withTimeout<T>(
  work: Promise<T>,
  ms: number,
  what: string,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`${what} took too long`)),
      ms,
    );
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function copyAttributes(from: Element, to: Element): void {
  for (const attribute of Array.from(from.attributes)) {
    to.setAttribute(attribute.name, attribute.value);
  }
}

/**
 * Checks the artboard drawn in `source` with axe-core, at `width`. Resolves
 * with the violations, or with why axe-core couldn't run.
 */
export async function runAxe(
  source: Document,
  width: number,
  height: number,
): Promise<{ violations: AxeViolation[] } | { error: string }> {
  const host = document;
  const frame = host.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.setAttribute("sandbox", "allow-same-origin allow-scripts");
  frame.tabIndex = -1;
  frame.title = "Accessibility check";
  Object.assign(frame.style, {
    position: "fixed",
    left: "-100000px",
    top: "0",
    width: `${width}px`,
    height: `${height}px`,
    border: "0",
    pointerEvents: "none",
  });
  try {
    const script = await loadAxe();
    host.body.append(frame);
    const doc = frame.contentDocument;
    const view = frame.contentWindow as (Window & { axe?: AxeApi }) | null;
    if (!doc || !view) return { error: "the check frame didn't open" };

    copyAttributes(source.documentElement, doc.documentElement);
    for (const style of Array.from(source.head.querySelectorAll("style"))) {
      const copy = doc.createElement("style");
      copy.textContent = style.textContent;
      doc.head.append(copy);
    }
    copyAttributes(source.body, doc.body);
    doc.body.innerHTML = source.body.innerHTML;

    const runner = doc.createElement("script");
    runner.textContent = script;
    doc.head.append(runner);
    const axe = view.axe;
    if (!axe) return { error: "axe-core didn't load" };

    const available = new Set(axe.getRules().map((rule) => rule.ruleId));
    const rules = AXE_RULES.filter((rule) => available.has(rule));
    const root = doc.body.querySelector("[data-artboard-id]") ?? doc.body;
    const results = await withTimeout(
      axe.run(root, {
        runOnly: { type: "rule", values: rules },
        resultTypes: ["violations"],
        elementRef: true,
      }),
      AXE_TIMEOUT_MS,
      "axe-core",
    );
    return { violations: toViolations(results.violations) };
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    frame.remove();
  }
}
