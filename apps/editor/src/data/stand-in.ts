import type { ArtboardSummary, LayerNode, ShellData } from "@/data/model";

/**
 * Stand-in data for the shell until the shared document model is wired up.
 * It follows the spec's reference task: an Atom project with settings
 * screens and a billing page being built by an agent.
 */

const profile: ArtboardSummary = {
  id: "ab-profile",
  name: "Profile",
  kind: "artboard",
  x: 0,
  y: 0,
  width: 1440,
  height: 960,
  children: [
    {
      id: "profile-header",
      name: "Header",
      kind: "frame",
      children: [
        { id: "profile-title", name: "Title", kind: "text" },
        { id: "profile-subtitle", name: "Subtitle", kind: "text" },
      ],
    },
    {
      id: "profile-form",
      name: "Profile form",
      kind: "frame",
      children: [
        {
          id: "profile-avatar",
          name: "Avatar",
          kind: "image",
        },
        {
          id: "profile-name",
          name: "Name field",
          kind: "instance",
          componentId: "cmp-input",
        },
        {
          id: "profile-email",
          name: "Email field",
          kind: "instance",
          componentId: "cmp-input",
        },
        {
          id: "profile-save",
          name: "Save",
          kind: "instance",
          componentId: "cmp-button",
        },
      ],
    },
  ],
};

const billing: ArtboardSummary = {
  id: "ab-billing",
  name: "Billing",
  kind: "artboard",
  x: 1600,
  y: 0,
  width: 1440,
  height: 960,
  children: [
    {
      id: "billing-header",
      name: "Header",
      kind: "frame",
      children: [{ id: "billing-title", name: "Title", kind: "text" }],
    },
    {
      id: "billing-payment",
      name: "Payment method",
      kind: "instance",
      componentId: "cmp-card",
      children: [
        { id: "billing-card-label", name: "Card label", kind: "text" },
        {
          id: "billing-update",
          name: "Update card",
          kind: "instance",
          componentId: "cmp-button",
        },
      ],
    },
    {
      id: "billing-invoices",
      name: "Invoice list",
      kind: "frame",
      children: [
        { id: "billing-row-1", name: "Invoice row", kind: "frame" },
        { id: "billing-row-2", name: "Invoice row", kind: "frame" },
        { id: "billing-row-3", name: "Invoice row", kind: "frame" },
      ],
    },
  ],
};

const billingPhone: ArtboardSummary = {
  id: "ab-billing-phone",
  name: "Billing / Phone",
  kind: "artboard",
  x: 3200,
  y: 0,
  width: 390,
  height: 844,
  children: [
    { id: "billing-phone-title", name: "Title", kind: "text" },
    {
      id: "billing-phone-update",
      name: "Update card",
      kind: "instance",
      componentId: "cmp-button",
    },
  ],
};

const specimens: ArtboardSummary = {
  id: "ab-specimens",
  name: "Button specimens",
  kind: "artboard",
  x: 0,
  y: 0,
  width: 960,
  height: 640,
  children: [
    {
      id: "spec-button",
      name: "Button",
      kind: "component",
      children: [{ id: "spec-button-label", name: "Label", kind: "text" }],
    },
  ],
};

export const standInData: ShellData = {
  project: {
    id: "prj-atom",
    name: "Atom",
    componentCount: 14,
    tokenCount: 86,
  },
  pages: [
    {
      id: "page-settings",
      name: "Settings",
      artboards: [profile, billing, billingPhone],
    },
    { id: "page-foundation", name: "Foundation", artboards: [specimens] },
  ],
  components: [
    {
      id: "cmp-button",
      name: "Button",
      group: "Actions",
      variants: ["primary", "secondary", "destructive", "ghost", "icon"],
      instanceCount: 24,
    },
    {
      id: "cmp-input",
      name: "Input",
      group: "Forms",
      variants: ["default", "invalid"],
      instanceCount: 11,
    },
    {
      id: "cmp-card",
      name: "Card",
      group: "Layout",
      variants: ["default", "inset"],
      instanceCount: 7,
    },
    {
      id: "cmp-badge",
      name: "Badge",
      group: "Display",
      variants: ["default", "outline"],
      instanceCount: 5,
    },
    {
      id: "cmp-avatar",
      name: "Avatar",
      group: "Display",
      variants: ["image", "initials"],
      instanceCount: 3,
    },
  ],
  assets: [
    {
      id: "as-logo",
      name: "Atom logo",
      kind: "image",
      detail: "SVG · 2 KB",
    },
    {
      id: "as-portrait",
      name: "Portrait",
      kind: "image",
      detail: "PNG · 84 KB",
    },
    {
      id: "as-inter",
      name: "Inter",
      kind: "font",
      detail: "Variable · embedded",
    },
    {
      id: "as-card-icon",
      name: "Credit card",
      kind: "icon",
      detail: "Icon · 24 px",
    },
  ],
  collaborators: [
    { id: "person-you", kind: "person", name: "You", state: "idle" },
    {
      id: "agent-codex",
      kind: "agent",
      name: "Codex",
      client: "Codex",
      model: "GPT-6.3 Astra",
      reasoningEffort: "high",
      colorSlot: 1,
      state: "writing",
      artboardId: "ab-billing",
      activity: "Building the invoice list",
    },
    {
      id: "agent-t3",
      kind: "agent",
      name: "T3 Code",
      client: "T3 Code",
      model: "GPT-6.3 Astra",
      reasoningEffort: "low",
      colorSlot: 2,
      state: "checking",
      artboardId: "ab-billing-phone",
      activity: "Checking both widths",
    },
  ],
  activity: [
    {
      id: "act-1",
      actorId: "agent-codex",
      text: "Read the selection",
      tool: "selection",
      at: "2026-12-17T21:58:00Z",
      nodeId: "ab-profile",
    },
    {
      id: "act-2",
      actorId: "agent-codex",
      text: "Created artboard Billing",
      tool: "canvas",
      at: "2026-12-17T21:58:30Z",
      nodeId: "ab-billing",
    },
    {
      id: "act-3",
      actorId: "agent-codex",
      text: "Set 12 text layers",
      tool: "write",
      at: "2026-12-17T21:59:10Z",
      nodeId: "billing-invoices",
    },
    {
      id: "act-4",
      actorId: "agent-t3",
      text: "Inspected Billing at 390 and 1440 px",
      tool: "inspect",
      at: "2026-12-17T22:00:05Z",
      nodeId: "ab-billing-phone",
    },
    {
      id: "act-5",
      actorId: "agent-t3",
      text: "Lint: 1 raw colour flagged",
      tool: "lint",
      at: "2026-12-17T22:00:40Z",
      nodeId: "billing-update",
    },
  ],
  issues: [
    {
      id: "iss-overflow",
      rule: "overflow",
      severity: "error",
      message: "A long invoice number overflows its row at 390 px",
      nodeId: "billing-row-2",
      artboardId: "ab-billing",
      width: 390,
      mode: "light",
      actorId: "agent-codex",
      suggestion: "Let the number wrap or truncate it",
    },
    {
      id: "iss-raw-color",
      rule: "no-raw-colors",
      severity: "warning",
      message: "Update card uses a raw blue instead of a Button variant",
      nodeId: "billing-update",
      artboardId: "ab-billing",
      actorId: "agent-codex",
      suggestion: 'Use <Button variant="primary" size="lg">',
    },
    {
      id: "iss-contrast",
      rule: "contrast",
      severity: "info",
      message: "Subtitle contrast is 4.6:1 in Dark, close to the limit",
      nodeId: "profile-subtitle",
      artboardId: "ab-profile",
      mode: "dark",
    },
  ],
  checkpoints: [
    {
      id: "cp-foundation",
      name: "Foundation",
      at: "2026-12-17T20:10:00Z",
      actorId: "agent-codex",
      note: "Palette, type scale, spacing and core controls",
      changedArtboards: 1,
    },
    {
      id: "cp-profile",
      name: "Profile reviewed",
      at: "2026-12-17T21:30:00Z",
      actorId: "person-you",
      changedArtboards: 1,
    },
  ],
};

/** Walks a layer tree depth first. */
export function walkLayers(
  nodes: readonly LayerNode[],
  visit: (node: LayerNode, depth: number, parent: LayerNode | null) => void,
  depth = 0,
  parent: LayerNode | null = null,
): void {
  for (const node of nodes) {
    visit(node, depth, parent);
    if (node.children) walkLayers(node.children, visit, depth + 1, node);
  }
}

function findInTree(nodes: readonly LayerNode[], id: string): LayerNode | null {
  for (const node of nodes) {
    if (node.id === id) return node;
    const found = node.children ? findInTree(node.children, id) : null;
    if (found) return found;
  }
  return null;
}

/** Finds a node and its artboard anywhere in the project. */
export function findNode(
  data: ShellData,
  id: string,
): { node: LayerNode; artboard: ArtboardSummary; pageId: string } | null {
  for (const page of data.pages) {
    for (const artboard of page.artboards) {
      const node =
        artboard.id === id ? artboard : findInTree(artboard.children ?? [], id);
      if (node) return { node, artboard, pageId: page.id };
    }
  }
  return null;
}

/** The ids of every ancestor of a node, outermost first. */
export function ancestorIds(data: ShellData, id: string): string[] {
  const path: string[] = [];
  const visit = (nodes: readonly LayerNode[], trail: string[]): boolean => {
    for (const node of nodes) {
      if (node.id === id) {
        path.push(...trail);
        return true;
      }
      if (node.children && visit(node.children, [...trail, node.id]))
        return true;
    }
    return false;
  };
  for (const page of data.pages) if (visit(page.artboards, [])) break;
  return path;
}
