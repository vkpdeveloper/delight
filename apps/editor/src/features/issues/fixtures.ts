// Fixture findings for the issue list tests and the dev preview: a raw
// color on a Codex agent's change with a fix, a finding a Claude Code agent
// caused, two findings that share a root cause, an excepted one and a
// resolved one.

import type { Actor, Issue } from "@delight/protocol";
import {
  amberFalcon,
  cobaltHeron,
  mayaChen,
} from "@/features/presence/fixtures";
import type { IssuePlaces } from "./types";

export const PROJECT = "prj_delightdemo1";
export const PAGE = "pg_settings0001";
export const ARTBOARD = "ab_billing00001";
export const MOBILE = "ab_billingmobile1";
export const CARD = "n_plancard0001";
export const TITLE = "n_title000001";
export const NAV = "n_navbar000001";

const actors = new Map<string, Actor>(
  [amberFalcon, cobaltHeron, mayaChen].map((actor) => [actor.id, actor]),
);

export function fixtureActor(id: string): Actor | undefined {
  return actors.get(id);
}

function issue(fields: Partial<Issue> & Pick<Issue, "id" | "rule">): Issue {
  return {
    projectId: PROJECT,
    source: "delight",
    severity: "warning",
    status: "open",
    message: "A finding.",
    pageId: PAGE,
    artboardId: ARTBOARD,
    revision: 4,
    reportedBy: "act_delightchecks",
    suggestions: [],
    createdAt: "2026-12-18T10:00:00Z",
    ...fields,
  };
}

export const rawColor = issue({
  id: "iss_rawcolor0001",
  rule: "no-raw-colors",
  message: "Plan card uses the raw color #2563eb. Bind it to --primary.",
  nodeId: CARD,
  changeAuthor: amberFalcon.id,
  conditions: { width: 1280, modes: { col_theme0001: "mode_dark0001" } },
  suggestions: [
    {
      description: "Bind fill to --primary",
      ops: [
        {
          op: "patchNode",
          nodeId: CARD,
          set: { fill: { kind: "token", variableId: "var_primary1" } },
          unset: [],
        },
      ],
    },
  ],
});

export const offScale = issue({
  id: "iss_offscale0001",
  rule: "no-arbitrary-values",
  severity: "suggestion",
  message: "Title padding 18px is off the spacing scale.",
  nodeId: TITLE,
  changeAuthor: cobaltHeron.id,
  suggestions: [
    { description: "Alternative: Use 16px", ops: [] },
    { description: "Alternative: Use 20px", ops: [] },
  ],
});

export const sharedA = issue({
  id: "iss_shareda00001",
  rule: "no-restyle",
  severity: "blocking",
  message: "Nav buttons restyle Button with a custom fill.",
  nodeId: NAV,
  rootCause: "restyled-button-fill",
  changeAuthor: mayaChen.id,
  conditions: { modes: {}, state: "hover" },
});

export const sharedB = issue({
  id: "iss_sharedb00001",
  rule: "no-restyle",
  severity: "blocking",
  message: "Nav buttons restyle Button with a custom fill.",
  artboardId: MOBILE,
  nodeId: "n_navbarmobile1",
  rootCause: "restyled-button-fill",
  changeAuthor: mayaChen.id,
});

export const excepted = issue({
  id: "iss_excepted0001",
  rule: "no-raw-colors",
  status: "excepted",
  message: "Partner logo color is raw.",
  nodeId: "n_partnerlogo01",
  changeAuthor: amberFalcon.id,
});

export const resolved = issue({
  id: "iss_resolved0001",
  rule: "no-inline-styles",
  status: "resolved",
  message: "Inline style on footer.",
  nodeId: "n_footer000001",
});

export const fixtureIssues: Issue[] = [
  rawColor,
  offScale,
  sharedA,
  sharedB,
  excepted,
  resolved,
];

const NAMES: Record<string, string> = {
  [PAGE]: "Settings",
  [ARTBOARD]: "Billing / Desktop",
  [MOBILE]: "Billing / Mobile",
  [CARD]: "Plan card",
  [TITLE]: "Title",
  [NAV]: "Nav",
  n_navbarmobile1: "Nav",
  n_partnerlogo01: "Partner logo",
  n_footer000001: "Footer",
  var_primary1: "--primary",
};

export const fixturePlaces: IssuePlaces = {
  pageName: (id) => NAMES[id],
  artboardName: (id) => NAMES[id],
  nodeName: (id) => NAMES[id],
  componentName: () => "Button",
  variableName: (id) => NAMES[id],
  modeName: (_collection, mode) =>
    mode === "mode_dark0001" ? "Dark" : undefined,
};
