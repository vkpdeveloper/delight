// Helpers for the rendered-check specs: a server with or without headless
// Chromium, the seeded Billing artboard, and the runtime's render records.

import type { Page } from "@playwright/test";
import { editorPath } from "../support/editor";
import {
  type Agent,
  type Json,
  newId,
  type ProjectContext,
  px,
  str,
} from "../support/mcp";
import { DelightServer } from "../support/server";

/** The long invoice number that can't fit 390 px on one line. */
export const INVOICE_NUMBER =
  "Invoice number INV 2026 0412 8873 5519 0034 7781 2290 6614 0057 3318";

// The run's environment, read through a name so specs can turn headless
// Chromium off for one server without touching the rest.
const env = process.env;
const CHROMIUM = "DELIGHT_CHROMIUM";

/** The Chromium the runtime may launch, if the run set one. */
export function chromiumPath(): string | undefined {
  const path = env[CHROMIUM]?.trim();
  return path && path.toLowerCase() !== "off" ? path : undefined;
}

/**
 * Starts a server. With `chromium: false` the server never sees
 * `DELIGHT_CHROMIUM`, so headless rendering is off.
 */
export async function startServer({
  chromium,
}: {
  chromium: boolean;
}): Promise<DelightServer> {
  const saved = env[CHROMIUM];
  if (chromium) {
    const path = chromiumPath();
    if (!path) {
      throw new Error("Set DELIGHT_CHROMIUM to Playwright's Chromium.");
    }
    env[CHROMIUM] = path;
  } else {
    delete env[CHROMIUM];
  }
  try {
    return await DelightServer.start();
  } finally {
    if (saved === undefined) delete env[CHROMIUM];
    else env[CHROMIUM] = saved;
  }
}

export interface Billing {
  pageId: string;
  artboardId: string;
  revision: number;
  mainId: string;
}

/** The seeded Billing artboard and its main frame. */
export async function billing(
  agent: Agent,
  projectId: string,
  context: ProjectContext,
): Promise<Billing> {
  for (const outline of context.pages) {
    const artboard = outline.artboards.find((item) => item.name === "Billing");
    if (!artboard) continue;
    const { nodes } = await agent.readNodes(projectId, artboard.id);
    const main = nodes.find((node) => node.parentId === undefined);
    if (!main) throw new Error("Billing has no main frame.");
    return {
      pageId: outline.page.id,
      artboardId: artboard.id,
      revision: artboard.revision,
      mainId: main.id,
    };
  }
  throw new Error("The seeded project has no Billing artboard.");
}

/** A text layer with the long invoice number, on one line or wrapping. */
export function invoiceText(id: string, wrap: "nowrap" | "wrap"): Json {
  return {
    id,
    kind: "text",
    name: "Invoice number",
    props: {
      content: str(INVOICE_NUMBER),
      fontSize: px(16),
      textWrap: str(wrap),
    },
  };
}

/** Adds the invoice number to Billing's main frame. */
export async function addInvoiceNumber(
  agent: Agent,
  projectId: string,
  generation: number,
  board: Billing,
  wrap: "nowrap" | "wrap",
): Promise<{ nodeId: string; revision: number; result: Json }> {
  const nodeId = newId("n");
  const result = await agent.write(
    projectId,
    { generation, artboards: { [board.artboardId]: board.revision } },
    [
      {
        op: "insertNodes",
        parent: { artboardId: board.artboardId, nodeId: board.mainId },
        position: { kind: "end" },
        nodes: [invoiceText(nodeId, wrap)],
      },
    ],
    "Add the invoice number",
  );
  return {
    nodeId,
    revision: result.artboards[board.artboardId] ?? board.revision,
    result: result as unknown as Json,
  };
}

export interface CheckStatus {
  status: "passed" | "failed" | "pending" | "unavailable" | "skipped";
  reason?: string;
  issueCount?: number;
}

export interface RenderIssue {
  rule: string;
  nodeId?: string;
  severity: string;
  message: string;
  conditions?: { width?: number; modes?: Record<string, string> };
}

export interface RenderResult {
  width: number;
  modes: Record<string, string>;
  state?: string;
  result: CheckStatus;
  screenshotUrl?: string;
  layout: { nodeId: string; overflows: boolean }[];
  issues: RenderIssue[];
}

export interface InspectOutput {
  artboardId: string;
  revision: number;
  renders: RenderResult[];
}

export async function inspect(
  agent: Agent,
  args: Json,
): Promise<InspectOutput> {
  return (await agent.call("inspect", args)) as unknown as InspectOutput;
}

export interface RenderRecord {
  artboardId: string;
  revision: number;
  width: number;
  viewport?: { width: number; height: number; deviceScaleFactor: number };
  modes: Record<string, string>;
  state?: string;
  fontSet: string[];
  renderer: "viewer" | "headless" | "none";
  result: CheckStatus;
}

/** The conditions the runtime recorded for each render of an artboard. */
export async function records(
  server: DelightServer,
  projectId: string,
  artboardId: string,
): Promise<RenderRecord[]> {
  const query = new URLSearchParams({
    project: projectId,
    artboard: artboardId,
  });
  const reply = await fetch(`${server.baseUrl}/api/render/records?${query}`);
  if (!reply.ok) {
    throw new Error(`render records: ${reply.status} ${await reply.text()}`);
  }
  return (await reply.json()) as RenderRecord[];
}

/** How the runtime's render queue stands. */
export async function renderStatus(
  server: DelightServer,
): Promise<{ headless: boolean; viewers: number }> {
  const reply = await fetch(`${server.baseUrl}/api/render/status`);
  if (!reply.ok) throw new Error(`render status: ${reply.status}`);
  return (await reply.json()) as { headless: boolean; viewers: number };
}

/** Opens the editor on Billing and waits until it takes render work. */
export async function openViewer(
  page: Page,
  server: DelightServer,
  projectId: string,
  board: Billing,
): Promise<void> {
  const path = editorPath(projectId, {
    pageId: board.pageId,
    artboardId: board.artboardId,
  });
  await page.goto(server.baseUrl + path);
  const until = Date.now() + 30_000;
  while (Date.now() < until) {
    if ((await renderStatus(server)).viewers > 0) return;
    await new Promise((done) => setTimeout(done, 200));
  }
  throw new Error("The open editor never asked for render work.");
}

/** The Light and Dark modes of the project's color collection. */
export function lightAndDark(context: ProjectContext): {
  collectionId: string;
  light: string;
  dark: string;
} {
  const collections = (
    context as unknown as {
      collections: {
        id: string;
        modes: { id: string; name: string }[];
      }[];
    }
  ).collections;
  for (const collection of collections) {
    const light = collection.modes.find((mode) => mode.name === "Light");
    const dark = collection.modes.find((mode) => mode.name === "Dark");
    if (light && dark) {
      return { collectionId: collection.id, light: light.id, dark: dark.id };
    }
  }
  throw new Error("The seeded library has no Light and Dark modes.");
}
