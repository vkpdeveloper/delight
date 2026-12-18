import { describe, expect, test } from "vitest";
import { amberFalcon, cobaltHeron } from "@/features/presence/fixtures";
import {
  CARD,
  excepted,
  fixtureActor,
  fixtureIssues,
  fixturePlaces,
  offScale,
  rawColor,
  sharedA,
} from "./fixtures";
import {
  agentReference,
  checkLines,
  conditionChips,
  describeOp,
  exceptionOp,
  exceptionReaches,
  filterIssues,
  filterOptions,
  groupIssues,
  locationText,
  safeFix,
  statusCounts,
} from "./model";

describe("filters", () => {
  test("show what still needs work by default, most pressing first", () => {
    const shown = filterIssues(fixtureIssues, {});
    expect(shown.map((issue) => issue.id)).toEqual([
      "iss_shareda00001",
      "iss_sharedb00001",
      "iss_rawcolor0001",
      "iss_offscale0001",
    ]);
  });

  test("filtering by an agent shows only findings on its changes", () => {
    const shown = filterIssues(fixtureIssues, { actorId: amberFalcon.id });
    expect(shown).toEqual([rawColor]);
    const all = filterIssues(fixtureIssues, {
      actorId: amberFalcon.id,
      status: "excepted",
    });
    expect(all).toEqual([excepted]);
  });

  test("each filter narrows by its own field", () => {
    expect(filterIssues(fixtureIssues, { rule: "no-restyle" })).toHaveLength(2);
    expect(
      filterIssues(fixtureIssues, { artboardId: "ab_billingmobile1" }),
    ).toHaveLength(1);
    expect(filterIssues(fixtureIssues, { severity: "suggestion" })).toEqual([
      offScale,
    ]);
    expect(filterIssues(fixtureIssues, { status: "resolved" })).toHaveLength(1);
  });

  test("menus list what is there, with counts and names", () => {
    const menus = filterOptions(
      filterIssues(fixtureIssues, {}),
      fixturePlaces,
      fixtureActor,
    );
    expect(menus.authors.map((option) => option.label)).toEqual([
      "Amber Falcon",
      "Cobalt Heron",
      "Maya Chen",
    ]);
    expect(
      menus.artboards.find((a) => a.label === "Billing / Desktop")?.count,
    ).toBe(3);
    expect(menus.severities.map((option) => option.value)).toEqual([
      "blocking",
      "warning",
      "suggestion",
    ]);
  });

  test("status counts", () => {
    expect(statusCounts(fixtureIssues)).toEqual({
      unresolved: 4,
      open: 4,
      stale: 0,
      excepted: 1,
      resolved: 1,
    });
  });
});

describe("rows", () => {
  test("findings that share a root cause are shown once", () => {
    const groups = groupIssues(filterIssues(fixtureIssues, {}));
    expect(groups).toHaveLength(3);
    expect(groups[0]?.issues.map((issue) => issue.id)).toEqual([
      "iss_shareda00001",
      "iss_sharedb00001",
    ]);
  });

  test("location and the conditions a finding was made under", () => {
    expect(locationText(rawColor, fixturePlaces)).toBe(
      "Settings · Billing / Desktop · Plan card",
    );
    expect(conditionChips(rawColor, fixturePlaces)).toEqual([
      "1280 px wide",
      "Dark",
    ]);
    expect(conditionChips(sharedA, fixturePlaces)).toEqual(["hover"]);
  });

  test("a fix is described in words, and alternatives are not applied in one step", () => {
    const fix = safeFix(rawColor);
    expect(fix?.description).toBe("Bind fill to --primary");
    const op = fix?.ops[0];
    expect(op === undefined ? "" : describeOp(op, fixturePlaces)).toBe(
      "Set fill to --primary on Plan card",
    );
    expect(safeFix(offScale)).toBeUndefined();
  });
});

describe("actions", () => {
  test("an exception records the rule, its reach and the reason", () => {
    expect(exceptionReaches(rawColor)).toEqual(["layer", "artboard"]);
    expect(exceptionOp(rawColor, "layer", "  Partner brand color ")).toEqual({
      op: "recordException",
      rule: "no-raw-colors",
      scope: { artboardId: rawColor.artboardId, nodeId: CARD },
      reason: "Partner brand color",
      issueId: rawColor.id,
    });
    expect(exceptionOp(rawColor, "artboard", "x")?.scope).toEqual({
      artboardId: rawColor.artboardId,
    });
    expect(exceptionOp(rawColor, "layer", "   ")).toBeUndefined();
    expect(exceptionOp(rawColor, "component", "why")).toBeUndefined();
  });

  test("an agent reference names the finding, links it and says how to fetch it", () => {
    const text = agentReference(rawColor, "http://127.0.0.1:7410/");
    expect(text).toContain("iss_rawcolor0001 (no-raw-colors, warning)");
    expect(text).toContain(
      `Open: http://127.0.0.1:7410/p/${rawColor.projectId}?page=${rawColor.pageId}&artboard=${rawColor.artboardId}&node=${CARD}`,
    );
    expect(text).toContain("Suggested fix: Bind fill to --primary");
    expect(text).toContain('action "list"');
  });

  test("checks that are pending, unavailable or superseded are visible", () => {
    const lines = checkLines(
      {
        structure: { status: "passed" },
        shadcn: { status: "unavailable", reason: "lint_runner_missing" },
        visual: { status: "unavailable", reason: "render_unavailable" },
      },
      [{ ...rawColor, status: "stale" }],
    );
    expect(lines.map((line) => line.tone)).toEqual([
      "unavailable",
      "unavailable",
      "pending",
    ]);
    expect(lines[2]?.text).toContain("older revision");
    expect(
      checkLines(
        {
          structure: { status: "passed" },
          shadcn: { status: "pending" },
          visual: { status: "skipped", reason: "dry_run" },
        },
        [],
      ).map((line) => line.text),
    ).toEqual(["shadcn lint is running on this revision"]);
  });

  test("an agent with no findings gets none", () => {
    expect(filterIssues(fixtureIssues, { actorId: cobaltHeron.id })).toEqual([
      offScale,
    ]);
  });
});
