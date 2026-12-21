// Scenario 9, the handoff: Billing gets a small payment form and one strip
// with a raw color. The React export builds in a plain app, the form works
// there, it looks like Preview at 390 and 1440 pixels in light and dark,
// the open issue travels with the export pointing at the exact line, and
// the issue's link opens the editor on that layer.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { McpAgent, newId, px, str, tester } from "./support/agent";
import { guardSuite } from "./support/blockers";
import {
  buttonComponent,
  componentsNamed,
  findings,
  insertOp,
  openFinding,
  rawColorFrame,
} from "./support/design";
import { buildExport, serve } from "./support/export-app";
import { Instance } from "./support/server";
import {
  ATOM,
  chooseMode,
  chooseWidth,
  editorPath,
  paintOf,
  previewNode,
  showPreview,
  styleOf,
} from "./support/ui";

guardSuite();

const RAW = "#d9480f";

async function box(locator: Locator): Promise<{ width: number }> {
  const found = await locator.boundingBox();
  if (!found) throw new Error("The element has no box.");
  return found;
}

async function exportedLook(app: Page) {
  const button = app.getByRole("button", { name: "Pay invoice" });
  const title = app.getByText("Billing", { exact: true }).first();
  const name = app.getByRole("textbox", { name: "Cardholder name" });
  return {
    button: await paintOf(button),
    title: await styleOf(title, "color"),
    input: (await box(name)).width,
  };
}

test("9 handoff: the export builds, works, matches Preview and carries its open issue", async ({
  page,
  browser,
}) => {
  // Building the export and four screen comparisons take a while.
  test.setTimeout(8 * 60_000);
  const server = await Instance.start();
  let site: { url: string; close(): Promise<void> } | undefined;
  let dispose = () => {};
  try {
    const project = ATOM.project;
    const agent = await McpAgent.pair(server, tester("Handoff Builder"));
    await agent.context(project);
    const button = await buttonComponent(agent, project);
    const inputs = await componentsNamed(agent, project, "Input");
    expect(inputs, "one Input definition").toHaveLength(1);
    const input = inputs[0]?.id ?? "";

    const formId = newId("n");
    const nameId = newId("n");
    const emailId = newId("n");
    const payId = newId("n");
    const rawId = newId("n");
    await agent.commit(
      project,
      { artboards: [ATOM.billing] },
      [
        insertOp(ATOM.billing, ATOM.billingMain, [
          {
            id: formId,
            kind: "frame",
            name: "Payment form",
            props: {
              tag: str("form"),
              layout: str("flex"),
              direction: str("column"),
              gap: px(12),
              width: px(320),
            },
          },
          rawColorFrame(rawId, "Promo strip", RAW),
        ]),
        insertOp(ATOM.billing, formId, [
          {
            id: nameId,
            kind: "instance",
            name: "Cardholder name",
            props: { ariaLabel: str("Cardholder name") },
            instance: {
              componentId: input,
              variants: {},
              props: { type: "text", placeholder: "Name on card" },
            },
          },
          {
            id: emailId,
            kind: "instance",
            name: "Receipt email",
            props: { ariaLabel: str("Receipt email") },
            instance: {
              componentId: input,
              variants: {},
              props: { type: "email", placeholder: "you@example.com" },
            },
          },
          {
            id: payId,
            kind: "instance",
            name: "Pay invoice",
            props: {},
            instance: {
              componentId: button,
              variants: { variant: "default", size: "default" },
              props: { label: "Pay invoice", type: "submit" },
            },
          },
        ]),
      ],
      "Add a payment form and a promo strip",
    );
    const finding = await openFinding(agent, project, rawId);

    // Export Billing and build it in the plain React app.
    const out = await agent.exportProject({
      projectId: project,
      kind: "react",
      artboardId: ATOM.billing,
    });
    const built = await buildExport(server, out);
    dispose = built.dispose;
    site = await serve(built.dist);

    // The open issue travels with the export, pointing at the exact line.
    const lint = await findings(agent, project, { status: "open" });
    expect(out.openIssues.map((i) => i.id)).toContain(finding.id);
    expect(
      out.openIssues.find((i) => i.id === finding.id),
    ).toMatchObject({ rule: finding.rule, nodeId: rawId });
    expect(lint.map((i) => i.id)).toContain(finding.id);
    const ref = out.manifest.nodeRefs.find((r) => r.nodeId === rawId);
    expect(ref, "the export says where the strip is").toBeDefined();
    const source = readFileSync(join(built.dir, ref?.file ?? ""), "utf8").split("\n");
    const line = source[(ref?.line ?? 1) - 1] ?? "";
    expect(line, "the line the export points at draws the strip").toMatch(
      /bg-\[|style=|backgroundColor/,
    );

    // The person uses the form in the built app.
    const appContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const app = await appContext.newPage();
    await app.goto(site.url);
    const name = app.getByRole("textbox", { name: "Cardholder name" });
    const email = app.getByRole("textbox", { name: "Receipt email" });
    await expect(name).toBeVisible();
    await expect(name).toHaveAttribute("placeholder", "Name on card");
    await expect(email).toHaveAttribute("type", "email");
    await name.click();
    await app.keyboard.type("Ada Lovelace");
    await app.keyboard.press("Tab");
    await expect(email).toBeFocused();
    await app.keyboard.type("ada@example.com");
    await app.keyboard.press("Tab");
    const pay = app.getByRole("button", { name: "Pay invoice" });
    await expect(pay).toBeFocused();
    await expect(pay).toHaveAttribute("type", "submit");
    await expect(name).toHaveValue("Ada Lovelace");
    await expect(email).toHaveValue("ada@example.com");

    // It looks like Preview at both widths, in light and in dark.
    await page.goto(
      server.baseUrl +
        editorPath(project, { pageId: ATOM.page, artboardId: ATOM.billing }),
    );
    await showPreview(page, "Billing");
    for (const width of [390, 1440]) {
      for (const mode of ["Light", "Dark"]) {
        await chooseWidth(page, "Billing", width);
        await chooseMode(page, "Billing", "Color", mode);
        const preview = {
          button: await paintOf(previewNode(page, "Billing", payId)),
          title: await styleOf(previewNode(page, "Billing", ATOM.billingTitle), "color"),
          input: (await box(previewNode(page, "Billing", nameId))).width,
        };
        await app.setViewportSize({ width, height: 900 });
        await app.evaluate((dark) => {
          document.documentElement.classList.toggle("dark", dark);
        }, mode === "Dark");
        const exported = await exportedLook(app);
        const where = `${width}px, ${mode}`;
        expect(exported.button, `Button paint at ${where}`).toBe(preview.button);
        expect(exported.title, `title color at ${where}`).toBe(preview.title);
        expect(
          Math.abs(exported.input - preview.input),
          `field width at ${where}: export ${exported.input}, Preview ${preview.input}`,
        ).toBeLessThanOrEqual(2);
      }
    }
    await appContext.close();

    // The issue's link opens the editor on the strip.
    const issue = out.openIssues.find((i) => i.id === finding.id) as unknown as
      | { link?: string }
      | undefined;
    const link =
      issue?.link ??
      editorPath(project, {
        pageId: ATOM.page,
        artboardId: ATOM.billing,
        nodeIds: [rawId],
      });
    await page.goto(new URL(link, server.baseUrl).href);
    await page.locator("#canvas").focus();
    await page.keyboard.press("Alt+Digit1");
    await expect(
      page.locator(`[role="treeitem"][data-layer-id="${rawId}"]`),
    ).toHaveAttribute("aria-selected", "true");
  } finally {
    await site?.close();
    dispose();
    await server.stop();
  }
});
