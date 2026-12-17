// Fixture usages and dry-run reports for token tests and dev pages.

import type { DryRunReport, VariableId, WriteResult } from "@delight/protocol";
import type { LibraryWriteRequest } from "@/features/library/types";
import type { BindTarget, TokenUsage } from "./types";

export const fixtureUsages: Record<VariableId, TokenUsage[]> = {
  var_actionprimary: [
    {
      artboardId: "ab_settingspage",
      artboardName: "Settings",
      nodeId: "n_savelink0001",
      nodeName: "Save link",
      propKey: "color",
      instance: false,
    },
  ],
  var_buttonprimaryfill: [
    {
      artboardId: "ab_checkoutlight",
      artboardName: "Checkout / Light",
      nodeId: "n_paybutton001",
      nodeName: "Pay button",
      propKey: "fill",
      instance: true,
    },
    {
      artboardId: "ab_checkoutdark",
      artboardName: "Checkout / Dark",
      nodeId: "n_paybutton002",
      nodeName: "Pay button",
      propKey: "fill",
      instance: true,
    },
  ],
};

export async function fixtureFindUsages(
  variableId: VariableId,
): Promise<TokenUsage[]> {
  return fixtureUsages[variableId] ?? [];
}

export const fixtureSelection: BindTarget[] = [
  {
    artboardId: "ab_checkoutlight",
    nodeId: "n_headline0001",
    nodeName: "Headline",
    propKey: "color",
    accepts: ["color"],
  },
  {
    artboardId: "ab_checkoutlight",
    nodeId: "n_headline0001",
    nodeName: "Headline",
    propKey: "fontSize",
    accepts: ["dimension"],
  },
];

/** What the runtime reports for a change to `action.primary`. */
export const actionPrimaryReport: DryRunReport = {
  affectedDefinitions: ["cmp_button0001"],
  affectedVariables: ["var_actionprimary", "var_buttonprimaryfill"],
  affectedArtboards: ["ab_checkoutlight", "ab_checkoutdark", "ab_settingspage"],
  affectedInstances: 14,
  likelyConflicts: [],
};

/** A write result for a request, with the given dry-run report. */
export function fixtureResult(
  request: LibraryWriteRequest,
  report: DryRunReport = actionPrimaryReport,
): WriteResult {
  return {
    projectId: "prj_fixtureproject",
    operationId: "op_fixture01",
    actorId: "act_personkuru01",
    generation: 1,
    documentRevision: 40,
    libraryRevision: request.dryRun ? 12 : 13,
    artboards: {},
    created: [],
    checks: {
      structure: { status: "passed" },
      shadcn: { status: "pending" },
      visual: { status: "pending" },
    },
    replayed: false,
    link: "/p/prj_fixtureproject",
    ...(request.dryRun ? { dryRun: report } : {}),
  };
}
