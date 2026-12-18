// Helpers for the accessibility pass: opening the live editor in a theme,
// running axe at WCAG 2.2 AA, walking the Tab order, and checking focus,
// target sizes and names the way a person using a keyboard, a screen reader
// or speech input would meet them.

import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page } from "@playwright/test";
import { ATOM, buttonLink, modKey } from "../layouts/support";
import { canvasNode, editorPath } from "../support/editor";
import {
  Agent,
  type Json,
  newId,
  type ProjectContext,
  px,
  str,
} from "../support/mcp";
import type { DelightServer } from "../support/server";

export { ATOM, buttonLink, canvasNode, editorPath, modKey };

export type Theme = "light" | "dark";
export const THEMES: readonly Theme[] = ["light", "dark"];

/** The two editor themes as people see them named. */
export const THEME_NAMES: Record<Theme, string> = {
  light: "Light",
  dark: "Dark",
};

// ---- opening the editor

/** Picks the editor theme before the page loads, as the menu would. */
export async function useTheme(page: Page, theme: Theme): Promise<void> {
  await page.addInitScript((value) => {
    try {
      window.localStorage.setItem("delight.editor-theme", value);
    } catch {
      // Storage off: the editor follows the system theme instead.
    }
  }, theme);
  await page.emulateMedia({ colorScheme: theme });
}

export async function expectTheme(page: Page, theme: Theme): Promise<void> {
  const dark = /(^|\s)dark(\s|$)/;
  if (theme === "dark") await expect(page.locator("html")).toHaveClass(dark);
  else await expect(page.locator("html")).not.toHaveClass(dark);
}

export interface OpenOptions {
  theme?: Theme;
  /** The editor path to open; the Button on Profile is selected by default. */
  path?: string;
}

/**
 * Opens the live editor in a theme and waits until the canvas shows the
 * seeded artboards (and the selected Button, when the link selects it).
 */
export async function openEditor(
  page: Page,
  server: DelightServer,
  { theme = "light", path = buttonLink() }: OpenOptions = {},
): Promise<void> {
  await useTheme(page, theme);
  await page.goto(server.baseUrl + path);
  await expect(page.getByRole("main", { name: "Canvas" })).toBeVisible();
  await expect(
    page.locator(".dl-artboard, .delight-artboard").first(),
  ).toBeVisible();
  if (path.includes(`node=${ATOM.button}`)) {
    await expect(canvasNode(page, ATOM.button)).toBeVisible();
  }
  await expectTheme(page, theme);
}

/** The editor at the Profile artboard with nothing selected. */
export function profileLink(): string {
  return editorPath(ATOM.project, {
    pageId: ATOM.page,
    artboardId: ATOM.profile,
  });
}

/** Puts keyboard focus on the canvas, the way the skip link does. */
export async function focusCanvas(page: Page): Promise<void> {
  await page.locator("#canvas").focus();
}

/**
 * Waits until every finite animation has finished, so axe and screenshots
 * see the screen at rest rather than halfway through a fade.
 */
export async function settle(page: Page): Promise<void> {
  await page
    .waitForFunction(
      () =>
        document.getAnimations().every((animation) => {
          if (animation.playState !== "running") return true;
          const timing = animation.effect?.getComputedTiming();
          return timing?.endTime === Number.POSITIVE_INFINITY;
        }),
      undefined,
      { timeout: 5_000 },
    )
    .catch(() => undefined);
  await page.evaluate(
    () =>
      new Promise<void>((done) =>
        requestAnimationFrame(() => requestAnimationFrame(() => done())),
      ),
  );
}

// ---- axe

/** Every WCAG 2.0, 2.1 and 2.2 rule at levels A and AA. */
export const AA_TAGS = [
  "wcag2a",
  "wcag2aa",
  "wcag21a",
  "wcag21aa",
  "wcag22a",
  "wcag22aa",
];

/**
 * The person's own design is not editor chrome: an artboard's content on
 * the canvas and the design drawn inside Preview are the project's, so
 * they are left out of the editor's scan. The artboard frames, the canvas
 * itself and everything around them are scanned.
 */
export const DESIGN_CONTENT = [
  ".dl-artboard > *",
  ".delight-artboard > *",
  "section[aria-label$=' artboard'] iframe",
];

export interface Finding {
  rule: string;
  impact: string;
  help: string;
  targets: string[];
}

/** Runs axe at WCAG 2.2 AA and returns its violations in a readable form. */
export async function axeFindings(page: Page): Promise<Finding[]> {
  let builder = new AxeBuilder({ page }).withTags(AA_TAGS);
  for (const selector of DESIGN_CONTENT) builder = builder.exclude(selector);
  const results = await builder.analyze();
  return results.violations.map((violation) => ({
    rule: violation.id,
    impact: violation.impact ?? "",
    help: violation.help,
    targets: violation.nodes.slice(0, 8).map((node) => {
      const target = node.target.map(String).join(" ");
      const why = (node.failureSummary ?? "")
        .split("\n")
        .slice(1, 3)
        .map((line) => line.trim())
        .join(" ");
      return why ? `${target}: ${why}` : target;
    }),
  }));
}

export async function expectNoAxeViolations(
  page: Page,
  where: string,
): Promise<void> {
  await settle(page);
  const findings = await axeFindings(page);
  expect(findings, `axe at WCAG 2.2 AA on ${where}`).toEqual([]);
}

// ---- keyboard

/** One Tab stop as the person meets it. */
export interface Stop {
  /** Stable for one element across presses, to notice wrapping around. */
  id: number;
  name: string;
  role: string;
  /** The part of the editor it sits in: Layers, Canvas, Inspector, Tools… */
  region: string;
  box: { x: number; y: number; width: number; height: number } | null;
  /** Problems with where focus landed, empty when it's fine. */
  problems: string[];
  /** True when focus has left the page's content (back to the document). */
  body: boolean;
}

/**
 * Describes the focused element: an approximate accessible name for the
 * report, the editor region it sits in, and whether focus landed somewhere
 * a sighted keyboard user can't see or a screen reader can't reach.
 */
export async function focused(page: Page): Promise<Stop> {
  return page.evaluate(() => {
    const w = window as unknown as {
      __a11yIds?: WeakMap<Element, number>;
      __a11yNext?: number;
      __a11yFocused?: Element | null;
    };
    w.__a11yIds ??= new WeakMap();
    w.__a11yNext ??= 1;
    const active = document.activeElement;
    w.__a11yFocused = active;
    if (
      !active ||
      active === document.body ||
      active === document.documentElement
    ) {
      return {
        id: 0,
        name: "",
        role: "document",
        region: "",
        box: null,
        problems: [],
        body: true,
      };
    }
    let id = w.__a11yIds.get(active);
    if (id === undefined) {
      id = w.__a11yNext++;
      w.__a11yIds.set(active, id);
    }
    const textOf = (el: Element) =>
      (el.textContent ?? "").replace(/\s+/g, " ").trim();
    const labelledBy = active
      .getAttribute("aria-labelledby")
      ?.split(/\s+/)
      .map((ref) => document.getElementById(ref))
      .filter((el): el is HTMLElement => el !== null)
      .map(textOf)
      .join(" ");
    const name =
      labelledBy ||
      active.getAttribute("aria-label") ||
      (active instanceof HTMLInputElement && active.labels?.[0]
        ? textOf(active.labels[0])
        : "") ||
      textOf(active).slice(0, 60) ||
      active.getAttribute("title") ||
      active.getAttribute("placeholder") ||
      "";
    const role = active.getAttribute("role") ?? active.tagName.toLowerCase();

    let region = "Page";
    for (let el: Element | null = active; el; el = el.parentElement) {
      if (el.matches('[role="dialog"],[role="alertdialog"]')) {
        region = `Dialog ${el.getAttribute("aria-label") ?? ""}`.trim();
        break;
      }
      if (el.matches('[role="menu"]')) {
        region = "Menu";
        break;
      }
      if (el.matches("aside[aria-label]")) {
        region = el.getAttribute("aria-label") ?? "Panel";
        break;
      }
      if (el.matches("main")) {
        region = "Canvas";
        break;
      }
      if (el.matches('[aria-label="Tools"]')) {
        region = "Tools";
        break;
      }
      if (el.matches("[data-pane-bar]")) {
        region = "Top bar";
        break;
      }
      if (el.matches('section[aria-label="Panels"]')) {
        region = "Panels";
        break;
      }
      if (el.matches('section[aria-label="Notifications"]')) {
        region = "Notifications";
        break;
      }
      if (el.matches('a[href="#canvas"]')) {
        region = "Skip link";
        break;
      }
    }
    // The dock sits outside the islands; name it by its zoom menu too.
    if (region === "Page" && /^Zoom, /.test(name)) region = "Tools";

    const problems: string[] = [];
    const rect = active.getBoundingClientRect();
    const box = {
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
    };
    if (active.closest("[inert]")) problems.push("inside an inert region");
    if (active.closest('[aria-hidden="true"]'))
      problems.push("hidden from screen readers (aria-hidden)");
    if (rect.width < 1 || rect.height < 1)
      problems.push("has no size on screen");
    const style = getComputedStyle(active);
    if (style.visibility === "hidden") problems.push("visibility: hidden");
    let opacity = 1;
    for (let el: Element | null = active; el; el = el.parentElement) {
      opacity *= Number(getComputedStyle(el).opacity);
    }
    if (opacity < 0.1) problems.push("transparent (opacity under 0.1)");
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (
      rect.right <= 0 ||
      rect.bottom <= 0 ||
      rect.left >= vw ||
      rect.top >= vh
    )
      problems.push("outside the window");
    else if (rect.width >= 1 && rect.height >= 1) {
      // WCAG 2.4.11: the focused element is not entirely hidden by other
      // content. Probe its centre and four inset points.
      const inset = Math.min(4, rect.width / 4, rect.height / 4);
      const points = [
        [rect.x + rect.width / 2, rect.y + rect.height / 2],
        [rect.left + inset, rect.top + inset],
        [rect.right - inset, rect.top + inset],
        [rect.left + inset, rect.bottom - inset],
        [rect.right - inset, rect.bottom - inset],
      ].filter(([x, y]) => x >= 0 && y >= 0 && x < vw && y < vh);
      const shown = points.some(([x, y]) => {
        const hit = document.elementFromPoint(x, y);
        return (
          hit !== null &&
          (hit === active || active.contains(hit) || hit.contains(active))
        );
      });
      if (!shown) {
        const hit = points[0]
          ? document.elementFromPoint(points[0][0], points[0][1])
          : null;
        const by = hit
          ? `${hit.tagName.toLowerCase()}${hit.getAttribute("aria-label") ? ` "${hit.getAttribute("aria-label")}"` : ""}`
          : "nothing";
        problems.push(`covered by ${by}`);
      }
    }
    return { id, name, role, region, box, problems, body: false };
  });
}

/** Presses Tab until `target` (or something inside it) has focus. */
export async function tabTo(
  page: Page,
  target: Locator,
  { max = 250, key = "Tab" }: { max?: number; key?: string } = {},
): Promise<number> {
  for (let presses = 0; presses <= max; presses++) {
    const there = await target
      .evaluate(
        (el) =>
          document.activeElement !== null &&
          (el === document.activeElement ||
            el.contains(document.activeElement)),
      )
      .catch(() => false);
    if (there) return presses;
    await page.keyboard.press(key);
  }
  throw new Error(`${key} never reached ${target}`);
}

/**
 * Starts sequential focus navigation from the top of the document: focus
 * sits on an unfocusable-by-Tab marker at the very start of the body, so
 * the next Tab goes to the page's first stop. Clicking the page instead
 * would select on the canvas.
 */
export async function focusFromTop(page: Page): Promise<void> {
  await page.evaluate(() => {
    let anchor = document.querySelector<HTMLElement>("[data-a11y-start]");
    if (!anchor) {
      anchor = document.createElement("span");
      anchor.tabIndex = -1;
      anchor.setAttribute("data-a11y-start", "");
      anchor.setAttribute("aria-hidden", "true");
      anchor.style.position = "fixed";
      anchor.style.top = "0";
      anchor.style.left = "0";
      document.body.prepend(anchor);
    }
    window.scrollTo(0, 0);
    anchor.focus({ preventScroll: true });
  });
}

export interface WalkOptions {
  max?: number;
  /** Called with each stop while it has focus. */
  onStop?: (stop: Stop, index: number) => Promise<void>;
}

/**
 * Presses Tab from the top of the page until focus wraps around to the
 * first stop again or leaves the page, and returns every stop on the way.
 * `wrapped` is false when focus never came back: a keyboard trap, or more
 * stops than `max`.
 */
export async function walkTabOrder(
  page: Page,
  { max = 300, onStop }: WalkOptions = {},
): Promise<{ stops: Stop[]; wrapped: boolean }> {
  await focusFromTop(page);
  const stops: Stop[] = [];
  for (let i = 0; i < max; i++) {
    await page.keyboard.press("Tab");
    const stop = await focused(page);
    if (stop.body || (stops.length > 0 && stop.id === stops[0]?.id)) {
      return { stops, wrapped: true };
    }
    stops.push(stop);
    await onStop?.(stop, stops.length - 1);
  }
  return { stops, wrapped: false };
}

/** Regions in the order the Tab key visits them, each named once. */
export function regionOrder(stops: readonly Stop[]): string[] {
  const out: string[] = [];
  for (const stop of stops) {
    if (out.at(-1) !== stop.region) out.push(stop.region);
  }
  return out;
}

export function describeStop(stop: Stop): string {
  return `${stop.region} › ${stop.role} "${stop.name}"`;
}

/**
 * True when focusing the element changes what is drawn around it: the
 * element as focused against the same element with focus taken away.
 * Run with reduced motion so the focus ring appears in the same frame.
 */
export async function focusIsVisible(page: Page, stop: Stop): Promise<boolean> {
  if (!stop.box) return false;
  const size = page.viewportSize();
  if (!size) return false;
  const pad = 4;
  const x = Math.max(0, Math.floor(stop.box.x - pad));
  const y = Math.max(0, Math.floor(stop.box.y - pad));
  const right = Math.min(
    size.width,
    Math.ceil(stop.box.x + stop.box.width + pad),
  );
  const bottom = Math.min(
    size.height,
    Math.ceil(stop.box.y + stop.box.height + pad),
  );
  if (right - x < 1 || bottom - y < 1) return false;
  const clip = { x, y, width: right - x, height: bottom - y };
  const shoot = () =>
    page.screenshot({
      clip,
      animations: "disabled",
      caret: "hide",
      scale: "css",
    });

  const withFocus = await shoot();
  await page.evaluate(() => {
    const w = window as unknown as { __a11yFocused?: Element | null };
    (w.__a11yFocused as HTMLElement | null)?.blur?.();
  });
  await page.evaluate(
    () => new Promise<void>((done) => requestAnimationFrame(() => done())),
  );
  const without = await shoot();
  // Put focus back where it was so the next Tab carries on from here; the
  // last input was a key, so the ring shows again.
  await page.evaluate(() => {
    const w = window as unknown as { __a11yFocused?: Element | null };
    (w.__a11yFocused as HTMLElement | null)?.focus?.({ preventScroll: true });
  });
  return !withFocus.equals(without);
}

// ---- targets and names

export interface TargetProblem {
  name: string;
  size: string;
  near: string;
}

/**
 * WCAG 2.5.8 Target Size (Minimum): every pointer target is at least
 * 24 × 24 CSS pixels, or a 24px circle centred on it overlaps no other
 * target (and no other small target's circle). Inline links in text and
 * the person's own design are exempt.
 */
export async function smallTargets(page: Page): Promise<TargetProblem[]> {
  return page.evaluate((design) => {
    const SELECTOR = [
      "button",
      "a[href]",
      "input:not([type=hidden])",
      "select",
      "textarea",
      "summary",
      "[role=button]",
      "[role=link]",
      "[role=tab]",
      "[role=menuitem]",
      "[role=menuitemcheckbox]",
      "[role=menuitemradio]",
      "[role=option]",
      "[role=checkbox]",
      "[role=radio]",
      "[role=switch]",
      "[role=slider]",
      "[role=combobox]",
      "[role=treeitem]",
      '[tabindex]:not([tabindex="-1"])',
    ].join(",");
    const MIN = 24;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const inDesign = (el: Element) =>
      design.some(
        (selector) =>
          el.closest(selector.replace(/ > \*$/, "")) !== null &&
          !el.matches(selector.replace(/ > \*$/, "")),
      );
    const nameOf = (el: Element) =>
      el.getAttribute("aria-label") ||
      (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40) ||
      el.getAttribute("title") ||
      el.tagName.toLowerCase();
    const isInlineLink = (el: Element) => {
      if (el.tagName !== "A") return false;
      const parent = el.parentElement;
      if (!parent) return false;
      return Array.from(parent.childNodes).some(
        (node) =>
          node !== el &&
          node.nodeType === Node.TEXT_NODE &&
          (node.textContent ?? "").trim().length > 0,
      );
    };
    const targets = Array.from(document.querySelectorAll(SELECTOR))
      .filter((el) => !el.closest("[inert]"))
      .filter((el) => !inDesign(el))
      .filter((el) => !(el as HTMLButtonElement).disabled)
      .filter((el) => {
        const style = getComputedStyle(el);
        if (style.visibility === "hidden" || style.pointerEvents === "none")
          return false;
        const r = el.getBoundingClientRect();
        // Screen-reader-only elements (1px clipped boxes) aren't pointer targets.
        if (r.width <= 1 || r.height <= 1) return false;
        return r.right > 0 && r.bottom > 0 && r.left < vw && r.top < vh;
      })
      .map((el) => ({ el, r: el.getBoundingClientRect() }));

    const problems: { name: string; size: string; near: string }[] = [];
    const related = (a: Element, b: Element) =>
      a === b || a.contains(b) || b.contains(a);
    const small = (r: DOMRect) => r.width < MIN - 0.5 || r.height < MIN - 0.5;
    const centre = (r: DOMRect) => ({
      x: r.x + r.width / 2,
      y: r.y + r.height / 2,
    });
    const circleHitsRect = (c: { x: number; y: number }, r: DOMRect) => {
      const dx = Math.max(r.left - c.x, 0, c.x - r.right);
      const dy = Math.max(r.top - c.y, 0, c.y - r.bottom);
      return dx * dx + dy * dy < (MIN / 2) * (MIN / 2) - 0.25;
    };
    for (const { el, r } of targets) {
      if (!small(r) || isInlineLink(el)) continue;
      // A small target nested in a big one (an icon inside a row) is the
      // row's business: the row is the target.
      const c = centre(r);
      const clash = targets.find(({ el: other, r: or }) => {
        if (related(el, other)) return false;
        if (small(or)) {
          const oc = centre(or);
          return Math.hypot(oc.x - c.x, oc.y - c.y) < MIN - 0.5;
        }
        return circleHitsRect(c, or);
      });
      if (clash) {
        problems.push({
          name: nameOf(el),
          size: `${Math.round(r.width)}×${Math.round(r.height)}`,
          near: nameOf(clash.el),
        });
      }
    }
    return problems;
  }, DESIGN_CONTENT);
}

export interface NameProblem {
  role: string;
  visible: string;
  name: string;
}

/**
 * WCAG 2.5.3 Label in Name: when a control shows text and also has an
 * aria-label, the words people see appear, in order, in the name a
 * speech-input user would say. Text hidden from screen readers and
 * screen-reader-only text don't count as what people see.
 */
export async function labelNotInName(page: Page): Promise<NameProblem[]> {
  return page.evaluate((design) => {
    const words = (text: string) =>
      text
        .toLowerCase()
        .normalize("NFKD")
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .trim()
        .split(" ")
        .filter(Boolean);
    const inDesign = (el: Element) =>
      design.some((selector) => {
        const host = selector.replace(/ > \*$/, "");
        return el.closest(host) !== null && !el.matches(host);
      });
    const visibleText = (root: Element) => {
      let out = "";
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const parent = node.parentElement;
        if (!parent) continue;
        if (parent.closest('[aria-hidden="true"]')) continue;
        const r = parent.getBoundingClientRect();
        if (r.width <= 1 || r.height <= 1) continue;
        const style = getComputedStyle(parent);
        if (style.visibility === "hidden" || style.display === "none") continue;
        out += ` ${node.textContent ?? ""}`;
      }
      return out;
    };
    const SELECTOR =
      "button[aria-label],a[aria-label],[role=button][aria-label],[role=tab][aria-label],[role=menuitem][aria-label],[role=option][aria-label],button[aria-labelledby],[role=tab][aria-labelledby]";
    const problems: { role: string; visible: string; name: string }[] = [];
    for (const el of document.querySelectorAll(SELECTOR)) {
      if (el.closest("[inert]") || inDesign(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 1 || r.height <= 1) continue;
      const shown = words(visibleText(el));
      if (shown.length === 0) continue;
      const labelledBy = el
        .getAttribute("aria-labelledby")
        ?.split(/\s+/)
        .map((ref) => document.getElementById(ref)?.textContent ?? "")
        .join(" ");
      const name = labelledBy || el.getAttribute("aria-label") || "";
      const said = words(name);
      // Every shown word, in order, somewhere in the name.
      let at = 0;
      for (const word of said) {
        if (word === shown[at]) at += 1;
        if (at === shown.length) break;
      }
      if (at < shown.length) {
        problems.push({
          role: el.getAttribute("role") ?? el.tagName.toLowerCase(),
          visible: shown.join(" "),
          name,
        });
      }
    }
    return problems;
  }, DESIGN_CONTENT);
}

/** Frames without a title leave a screen reader saying only "frame". */
export async function untitledFrames(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll("iframe"))
      .filter((frame) => !(frame.getAttribute("title") ?? "").trim())
      .map((frame) => frame.outerHTML.slice(0, 120)),
  );
}

// ---- agents

/** An agent connected over MCP that says which client it is. */
export interface Declared {
  agent: Agent;
  actorId: string;
  displayName: string;
  /** The client's label as people see it, such as "Codex". */
  client: string;
  context: ProjectContext;
}

/**
 * Pairs an agent and declares it with a model, a reasoning effort, a
 * two-word name and a client kind, so the editor can show which agent and
 * which client it is.
 */
export async function declareAgent(
  server: DelightServer,
  {
    name,
    clientKind,
    client,
    model,
    reasoningEffort,
  }: {
    name: string;
    clientKind: string;
    client: string;
    model: string;
    reasoningEffort: string;
  },
): Promise<Declared> {
  const agent = await Agent.pair(server, name);
  const out = (await agent.call("context", {
    projectId: ATOM.project,
    agent: { model, reasoningEffort, displayName: name, clientKind },
  })) as Json & {
    actor: { id: string; displayName: string };
  };
  return {
    agent,
    actorId: out.actor.id,
    displayName: out.actor.displayName,
    client,
    context: out as unknown as ProjectContext,
  };
}

export const AMBER = {
  name: "Amber Falcon",
  clientKind: "codex",
  client: "Codex",
  model: "gpt-6.3-astra",
  reasoningEffort: "high",
} as const;

export const COBALT = {
  name: "Cobalt Heron",
  clientKind: "claudeCode",
  client: "Claude Code",
  model: "claude-sonnet-4-5",
  reasoningEffort: "medium",
} as const;

/**
 * `Amber Falcon` and `Codex`, in that order, with only punctuation between:
 * "Amber Falcon, Codex" or "Amber Falcon (Codex)". Parentheses let a
 * control that shows only the name on screen still start its accessible
 * name with the words a person sees (WCAG 2.5.3).
 */
export function nameAndClient(declared: Declared): RegExp {
  return new RegExp(
    `${literal(declared.displayName)}[\\s,·:.(-]+${literal(declared.client)}`,
  );
}

/** Text to match as itself inside a regular expression. */
export function literal(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Writes to the Profile artboard on behalf of one or more agents, keeping
 * the artboard's revision current between them.
 */
export class ProfileWriter {
  private generation: number;
  private revision: number;

  constructor(context: ProjectContext) {
    this.generation = context.project.generation;
    const artboard = context.pages
      .flatMap((outline) => outline.artboards)
      .find((a) => a.id === ATOM.profile);
    if (!artboard)
      throw new Error("The seeded project has no Profile artboard.");
    this.revision = artboard.revision;
  }

  private async write(by: Declared, ops: Json[], label: string): Promise<void> {
    const result = await by.agent.write(
      ATOM.project,
      {
        generation: this.generation,
        artboards: { [ATOM.profile]: this.revision },
      },
      ops,
      label,
    );
    this.generation = result.generation;
    this.revision = result.artboards[ATOM.profile] ?? this.revision;
  }

  /** Adds an absolutely placed text layer; returns its id. */
  async addText(
    by: Declared,
    content: string,
    label: string,
    x = 24,
    y = 24,
  ): Promise<string> {
    const id = newId("n");
    await this.write(
      by,
      [
        {
          op: "insertNodes",
          parent: { artboardId: ATOM.profile },
          position: { kind: "end" },
          nodes: [
            {
              id,
              kind: "text",
              name: content,
              props: {
                position: str("absolute"),
                x: px(x),
                y: px(y),
                content: str(content),
                fontSize: px(16),
              },
            },
          ],
        },
      ],
      label,
    );
    return id;
  }

  async move(
    by: Declared,
    id: string,
    x: number,
    y: number,
    label: string,
  ): Promise<void> {
    await this.write(
      by,
      [{ op: "patchNode", nodeId: id, set: { x: px(x), y: px(y) }, unset: [] }],
      label,
    );
  }

  async remove(by: Declared, id: string, label: string): Promise<void> {
    await this.write(by, [{ op: "deleteNodes", nodeIds: [id] }], label);
  }
}
