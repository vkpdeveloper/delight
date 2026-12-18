// Agents for the history specs, declared as the clients the plan names:
// a Codex agent on gpt-6.3-astra at high effort and a Claude Code agent,
// so the version list and the restore confirmation can be checked for
// their two-word names, client marks, models and reasoning effort.

import type { Locator, Page } from "@playwright/test";
import { textNode } from "../support/editor";
import {
  Agent,
  type Json,
  newId,
  type ProjectContext,
  type WriteResult,
} from "../support/mcp";
import type { DelightServer } from "../support/server";

export interface Declared {
  agent: Agent;
  name: string;
  context: ProjectContext;
}

export const CODEX = {
  name: "Quiet Otter",
  model: "gpt-6.3-astra",
  /** The model as the editor shows it. */
  modelName: "GPT-6.3 Astra",
  reasoningEffort: "high",
  clientKind: "codex",
} as const;

export const CLAUDE_CODE = {
  name: "Bright Heron",
  model: "claude-sonnet-4-5",
  modelName: "Claude Sonnet 4.5",
  reasoningEffort: "medium",
  clientKind: "claudeCode",
} as const;

/** The `agent` field that declares `who` to the `context` tool. */
export function agentField(who: typeof CODEX | typeof CLAUDE_CODE): Json {
  return {
    model: who.model,
    reasoningEffort: who.reasoningEffort,
    displayName: who.name,
    clientKind: who.clientKind,
  };
}

/** Pairs an agent and declares it as `who` on the first project. */
export async function declare(
  server: DelightServer,
  who: typeof CODEX | typeof CLAUDE_CODE,
): Promise<Declared & { projectId: string }> {
  const agent = await Agent.pair(server, who.name);
  const projectId = await agent.firstProjectId();
  const context = (await agent.call("context", {
    projectId,
    agent: agentField(who),
  })) as unknown as ProjectContext;
  return { agent, name: who.name, context, projectId };
}

/** The seeded Billing artboard. */
export function billing(context: ProjectContext): {
  pageId: string;
  artboardId: string;
  revision: number;
} {
  for (const outline of context.pages) {
    const artboard = outline.artboards.find((a) => a.name === "Billing");
    if (artboard) {
      return {
        pageId: outline.page.id,
        artboardId: artboard.id,
        revision: artboard.revision,
      };
    }
  }
  throw new Error("The seeded project has no Billing artboard.");
}

export async function checkpoint(agent: Agent, input: Json): Promise<Json> {
  return agent.call("checkpoint", input);
}

/** Tries a compact layout on Billing: a marked row the canvas can show. */
export async function tryCompactLayout(
  agent: Agent,
  projectId: string,
  context: ProjectContext,
): Promise<{ nodeId: string; result: WriteResult }> {
  const { artboardId, revision } = billing(context);
  const nodeId = newId("n");
  const result = await agent.write(
    projectId,
    {
      generation: context.project.generation,
      artboards: { [artboardId]: revision },
    },
    [
      {
        op: "insertNodes",
        parent: { artboardId },
        position: { kind: "end" },
        nodes: [textNode(nodeId, "Compact rows", "Compact layout")],
      },
    ],
    "Try a compact layout",
  );
  return { nodeId, result };
}

/**
 * Opens the editor's version history, or returns its list when the sheet is
 * already open. The sheet stays open after a restore, and while it is open
 * the rest of the editor is hidden from the accessibility tree.
 */
export async function openHistory(page: Page): Promise<Locator> {
  const list = page.getByRole("list", { name: "Versions" });
  if (!(await list.isVisible())) {
    await page.getByRole("button", { name: "Version history" }).first().click();
  }
  await list.waitFor();
  return list;
}

export function versionRow(list: Locator, name: string): Locator {
  return list.getByRole("listitem", { name, exact: true });
}

/** Starts the page's frame probe; returns how to stop it and read the report. */
export async function startFrames(
  page: Page,
): Promise<() => Promise<FrameReport>> {
  await page.evaluate(() =>
    (window as ProbeWindow).__delightFrameProbe?.start(),
  );
  return () =>
    page.evaluate(() => {
      const probe = (window as ProbeWindow).__delightFrameProbe;
      if (!probe) throw new Error("The editor has no frame probe.");
      return probe.stop();
    });
}

export interface FrameReport {
  frames: number;
  dropped: number;
  droppedRatio: number;
  medianFps: number;
  p95FrameMs: number;
  longestFrameMs: number;
  durationMs: number;
}

type ProbeWindow = Window & {
  __delightFrameProbe?: { start(): void; stop(): FrameReport };
};

/** The tool's error code, from a ToolError or any thrown value. */
export function errorCode(error: unknown): string | undefined {
  // A tool error carries the tool's answer, `{ error: { code, … } }`.
  type Body = { code?: string; error?: { code?: string } };
  const body = (error as { error?: Body } | undefined)?.error;
  return body?.error?.code ?? body?.code;
}
