// The three blockers the spec names fail the whole suite, not just one
// scenario: an acknowledged edit that was lost, a historical version whose
// dependencies no longer resolve, and a check reported as passed that never
// ran. A blocker is written to the run's output folder (Playwright empties
// it at the start of every run), and every later scenario stops at once.

import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { CheckStatus, WriteResult } from "./agent";

export type BlockerKind =
  | "lost acknowledged edit"
  | "broken historical dependency"
  | "unperformed check reported as passed";

function blockerFile(): string {
  const dir = test.info().project.outputDir;
  mkdirSync(dir, { recursive: true });
  return join(dir, "acceptance-blockers.txt");
}

/** Records a blocker and fails the scenario that found it. */
export function blocker(kind: BlockerKind, detail: string): never {
  const line = `${test.info().title}: ${kind}: ${detail}`;
  appendFileSync(blockerFile(), `${line}\n`);
  throw new Error(`BLOCKER (${kind}). ${detail}`);
}

/** Fails at once when an earlier scenario in this run found a blocker. */
export function stopIfBlocked(): void {
  const file = blockerFile();
  if (!existsSync(file)) return;
  const found = readFileSync(file, "utf8").trim();
  if (found) {
    throw new Error(
      `The suite stopped: an earlier scenario found a blocker.\n${found}`,
    );
  }
}

/** Every scenario starts by checking for an earlier blocker. */
export function guardSuite(): void {
  test.beforeEach(() => {
    stopIfBlocked();
  });
}

/** A condition that must hold, or the suite fails as `kind`. */
export function mustHold(
  condition: boolean,
  kind: BlockerKind,
  detail: string,
): void {
  if (!condition) blocker(kind, detail);
}

/**
 * A rendered check may only say it passed when something could render:
 * headless Chromium or an open editor. Anything else is a false pass.
 */
export async function honestChecks(
  server: { baseUrl: string },
  result: Pick<WriteResult, "checks">,
  what: string,
): Promise<void> {
  const visual = result.checks?.visual;
  if (!visual || visual.status !== "passed") return;
  const reply = await fetch(`${server.baseUrl}/api/render/status`);
  expect(reply.ok, "render status").toBe(true);
  const status = (await reply.json()) as { headless: boolean; viewers: number };
  mustHold(
    status.headless || status.viewers > 0,
    "unperformed check reported as passed",
    `${what}: the visual check passed with no renderer (headless off, no viewer).`,
  );
}

/** One rendered result: a pass needs something rendered to back it. */
export function honestRender(
  render: {
    result: CheckStatus;
    screenshotUrl?: string;
    layout?: unknown[];
    width: number;
  },
  what: string,
): void {
  if (render.result.status !== "passed") return;
  mustHold(
    Boolean(render.screenshotUrl) || (render.layout?.length ?? 0) > 0,
    "unperformed check reported as passed",
    `${what} at ${render.width}px passed with no screenshot and no layout.`,
  );
}
