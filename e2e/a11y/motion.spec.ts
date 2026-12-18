// Reduced motion: with the system asking for less motion, nothing in the
// editor travels, slides, scales or glides. Fades may stay (a cross-fade is
// the reduced equivalent); movement becomes instant. Every way the editor
// moves things is watched: CSS transitions and animations, script-driven
// Web Animations, and per-frame style writes such as an agent's cursor
// spring or a camera glide. A control run with motion on proves the
// recorder sees movement at all.

import { expect, type Page, test } from "@playwright/test";
import { DelightServer } from "../support/server";
import { ensureTwoPages, screensRow, VIEWPORTS } from "./screens";
import {
  AMBER,
  type Declared,
  declareAgent,
  focusCanvas,
  modKey,
  openEditor,
  ProfileWriter,
  profileLink,
} from "./support";

/**
 * Installed before the editor loads. While armed it records every motion
 * that lasts longer than two frames, with what moved and how.
 */
const RECORDER = () => {
  type Motion = { how: string; what: string; props: string[]; ms: number };
  const LONG = 34;
  const rec = {
    armed: false,
    motions: [] as Motion[],
    frames: new Map<Element, { values: Set<string>; what: string }>(),
    viewTransitions: 0,
  };
  (window as unknown as { __motion: typeof rec }).__motion = rec;

  const what = (el: Element | null): string => {
    if (!el) return "?";
    const label =
      el.getAttribute("aria-label") ||
      el.getAttribute("data-testid") ||
      el.getAttribute("data-node-id") ||
      (typeof el.className === "string"
        ? el.className.split(/\s+/).slice(0, 3).join(".")
        : "");
    return `${el.tagName.toLowerCase()}${label ? ` ${label}` : ""}`;
  };
  const seconds = (value: string) =>
    Math.max(
      0,
      ...value
        .split(",")
        .map((part) => part.trim())
        .map((part) =>
          part.endsWith("ms")
            ? Number.parseFloat(part)
            : Number.parseFloat(part) * 1000,
        )
        .filter(Number.isFinite),
    );
  const keyframeProps = (name: string): string[] => {
    const props = new Set<string>();
    const visit = (rules: CSSRuleList) => {
      for (const rule of Array.from(rules)) {
        if (rule instanceof CSSKeyframesRule && rule.name === name) {
          for (const frame of Array.from(rule.cssRules)) {
            const style = (frame as CSSKeyframeRule).style;
            for (let i = 0; i < style.length; i++) props.add(style.item(i));
          }
        } else if ("cssRules" in rule) {
          try {
            visit((rule as CSSGroupingRule).cssRules);
          } catch {
            // Not readable.
          }
        }
      }
    };
    for (const sheet of Array.from(document.styleSheets)) {
      try {
        visit(sheet.cssRules);
      } catch {
        // A cross-origin sheet.
      }
    }
    return props.size > 0 ? [...props] : [`@keyframes ${name}`];
  };

  // Script-driven Web Animations, as the motion library and the canvas run.
  const animate = Element.prototype.animate;
  Element.prototype.animate = function (
    this: Element,
    ...args: Parameters<Element["animate"]>
  ) {
    const animation = animate.apply(this, args);
    if (rec.armed) {
      try {
        const props = new Set<string>();
        const effect = animation.effect as KeyframeEffect | null;
        for (const frame of effect?.getKeyframes() ?? []) {
          for (const key of Object.keys(frame)) {
            if (
              !["offset", "computedOffset", "easing", "composite"].includes(key)
            )
              props.add(key);
          }
        }
        const ms = Number(effect?.getComputedTiming().activeDuration ?? 0);
        if (ms > LONG)
          rec.motions.push({
            how: "animate()",
            what: what(this),
            props: [...props],
            ms,
          });
      } catch {
        // An animation we can't read.
      }
    }
    return animation;
  };

  // CSS transitions and animations.
  document.addEventListener(
    "transitionrun",
    (event) => {
      if (!rec.armed) return;
      const target = event.target as Element;
      const ms = seconds(
        getComputedStyle(target, event.pseudoElement || null)
          .transitionDuration,
      );
      if (ms > LONG)
        rec.motions.push({
          how: "transition",
          what: what(target),
          props: [event.propertyName],
          ms,
        });
    },
    true,
  );
  document.addEventListener(
    "animationstart",
    (event) => {
      if (!rec.armed) return;
      const target = event.target as Element;
      const ms = seconds(
        getComputedStyle(target, event.pseudoElement || null).animationDuration,
      );
      if (ms > LONG)
        rec.motions.push({
          how: "css animation",
          what: what(target),
          props: keyframeProps(event.animationName),
          ms,
        });
    },
    true,
  );

  // Per-frame style writes: a position that takes four or more values in
  // one window was moved over several frames rather than set once.
  new MutationObserver((records) => {
    if (!rec.armed) return;
    for (const record of records) {
      const el = record.target as HTMLElement;
      if (!el.style) continue;
      const s = el.style;
      const value = [
        s.transform,
        s.translate,
        s.scale,
        s.left,
        s.top,
        s.width,
        s.height,
        s.getPropertyValue("--sheet-y"),
      ].join("|");
      let seen = rec.frames.get(el);
      if (!seen) {
        seen = { values: new Set(), what: what(el) };
        rec.frames.set(el, seen);
      }
      seen.values.add(value);
    }
  }).observe(document, {
    attributes: true,
    attributeFilter: ["style"],
    subtree: true,
  });

  const start = (
    document as Document & { startViewTransition?: (cb: () => void) => unknown }
  ).startViewTransition;
  if (typeof start === "function") {
    (
      document as unknown as { startViewTransition: typeof start }
    ).startViewTransition = function (
      this: Document,
      ...args: Parameters<typeof start>
    ) {
      if (rec.armed) rec.viewTransitions += 1;
      return start.apply(this, args);
    };
  }
};

interface Seen {
  moving: string[];
  fades: number;
}

async function arm(page: Page): Promise<void> {
  await page.evaluate(() => {
    const rec = (
      window as unknown as {
        __motion: {
          armed: boolean;
          motions: unknown[];
          frames: Map<unknown, unknown>;
          viewTransitions: number;
        };
      }
    ).__motion;
    rec.motions = [];
    rec.frames = new Map();
    rec.viewTransitions = 0;
    rec.armed = true;
  });
}

/** Stops recording and returns what moved, ignoring fades. */
async function collect(page: Page): Promise<Seen> {
  return page.evaluate(() => {
    const MOVING =
      /^(transform|translate|scale|rotate|top|left|right|bottom|inset|width|height|margin|padding|x|y|offset|--sheet)/i;
    const rec = (
      window as unknown as {
        __motion: {
          armed: boolean;
          motions: { how: string; what: string; props: string[]; ms: number }[];
          frames: Map<Element, { values: Set<string>; what: string }>;
          viewTransitions: number;
        };
      }
    ).__motion;
    rec.armed = false;
    const moving: string[] = [];
    let fades = 0;
    for (const m of rec.motions) {
      const props = m.props.filter(
        (p) => MOVING.test(p) || p.startsWith("@keyframes"),
      );
      if (props.length > 0)
        moving.push(
          `${m.how} on ${m.what}: ${props.join(", ")} over ${Math.round(m.ms)}ms`,
        );
      else fades += 1;
    }
    for (const { values, what } of rec.frames.values()) {
      if (values.size >= 4)
        moving.push(`per-frame style on ${what}: ${values.size} positions`);
    }
    if (rec.viewTransitions > 0)
      moving.push(`${rec.viewTransitions} view transition(s)`);
    return { moving, fades };
  });
}

/** Runs one action with the recorder armed and gives the motion time to play. */
async function during(
  page: Page,
  label: string,
  action: () => Promise<void>,
  out: string[],
  wait = 900,
): Promise<void> {
  await arm(page);
  await action();
  await page.waitForTimeout(wait);
  const seen = await collect(page);
  for (const line of seen.moving) out.push(`${label}: ${line}`);
}

let server: DelightServer;

test.beforeEach(async ({ page }) => {
  server = await DelightServer.start();
  await page.addInitScript(RECORDER);
});

test.afterEach(async () => {
  await server.stop();
});

/** Everything a person does in a normal window that has motion. */
async function editorActions(
  page: Page,
  amber: Declared,
  writer: ProfileWriter,
  out: string[],
) {
  const mod = await modKey(page);
  const key = async (keys: string) => {
    await focusCanvas(page);
    await page.keyboard.press(keys);
  };

  await during(
    page,
    "Delight menu",
    async () => {
      await page.getByRole("button", { name: "Delight menu" }).click();
      await expect(page.getByRole("menu")).toBeVisible();
      await page.keyboard.press("Escape");
    },
    out,
  );
  await during(
    page,
    "command menu",
    async () => {
      await key(`${mod}+KeyK`);
      await expect(page.getByLabel("Search commands and layers")).toBeVisible();
      await page.keyboard.press("Escape");
    },
    out,
  );
  await during(
    page,
    "keyboard shortcuts",
    async () => {
      await key("Shift+Slash");
      await expect(
        page.getByRole("dialog", { name: "Keyboard shortcuts" }),
      ).toBeVisible();
      await page.keyboard.press("Escape");
    },
    out,
  );
  await during(
    page,
    "version history",
    async () => {
      await page
        .getByRole("complementary", { name: "Inspector", exact: true })
        .getByRole("button", { name: "Version history" })
        .click();
      await expect(
        page.getByRole("dialog", { name: /Version history/ }),
      ).toBeVisible();
      await page.keyboard.press("Escape");
    },
    out,
  );
  await during(
    page,
    "panel tabs",
    async () => {
      for (const keys of [
        "Alt+Digit2",
        "Alt+Digit3",
        "Alt+Digit1",
        "Alt+Digit9",
        "Alt+Digit0",
        "Alt+Digit8",
      ]) {
        await key(keys);
        await page.waitForTimeout(120);
      }
    },
    out,
  );
  await during(
    page,
    "hide and show panels",
    async () => {
      await key(`${mod}+Backslash`);
      await page.waitForTimeout(400);
      await key(`${mod}+Backslash`);
    },
    out,
  );
  await during(
    page,
    "Preview and back",
    async () => {
      await key("Shift+KeyP");
      await page.waitForTimeout(400);
      await key("Shift+KeyP");
    },
    out,
  );
  await during(
    page,
    "present and stop",
    async () => {
      await key(`${mod}+Alt+Enter`);
      await page.waitForTimeout(400);
      await page.keyboard.press("Escape");
    },
    out,
  );
  await during(
    page,
    "theme switch",
    async () => {
      await key(`${mod}+Alt+KeyT`);
      await page.waitForTimeout(300);
      await key(`${mod}+Alt+KeyT`);
    },
    out,
  );
  await during(
    page,
    "zoom in, out and fit",
    async () => {
      await key(`${mod}+Equal`);
      await page.waitForTimeout(300);
      await key(`${mod}+Minus`);
      await page.waitForTimeout(300);
      await key("Shift+Digit1");
    },
    out,
  );
  await during(
    page,
    "a notification",
    async () => {
      await page.getByRole("button", { name: "Share" }).click();
      await expect(
        page
          .getByRole("status")
          .filter({ hasText: /Link copied|Couldn't copy/ }),
      ).toBeVisible();
    },
    out,
  );
  await during(
    page,
    "page actions menu",
    async () => {
      await screensRow(page).focus();
      await page.keyboard.press("Shift+F10");
      await expect(page.getByLabel("Page actions")).toBeVisible();
      await page.keyboard.press("Escape");
    },
    out,
  );
  await ensureTwoPages(page);
  await during(
    page,
    "delete page dialog",
    async () => {
      await screensRow(page).focus();
      await page.keyboard.press("Delete");
      await expect(page.getByRole("alertdialog")).toBeVisible();
      await page.keyboard.press("Escape");
    },
    out,
  );

  // An agent at work: its cursor travels, the layer arrives, moves, leaves.
  let id = "";
  await during(
    page,
    "an agent adds a layer",
    async () => {
      id = await writer.addText(
        amber,
        "Hello from Amber",
        "Add a greeting",
        40,
        40,
      );
      await expect(
        page.locator(`.dl-artboard [data-node-id="${id}"]`).first(),
      ).toBeVisible();
    },
    out,
    1500,
  );
  await during(
    page,
    "an agent moves a layer",
    async () => {
      await writer.move(amber, id, 160, 200, "Move the greeting");
    },
    out,
    1500,
  );
  await during(
    page,
    "an agent deletes a layer",
    async () => {
      await writer.remove(amber, id, "Remove the greeting");
      await expect(
        page.locator(`.dl-artboard [data-node-id="${id}"]`),
      ).toHaveCount(0);
    },
    out,
    1500,
  );
  await during(
    page,
    "following an agent",
    async () => {
      await key(`${mod}+KeyK`);
      await page
        .getByLabel("Search commands and layers")
        .fill(`Follow ${amber.displayName}`);
      await page.keyboard.press("Enter");
      await expect(
        page.getByText(`Following ${amber.displayName}`, { exact: true }),
      ).toBeVisible();
      await writer.addText(amber, "Follow me", "Add a note", 300, 300);
      await page.waitForTimeout(800);
      await focusCanvas(page);
      await page.keyboard.press("Escape");
    },
    out,
    1200,
  );
}

test.describe("normal window", () => {
  test.use(VIEWPORTS.full);

  test("with reduced motion nothing travels, slides or scales", async ({
    page,
    context,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"], {
      origin: server.baseUrl,
    });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const amber = await declareAgent(server, AMBER);
    const writer = new ProfileWriter(amber.context);
    await openEditor(page, server, { path: profileLink() });

    const moving: string[] = [];
    await editorActions(page, amber, writer, moving);
    expect(moving, "motion that ignores prefers-reduced-motion").toEqual([]);

    // Cursors fade to each new place instead of gliding.
    const cursors = page.locator('[data-testid^="presence-cursor-"]');
    for (const cursor of await cursors.all()) {
      await expect(cursor).toHaveAttribute("data-motion", "fade");
    }
  });

  test("with motion on, the recorder sees the same actions move", async ({
    page,
    context,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"], {
      origin: server.baseUrl,
    });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const amber = await declareAgent(server, AMBER);
    const writer = new ProfileWriter(amber.context);
    await openEditor(page, server, { path: profileLink() });

    const moving: string[] = [];
    await editorActions(page, amber, writer, moving);
    // A control: if nothing moves here either, the reduced-motion check
    // above proves nothing.
    expect(moving.length, "movement seen with motion on").toBeGreaterThan(0);
    expect(
      moving.some((line) => line.startsWith("an agent")),
      `an agent's write moves something with motion on:\n${moving.join("\n")}`,
    ).toBe(true);
  });
});

test.describe("agent pane", () => {
  test.use(VIEWPORTS.pane);

  test("drawers appear without sliding when motion is reduced", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openEditor(page, server);
    const moving: string[] = [];
    for (const keys of ["Alt+Digit1", "Alt+Digit8"]) {
      await during(
        page,
        `drawer ${keys}`,
        async () => {
          await focusCanvas(page);
          await page.keyboard.press(keys);
          await page.waitForTimeout(300);
          await page.keyboard.press("Escape");
        },
        moving,
      );
    }
    expect(moving, "drawer motion that ignores reduced motion").toEqual([]);
  });
});

test.describe("phone", () => {
  test.use(VIEWPORTS.phone);

  test("the bottom sheet snaps without sliding when motion is reduced", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openEditor(page, server);
    const moving: string[] = [];
    await during(
      page,
      "sheet up",
      async () => {
        await page.getByRole("button", { name: "Show panel" }).click();
      },
      moving,
    );
    await during(
      page,
      "sheet full",
      async () => {
        await page.getByRole("button", { name: "Expand panel" }).click();
      },
      moving,
    );
    await during(
      page,
      "sheet down",
      async () => {
        await page.getByRole("button", { name: "Collapse panel" }).click();
      },
      moving,
    );
    expect(moving, "sheet motion that ignores reduced motion").toEqual([]);
  });
});
