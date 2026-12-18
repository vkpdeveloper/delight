// Builders for the layers, tokens and findings the scenarios use, so each
// spec reads as the story it checks.

import { expect, type Locator, type Page } from "@playwright/test";
import {
  color,
  type Json,
  type McpAgent,
  newId,
  type NodeRecord,
  px,
  str,
} from "./agent";

/** The starter Button's component ID, read from the library. */
export async function buttonComponent(
  agent: McpAgent,
  projectId: string,
): Promise<string> {
  const out = (await agent.call("components", {
    action: "list",
    projectId,
  })) as { components: { id: string; name: string }[] };
  const buttons = out.components.filter((c) => c.name === "Button");
  expect(buttons, "one Button definition in the library").toHaveLength(1);
  return buttons[0]?.id ?? "";
}

/** Every component named `name` in the library. */
export async function componentsNamed(
  agent: McpAgent,
  projectId: string,
  name: string,
): Promise<{ id: string; name: string }[]> {
  const out = (await agent.call("components", {
    action: "list",
    projectId,
  })) as { components: { id: string; name: string }[] };
  return out.components.filter((c) => c.name === name);
}

/** A linked Button instance. */
export function buttonNode(
  id: string,
  componentId: string,
  label: string,
  variant = "default",
): Json {
  return {
    id,
    kind: "instance",
    name: label,
    props: {},
    instance: {
      componentId,
      variants: { variant, size: "default" },
      props: { label },
    },
  };
}

/** A text layer in the flow of its parent. */
export function textNode(id: string, name: string, content: string): Json {
  return {
    id,
    kind: "text",
    name,
    props: { content: str(content), fontSize: px(16) },
  };
}

/** Inserts nodes at the end of a parent layer. */
export function insertOp(
  artboardId: string,
  parentId: string | undefined,
  nodes: Json[],
): Json {
  return {
    op: "insertNodes",
    parent: parentId ? { artboardId, nodeId: parentId } : { artboardId },
    position: { kind: "end" },
    nodes,
  };
}

/** Sets a Button instance's label. */
export function relabelOp(nodeId: string, label: string): Json {
  return { op: "setInstance", nodeId, props: { label } };
}

/** The label of an instance, as the runtime stores it. */
export function labelOf(node: NodeRecord | undefined): unknown {
  return node?.instance?.props?.label;
}

/** The text of a text layer. */
export function contentOf(node: NodeRecord | undefined): unknown {
  return node?.props?.content?.value;
}

/** A frame filled with a raw color, which the lint rules flag. */
export function rawColorFrame(id: string, name: string, fill: string): Json {
  return {
    id,
    kind: "frame",
    name,
    props: {
      width: px(160),
      height: px(48),
      fill: color(fill),
    },
  };
}

/**
 * Ops that add a collection with one mode and one color token per entry,
 * so a raw color matches exactly one token and its finding has a fix.
 */
export function colorTokens(colors: Record<string, string>): Json[] {
  const collectionId = newId("col");
  const modeId = newId("mode");
  const ops: Json[] = [
    {
      op: "createCollection",
      id: collectionId,
      name: "Acceptance colors",
      modes: [{ id: modeId, name: "Default" }],
    },
  ];
  for (const [name, value] of Object.entries(colors)) {
    ops.push({
      op: "createVariable",
      id: newId("var"),
      collectionId,
      name,
      type: "color",
      tier: "semantic",
      values: { [modeId]: { kind: "color", value } },
    });
  }
  return ops;
}

export interface Finding {
  id: string;
  rule: string;
  severity: string;
  status: string;
  message: string;
  artboardId?: string;
  nodeId?: string;
  changeAuthor?: string;
  suggestions: { description: string; ops: Json[] }[];
}

export async function findings(
  agent: McpAgent,
  projectId: string,
  filter: Json = {},
): Promise<Finding[]> {
  const out = (await agent.call("lint", {
    action: "list",
    projectId,
    filter,
  })) as { issues: Finding[] };
  return out.issues;
}

/** The open finding of `rule` on `nodeId`, once the runtime records it. */
export async function openFinding(
  agent: McpAgent,
  projectId: string,
  nodeId: string,
  rule = "no-raw-colors",
): Promise<Finding> {
  let found: Finding | undefined;
  await expect
    .poll(
      async () => {
        const open = await findings(agent, projectId, { status: "open", rule });
        found = open.find((finding) => finding.nodeId === nodeId);
        return found !== undefined;
      },
      { message: `an open ${rule} finding on ${nodeId}` },
    )
    .toBe(true);
  if (!found) throw new Error("unreachable");
  return found;
}

/** Waits until no open finding of `rule` is left on `nodeId`. */
export async function noOpenFinding(
  agent: McpAgent,
  projectId: string,
  nodeId: string,
  rule = "no-raw-colors",
): Promise<void> {
  await expect
    .poll(
      async () => {
        const open = await findings(agent, projectId, { status: "open", rule });
        return open.filter((finding) => finding.nodeId === nodeId).length;
      },
      { message: `no open ${rule} finding left on ${nodeId}` },
    )
    .toBe(0);
}

/** Opens the issues panel from the keyboard. */
export async function openIssues(page: Page): Promise<Locator> {
  const panel = page.getByRole("region", { name: "Issues" });
  if (!(await panel.isVisible())) {
    await page.locator("#canvas").focus();
    await page.keyboard.press("Alt+Digit0");
  }
  await expect(panel).toBeVisible();
  return panel;
}

export function issueRow(panel: Locator, issueId: string): Locator {
  return panel.locator(`[data-issue-id="${issueId}"]`);
}

/** A small SVG logo, as base64, for an image asset. */
export const LOGO_SVG = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 40 40"><rect width="40" height="40" rx="8" fill="#2f6fed"/><circle cx="20" cy="20" r="9" fill="#ffffff"/></svg>',
).toString("base64");

/** The logo's bytes, as the export must give them back. */
export const LOGO_BYTES = Buffer.from(LOGO_SVG, "base64");

/** Uploads the logo to the library and returns its asset ID. */
export async function uploadLogo(
  agent: McpAgent,
  projectId: string,
  name = "logo.svg",
): Promise<string> {
  const expectNow = await agent.expect(projectId, { library: true });
  const out = (await agent.call("assets", {
    action: "upload",
    projectId,
    name,
    mime: "image/svg+xml",
    dataBase64: LOGO_SVG,
    operationId: newId("op"),
    expect: { generation: expectNow.generation, library: expectNow.library },
  })) as { assets: { id: string }[] };
  const id = out.assets[0]?.id;
  if (!id) throw new Error("The upload returned no asset.");
  return id;
}

/** An image layer showing a library asset. */
export function imageNode(id: string, name: string, assetId: string): Json {
  return {
    id,
    kind: "image",
    name,
    props: {
      assetId: str(assetId),
      width: px(40),
      height: px(40),
      alt: str(name),
    },
  };
}

/** A component definition with one class swapped everywhere it appears. */
export function swapClass(definition: Json, from: string, to: string): Json {
  return JSON.parse(
    JSON.stringify(definition).replaceAll(from, to),
  ) as Json;
}
