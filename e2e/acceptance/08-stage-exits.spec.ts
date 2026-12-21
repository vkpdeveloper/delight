// Scenario 8, the stage exits: the checks each stage of the plan ends on,
// run end to end against the release binary.
//
// 1. A Button placed by hand and one placed by an agent follow one
//    definition change together.
// 2. Raw color findings are fixed from the canvas and through MCP.
// 3. An old version comes back while a Codex and a Claude Code agent are
//    connected, and their stale writes are refused with a reason.
// 4. A copied project file works in a clean folder with no network, the
//    access boundaries of agent tokens hold, and the export builds.

import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  CLAUDE_CODE,
  CODEX,
  errorCode,
  McpAgent,
  newId,
  revisionOf,
  tester,
} from "./support/agent";
import { guardSuite, honestChecks } from "./support/blockers";
import {
  buttonComponent,
  buttonNode,
  colorTokens,
  insertOp,
  issueRow,
  noOpenFinding,
  openFinding,
  openIssues,
  rawColorFrame,
  swapClass,
} from "./support/design";
import { buildExport, exportText } from "./support/export-app";
import { ATOM_FILE, Instance } from "./support/server";
import {
  ATOM,
  artboardOnCanvas,
  focusCanvas,
  openEditor,
  previewNode,
  radiusOf,
  showPreview,
} from "./support/ui";

guardSuite();

test.describe("8 stage exits", () => {
  test("a definition change reaches a hand-placed and an agent-placed Button", async ({
    page,
  }) => {
    const server = await Instance.start();
    try {
      const project = ATOM.project;
      const agent = await McpAgent.pair(server, tester("Stage Builder"));
      await agent.context(project);
      const componentId = await buttonComponent(agent, project);
      const before = new Set(
        (await agent.readNodes(project, ATOM.settings)).map((n) => n.id),
      );

      await openEditor(page, server, {
        pageId: ATOM.page,
        artboardId: ATOM.settings,
        nodeIds: [ATOM.settingsMain],
      });
      await focusCanvas(page);
      await page.keyboard.press("Alt+Digit2");
      await page
        .getByRole("region", { name: "Components" })
        .getByRole("button", { name: "Insert Button", exact: true })
        .click();
      let manualId = "";
      await expect
        .poll(async () => {
          const added = (await agent.readNodes(project, ATOM.settings)).find(
            (n) => !before.has(n.id) && n.instance?.componentId === componentId,
          );
          manualId = added?.id ?? "";
          return manualId;
        })
        .not.toBe("");

      const agentId = newId("n");
      const written = await agent.commit(
        project,
        { artboards: [ATOM.settings] },
        [insertOp(ATOM.settings, ATOM.settingsMain, [buttonNode(agentId, componentId, "Agent save")])],
        "Add a save Button",
      );
      await honestChecks(server, written, "Adding a Button");

      const definition = await agent.component(project, componentId);
      await agent.commit(
        project,
        { library: true },
        [{ op: "updateComponent", definition: swapClass(definition, "rounded-md", "rounded-full") }],
        "Round every Button fully",
      );

      await showPreview(page, "Settings");
      for (const id of [manualId, agentId]) {
        await expect
          .poll(() => radiusOf(previewNode(page, "Settings", id)), {
            message: `Button ${id} follows the new corners`,
          })
          .toMatch(/^(9999|3\.?\d*e\+?\d+|[1-9]\d{2,})px$/);
      }
      const usages = await agent.componentUsages(project, componentId);
      expect(usages.map((u) => u.nodeId)).toEqual(
        expect.arrayContaining([manualId, agentId]),
      );
    } finally {
      await server.stop();
    }
  });

  test("raw colors are fixed from the canvas and through MCP", async ({ page }) => {
    const server = await Instance.start();
    try {
      const project = ATOM.project;
      const agent = await McpAgent.pair(server, tester("Color Fixer"));
      await agent.context(project);
      const blue = "#2f6fed";
      const green = "#1f9d55";
      await agent.commit(
        project,
        { library: true },
        colorTokens({ "acceptance.blue": blue, "acceptance.green": green }),
        "Add two color tokens",
      );
      const byHand = newId("n");
      const byAgent = newId("n");
      await agent.commit(
        project,
        { artboards: [ATOM.billing] },
        [
          insertOp(ATOM.billing, ATOM.billingMain, [
            rawColorFrame(byHand, "Blue strip", blue),
            rawColorFrame(byAgent, "Green strip", green),
          ]),
        ],
        "Add two strips with raw colors",
      );
      const handFinding = await openFinding(agent, project, byHand);
      const agentFinding = await openFinding(agent, project, byAgent);
      expect(handFinding.suggestions.length).toBeGreaterThan(0);
      expect(agentFinding.suggestions.length).toBeGreaterThan(0);

      // From the canvas: the Issues panel previews the fix, then applies it.
      await openEditor(page, server, { pageId: ATOM.page, artboardId: ATOM.billing });
      const panel = await openIssues(page);
      const row = issueRow(panel, handFinding.id);
      await expect(row).toBeVisible();
      await row.getByRole("button", { name: "Preview fix" }).click();
      const preview = row.getByRole("group", { name: /^Fix for / });
      await expect(preview).toBeVisible();
      await preview.getByRole("button", { name: "Apply fix" }).click();
      await noOpenFinding(agent, project, byHand);

      // Through MCP: the agent applies the other suggestion.
      const context = await agent.context(project);
      await agent.lint({
        action: "applyFix",
        projectId: project,
        issueId: agentFinding.id,
        operationId: newId("op"),
        expect: {
          generation: context.project.generation,
          artboards: { [ATOM.billing]: revisionOf(context, ATOM.billing) },
          library: context.project.libraryRevision,
        },
      });
      await noOpenFinding(agent, project, byAgent);
      for (const id of [byHand, byAgent]) {
        const node = await agent.node(project, ATOM.billing, id);
        expect(node?.props.fill?.kind, `${id} now uses a token`).toBe("token");
      }
      await expect(issueRow(panel, agentFinding.id)).toHaveCount(0);
    } finally {
      await server.stop();
    }
  });

  test("an old version comes back with two agents connected, and their stale writes are refused", async ({
    page,
  }) => {
    const server = await Instance.start();
    try {
      const project = ATOM.project;
      const codex = await McpAgent.pair(server, CODEX);
      const claude = await McpAgent.pair(server, CLAUDE_CODE);
      const codexActor = await codex.actor(project);
      const claudeActor = await claude.actor(project);
      const componentId = await buttonComponent(codex, project);
      await codex.saveCheckpoint(project, "Before the agents");

      const codexId = newId("n");
      const claudeId = newId("n");
      await codex.commit(
        project,
        { artboards: [ATOM.billing] },
        [insertOp(ATOM.billing, ATOM.billingMain, [buttonNode(codexId, componentId, "Codex pay")])],
        "Add a pay Button",
      );
      await claude.commit(
        project,
        { artboards: [ATOM.billing] },
        [insertOp(ATOM.billing, ATOM.billingMain, [buttonNode(claudeId, componentId, "Claude cancel")])],
        "Add a cancel Button",
      );
      const codexExpect = await codex.expect(project, { artboards: [ATOM.billing] });
      const claudeExpect = await claude.expect(project, { artboards: [ATOM.billing] });

      // The person restores the old version from Version history.
      await openEditor(page, server, { pageId: ATOM.page, artboardId: ATOM.billing });
      await page.getByRole("button", { name: "Version history" }).first().click();
      const versions = page.getByRole("list", { name: "Versions" });
      await versions
        .locator('li[aria-label="Before the agents"]')
        .getByRole("button", { name: "Restore…" })
        .click();
      const dialog = page.getByRole("dialog", { name: "Restore Before the agents?" });
      await expect(dialog).toBeVisible();
      const working = dialog.getByRole("list", { name: "Working now" });
      await expect(working).toContainText(codexActor.displayName);
      await expect(working).toContainText(claudeActor.displayName);
      await expect(
        dialog.getByRole("list", { name: "Artboards that change" }),
      ).toContainText("Billing");
      await dialog.getByRole("button", { name: "Restore Before the agents" }).click();
      await expect(dialog).toBeHidden();
      await expect(artboardOnCanvas(page, ATOM.billing)).toBeVisible();
      await expect(page.locator(`[data-node-id="${codexId}"]`)).toHaveCount(0);
      await expect(page.locator(`[data-node-id="${claudeId}"]`)).toHaveCount(0);

      // Both agents still hold the old generation; their writes are refused.
      for (const [agent, expectOld, id] of [
        [codex, codexExpect, codexId],
        [claude, claudeExpect, claudeId],
      ] as const) {
        const refused = await agent
          .write(project, expectOld, [{ op: "setInstance", nodeId: id, props: { label: "Late" } }], "Relabel after the restore")
          .then(
            () => undefined,
            (error: unknown) => error,
          );
        expect(refused, "a stale write after a restore is refused").toBeDefined();
        expect(errorCode(refused)).toBe("stale_generation");
      }
      const history = await codex.history(project);
      expect(history.some((h) => h.label === "Relabel after the restore")).toBe(false);
      expect(await codex.node(project, ATOM.billing, codexId)).toBeUndefined();

      // Each agent recovers by reading again.
      await codex.commit(
        project,
        { artboards: [ATOM.billing] },
        [insertOp(ATOM.billing, ATOM.billingMain, [buttonNode(newId("n"), componentId, "Codex again")])],
        "Add the pay Button again",
      );
    } finally {
      await server.stop();
    }
  });

  test("a copied file works in a clean folder offline, tokens keep their limits, and the export builds", async ({
    browser,
  }) => {
    // A second server and a production build of the export take a while.
    test.setTimeout(8 * 60_000);
    const original = await Instance.start();
    const clean = mkdtempSync(join(tmpdir(), "delight-clean-"));
    let copy: Instance | undefined;
    try {
      const project = ATOM.project;
      const setup = await McpAgent.pair(original, tester("File Mover"));
      await setup.context(project);
      await setup.commit(
        project,
        { artboards: [ATOM.billing] },
        [
          {
            op: "patchNode",
            nodeId: ATOM.billingTitle,
            set: { content: { kind: "string", value: "Billing and invoices" } },
          },
        ],
        "Rename the Billing title",
      );
      await original.halt();
      cpSync(join(original.projectsDir, ATOM_FILE), join(clean, ATOM_FILE));

      // A new server on another port, with only the copied file.
      copy = await Instance.start({ from: clean, label: "clean" });
      const context = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      const outside: string[] = [];
      await context.route("**/*", (route) => {
        const url = new URL(route.request().url());
        if (url.hostname === "127.0.0.1" || url.hostname === "localhost") {
          return route.continue();
        }
        outside.push(url.href);
        return route.abort("internetdisconnected");
      });
      const page = await context.newPage();
      await openEditor(page, copy, { pageId: ATOM.page, artboardId: ATOM.billing });
      await expect(page.locator(`[data-node-id="${ATOM.billingTitle}"]`).first()).toContainText(
        "Billing and invoices",
      );
      await showPreview(page, "Billing");
      await expect(previewNode(page, "Billing", ATOM.billingButton)).toBeVisible();
      await focusCanvas(page);
      await page.keyboard.press("Alt+Digit3");
      await page.keyboard.press("Alt+Digit2");
      expect(outside, "the editor asked for nothing beyond this computer").toEqual([]);
      await context.close();

      // Access boundaries (plan, stage 4): a credential without restore
      // permission can't restore, a read-only one can't write or export, a
      // credential scoped to atom.delight can't use another project, a
      // revoked one is turned away, and a cross-origin socket is refused.
      const admin = await McpAgent.pair(copy, tester("Copy Admin"));
      await admin.context(project);
      const before = await admin.saveCheckpoint(project, "On the new computer");
      const refusal = (attempt: Promise<unknown>) =>
        attempt.then(
          () => undefined,
          (error: unknown) => error,
        );

      const noRestore = await McpAgent.pair(copy, tester("No Restore"), {
        permissions: ["read", "subscribe", "write", "export", "inspect"],
      });
      await noRestore.context(project);
      const restoreRefused = await refusal(noRestore.restore(project, before));
      expect(restoreRefused, "restore without the permission is refused").toBeDefined();
      expect(errorCode(restoreRefused)).toBe("permission_denied");

      const reader = await McpAgent.pair(copy, tester("Read Only"), {
        permissions: ["read"],
      });
      await reader.context(project);
      const readerWrite = await refusal(
        reader.commit(
          project,
          { artboards: [ATOM.billing] },
          [{ op: "patchNode", nodeId: ATOM.billingTitle, set: { content: { kind: "string", value: "Nope" } } }],
          "Try to rename",
        ),
      );
      expect(errorCode(readerWrite)).toBe("permission_denied");
      const readerExport = await refusal(
        reader.exportProject({ projectId: project, kind: "react", artboardId: ATOM.billing }),
      );
      expect(errorCode(readerExport)).toBe("permission_denied");

      const made = (await admin.call("project", {
        action: "create",
        name: "Private notes",
        starter: true,
      })) as { projects: { project: { id: string }; fileName: string }[] };
      const other = made.projects[0]?.project.id ?? "";
      expect(other).not.toBe("");
      const scoped = await McpAgent.pair(copy, tester("Atom Only"), {
        projects: [ATOM_FILE],
      });
      await scoped.context(project);
      const outsideScope = await refusal(scoped.context(other));
      expect(outsideScope, "a scoped credential can't open another project").toBeDefined();
      expect(errorCode(outsideScope)).toBe("permission_denied");

      const revoked = await McpAgent.pair(copy, tester("Soon Revoked"));
      await revoked.context(project);
      const revoke = await fetch(`${copy.baseUrl}/api/agents/${revoked.agentId}`, {
        method: "DELETE",
      });
      expect(revoke.ok, "revoking the credential").toBe(true);
      const afterRevoke = await refusal(revoked.context(project));
      expect(afterRevoke, "a revoked credential is turned away").toBeDefined();
      const revokedText = String(
        afterRevoke instanceof Error ? afterRevoke.message : afterRevoke,
      );
      expect(
        errorCode(afterRevoke) === "unauthorized" || /HTTP 401/.test(revokedText),
        `a revoked credential gets unauthorized: ${revokedText}`,
      ).toBe(true);

      const socket = await new Promise<number>((done, fail) => {
        const request = httpRequest(`${copy?.baseUrl}/ws`, {
          headers: {
            Connection: "Upgrade",
            Upgrade: "websocket",
            Origin: "https://elsewhere.example",
            "Sec-WebSocket-Version": "13",
            "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
          },
        });
        request.once("upgrade", (_reply, upgraded) => {
          upgraded.destroy();
          done(101);
        });
        request.once("response", (reply) => {
          reply.resume();
          done(reply.statusCode ?? 0);
        });
        request.once("error", fail);
        request.end();
      });
      expect(socket, "a cross-origin socket is refused").not.toBe(101);
      expect(socket).toBeGreaterThanOrEqual(400);

      const title = await admin.node(project, ATOM.billing, ATOM.billingTitle);
      expect(title?.props.content?.value).toBe("Billing and invoices");

      // The export of Billing builds in a plain React app.
      const out = await admin.exportProject({
        projectId: project,
        kind: "react",
        artboardId: ATOM.billing,
      });
      expect(await exportText(copy, out)).toContain("Billing and invoices");
      const app = await buildExport(copy, out);
      app.dispose();
    } finally {
      await copy?.stop();
      await original.stop();
      rmSync(clean, { recursive: true, force: true });
    }
  });
});
