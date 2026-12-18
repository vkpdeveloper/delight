// W2-12: the attribution view answers which agent, tool and model made
// each change; the reasoning effort stays in the log but is never shown.
// Two agent-sim agents edit Billing, a
// Codex agent (codex-mcp-client, gpt-6.3-astra, high) and a Claude Code
// agent (claude-code, claude-sonnet-4-5, medium). The feed names both;
// selecting a layer names the right one; filters by agent and by client
// kind keep only their changes; the feed survives a server restart; and
// MCP `history` with `actorId` returns the same changes. Outlining an
// agent's changes is timed with the frame probe.

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { editorPath } from "../support/editor";
import { Agent } from "../support/mcp";
import { DelightServer } from "../support/server";

const run = promisify(execFile);

const PROJECT = "prj_atom0000001";
const BILLING = "ab_billing0001";
const SCRIPT = join(process.cwd(), "e2e", "attribution", "two-agents.toml");
/** agent-sim names agent N's Button `n_simNN…`; Codex is the first agent. */
const CODEX_NODE_PREFIX = "n_sim00";

interface Actor {
  id: string;
  displayName: string;
  agent?: {
    client: { name: string; version: string };
    clientKind: string;
    model: string;
    reasoningEffort: string;
  };
}

interface Entry {
  sequence: number;
  operationId: string;
  actor: Actor;
}

/** Runs the two-agent script against `server` with agent-sim. */
async function runAgents(server: DelightServer): Promise<void> {
  const built = join(process.cwd(), "target", "release", "delight-agent-sim");
  // biome-ignore lint/suspicious/noUndeclaredEnvVars: a test override, not a turbo task
  const override = process.env.DELIGHT_AGENT_SIM;
  const [command, args] = override
    ? [override, []]
    : existsSync(built)
      ? [built, []]
      : ["cargo", ["run", "--release", "-q", "-p", "delight-agent-sim", "--"]];
  const { stdout, stderr } = await run(
    command,
    [...args, SCRIPT, "--url", server.baseUrl, "--json"],
    { timeout: 300_000, maxBuffer: 8 * 1024 * 1024 },
  ).catch((error: { stdout?: string; stderr?: string; message: string }) => {
    throw new Error(
      `agent-sim failed: ${error.message}\n${error.stdout ?? ""}\n${error.stderr ?? ""}`,
    );
  });
  const report = JSON.parse(stdout.trim().split("\n").at(-1) ?? "{}") as {
    committed?: number;
  };
  if (!report.committed) {
    throw new Error(`agent-sim committed nothing:\n${stdout}\n${stderr}`);
  }
}

async function history(
  agent: Agent,
  actorId?: string,
): Promise<{ entries: Entry[] }> {
  return (await agent.call("history", {
    action: "list",
    projectId: PROJECT,
    limit: 200,
    ...(actorId ? { actorId } : {}),
  })) as unknown as { entries: Entry[] };
}

function byKind(entries: Entry[], kind: string): Actor {
  const found = entries.find((entry) => entry.actor.agent?.clientKind === kind);
  if (!found) throw new Error(`No change by a ${kind} agent in the log.`);
  return found.actor;
}

function feed(page: Page): Locator {
  return page
    .locator("[data-attribution-feed] [data-attribution-change]")
    .filter({ visible: true });
}

async function openActivity(page: Page): Promise<void> {
  await page
    .getByRole("tab", { name: "Activity" })
    .filter({ visible: true })
    .first()
    .click();
  await expect(
    page.locator("[data-attribution-panel]").filter({ visible: true }),
  ).toHaveCount(1);
}

/** Every row's actor, client kind and operation, as the feed shows them. */
async function rows(page: Page) {
  return feed(page).evaluateAll((elements) =>
    elements.map((element) => {
      const data = (element as HTMLElement).dataset;
      return {
        actorId: data.actorId,
        clientKind: data.clientKind,
        clientName: data.clientName,
        clientVersion: data.clientVersion,
        model: data.model,
        effort: data.effort,
        operationId: data.operationId,
      };
    }),
  );
}

/** The agents among the rows, sorted; the seed's own change is the runtime's. */
function actorsShown(shown: { actorId?: string; clientKind?: string }[]) {
  return [
    ...new Set(
      shown
        .filter((row) => row.clientKind !== undefined)
        .map((row) => row.actorId),
    ),
  ].sort();
}

test("the attribution view names every change's agent, tool and model", async ({
  page,
}, info) => {
  test.setTimeout(420_000);
  const server = await DelightServer.start();
  try {
    await runAgents(server);

    const reader = await Agent.pair(server, "Attribution Reader");
    await reader.context(PROJECT);
    const all = (await history(reader)).entries;
    const codex = byKind(all, "codex");
    const claude = byKind(all, "claudeCode");
    expect(codex.agent).toMatchObject({
      client: { name: "codex-mcp-client", version: "0.80.0" },
      model: "gpt-6.3-astra",
      reasoningEffort: "high",
    });
    expect(claude.agent).toMatchObject({
      client: { name: "claude-code", version: "2.1.0" },
      model: "claude-sonnet-4-5",
      reasoningEffort: "medium",
    });
    const codexEntries = (await history(reader, codex.id)).entries;
    expect(codexEntries.length).toBeGreaterThan(0);
    expect(codexEntries.every((entry) => entry.actor.id === codex.id)).toBe(
      true,
    );

    const nodes = await reader.readNodes(PROJECT, BILLING);
    const codexNode = nodes.nodes.find((node) =>
      node.id.startsWith(CODEX_NODE_PREFIX),
    );
    if (!codexNode)
      throw new Error("The Codex agent's Button isn't on Billing.");

    // The feed names both agents with their tool and model, as people say
    // them, and never shows the reasoning effort.
    await page.goto(
      server.baseUrl +
        editorPath(PROJECT, { artboardId: BILLING, nodeIds: [codexNode.id] }),
    );
    await openActivity(page);
    await expect
      .poll(async () => actorsShown(await rows(page)))
      .toEqual([claude.id, codex.id].sort());
    const shown = await rows(page);
    expect(shown).toContainEqual(
      expect.objectContaining({
        actorId: codex.id,
        clientKind: "codex",
        clientName: "codex-mcp-client",
        clientVersion: "0.80.0",
        model: "gpt-6.3-astra",
        effort: undefined,
      }),
    );
    expect(shown).toContainEqual(
      expect.objectContaining({
        actorId: claude.id,
        clientKind: "claudeCode",
        clientName: "claude-code",
        clientVersion: "2.1.0",
        model: "claude-sonnet-4-5",
        effort: undefined,
      }),
    );
    const codexRow = feed(page)
      .and(page.locator(`[data-actor-id="${codex.id}"]`))
      .first();
    await expect(codexRow).toContainText(codex.displayName);
    await expect(codexRow).toContainText("Codex · GPT-6.3 Astra");
    await expect(codexRow).not.toContainText("gpt-6.3-astra");
    await expect(codexRow).not.toContainText("0.80.0");
    await expect(
      codexRow.locator(`button[data-actor-id="${codex.id}"]`),
    ).toBeVisible();

    // The selected layer names the agent that last changed it.
    const card = page
      .locator("[data-node-attribution]")
      .filter({ visible: true })
      .first();
    await expect(card).toHaveAttribute("data-node-id", codexNode.id);
    await expect(card).toHaveAttribute("data-last-actor-id", codex.id);
    await expect(card).toHaveAttribute("data-client-kind", "codex");
    await expect(card).toHaveAttribute("data-model", "gpt-6.3-astra");
    await expect(card).not.toHaveAttribute("data-effort");
    await expect(card).toContainText("Last changed by");

    // Filter by one agent: only its changes, the same ones MCP lists.
    await codexRow.locator(`button[data-actor-id="${codex.id}"]`).click();
    await expect
      .poll(async () => (await rows(page)).map((row) => row.actorId))
      .toEqual(codexEntries.map(() => codex.id));
    expect((await rows(page)).map((row) => row.operationId)).toEqual(
      codexEntries.map((entry) => entry.operationId),
    );

    // Outline its changes on the canvas, timed with the frame probe.
    await page.evaluate(() => window.__delightFrameProbe?.start());
    await page
      .getByRole("button", { name: `Outline ${codex.displayName}'s changes` })
      .click();
    const outline = page.locator("[data-attribution-highlight]");
    await expect(outline).toHaveAttribute("data-actor-id", codex.id);
    await expect(
      outline.locator(`rect[data-node-id="${codexNode.id}"]`),
    ).toHaveCount(1);
    await page.waitForTimeout(500);
    const frames = await page.evaluate(() =>
      window.__delightFrameProbe?.stop(),
    );
    console.log(`attribution outline frames: ${JSON.stringify(frames)}`);
    info.annotations.push({
      type: "frames",
      description: JSON.stringify(frames),
    });
    await page.getByRole("button", { name: "Hide outline" }).click();
    await expect(outline).toHaveCount(0);

    // Filter by client kind instead: Codex only.
    await page.getByRole("combobox", { name: "Filter by agent" }).click();
    await page.getByRole("option", { name: "All agents and people" }).click();
    await page.getByRole("combobox", { name: "Filter by client" }).click();
    await page.getByRole("option", { name: "Codex", exact: true }).click();
    await expect
      .poll(async () => (await rows(page)).map((row) => row.clientKind))
      .toEqual(codexEntries.map(() => "codex"));

    // A restart keeps every change and who made it.
    const before = (await history(reader)).entries.map(
      (entry) => entry.operationId,
    );
    await server.restart();
    await reader.connect();
    await reader.context(PROJECT);
    expect(
      (await history(reader)).entries.map((entry) => entry.operationId),
    ).toEqual(before);
    expect(
      (await history(reader, codex.id)).entries.map(
        (entry) => entry.operationId,
      ),
    ).toEqual(codexEntries.map((entry) => entry.operationId));
    await page.reload();
    await openActivity(page);
    await expect
      .poll(async () => actorsShown(await rows(page)))
      .toEqual([claude.id, codex.id].sort());
    const reloaded = await rows(page);
    expect(
      reloaded
        .filter((row) => row.actorId === codex.id)
        .map((row) => row.model),
    ).toEqual(codexEntries.map(() => "gpt-6.3-astra"));
    expect(
      reloaded
        .filter((row) => row.actorId === claude.id)
        .every(
          (row) =>
            row.model === "claude-sonnet-4-5" && row.effort === undefined,
        ),
    ).toBe(true);
  } finally {
    await server.stop();
  }
});
