import type { Issue, SuggestedFix } from "@delight/protocol";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { amberFalcon } from "@/features/presence/fixtures";
import { setReducedMotion } from "@/test/media";
import {
  CARD,
  fixtureActor,
  fixtureIssues,
  fixturePlaces,
  rawColor,
} from "./fixtures";
import { IssuesPanel } from "./issues-panel";
import type { IssuesPanelProps, RevealTarget } from "./types";

beforeEach(() => {
  setReducedMotion(true);
});

afterEach(() => {
  cleanup();
});

function setup(overrides: Partial<IssuesPanelProps> = {}) {
  const onReveal = vi.fn<(target: RevealTarget) => void>();
  const onApplyFix = vi.fn<(issue: Issue, fix: SuggestedFix) => void>();
  const onRecordException = vi.fn<IssuesPanelProps["onRecordException"]>();
  const onSendToAgent = vi.fn<(issue: Issue, reference: string) => void>();
  render(
    <IssuesPanel
      issues={fixtureIssues}
      actor={fixtureActor}
      places={fixturePlaces}
      onReveal={onReveal}
      onApplyFix={onApplyFix}
      onRecordException={onRecordException}
      onSendToAgent={onSendToAgent}
      origin="http://127.0.0.1:7410"
      {...overrides}
    />,
  );
  return { onReveal, onApplyFix, onRecordException, onSendToAgent };
}

function rows(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>("[data-issue-id]"));
}

function row(id: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(
    `[data-issue-id="${id}"]`,
  );
  if (element === null) throw new Error(`no row for ${id}`);
  return element;
}

describe("IssuesPanel", () => {
  test("a finding on a Codex agent's change shows that agent and its mark", () => {
    setup();
    const author = row(rawColor.id).querySelector<HTMLElement>(
      `[data-change-author="${amberFalcon.id}"]`,
    );
    expect(author).not.toBeNull();
    expect(author?.textContent).toContain("Amber Falcon");
    expect(
      author?.querySelector(`button[data-actor-id="${amberFalcon.id}"]`),
    ).not.toBeNull();
    expect(author?.querySelector('[data-client-kind="codex"]')).not.toBeNull();
  });

  test("filtering by an agent shows only its findings", async () => {
    setup();
    expect(rows()).toHaveLength(3);
    fireEvent.click(
      screen.getByRole("button", {
        name: "Show findings on Amber Falcon's changes",
      }),
    );
    await waitFor(() =>
      expect(rows().map((element) => element.dataset.issueId)).toEqual([
        rawColor.id,
      ]),
    );
  });

  test("shared root causes show once with the other elements", () => {
    setup();
    const shared = row("iss_shareda00001");
    fireEvent.click(
      within(shared).getByRole("button", {
        name: "Same cause on 1 more element",
      }),
    );
    expect(within(shared).getByText(/Billing \/ Mobile/)).toBeTruthy();
  });

  test("clicking a finding reveals its element under its conditions", () => {
    const { onReveal } = setup();
    const card = row(rawColor.id);
    expect(within(card).getByText("1280 px wide")).toBeTruthy();
    expect(within(card).getByText("Dark")).toBeTruthy();
    fireEvent.click(
      within(card).getByRole("button", {
        name: "Show Settings · Billing / Desktop · Plan card",
      }),
    );
    expect(onReveal).toHaveBeenCalledWith(
      expect.objectContaining({
        nodeId: CARD,
        artboardId: rawColor.artboardId,
        conditions: rawColor.conditions,
      }),
    );
  });

  test("a fix is previewed before it is applied", async () => {
    const { onApplyFix } = setup();
    const card = row(rawColor.id);
    fireEvent.click(within(card).getByRole("button", { name: "Preview fix" }));
    const preview = within(card).getByRole("group", {
      name: "Fix for color not from tokens",
    });
    expect(
      within(preview).getByText("Set fill to --primary on Plan card"),
    ).toBeTruthy();
    expect(onApplyFix).not.toHaveBeenCalled();
    fireEvent.click(within(preview).getByRole("button", { name: "Apply fix" }));
    await waitFor(() =>
      expect(onApplyFix).toHaveBeenCalledWith(
        rawColor,
        rawColor.suggestions[0],
      ),
    );
  });

  test("alternatives are never applied in one step", () => {
    setup();
    const offScale = row("iss_offscale0001");
    expect(
      within(offScale).queryByRole("button", { name: "Preview fix" }),
    ).toBeNull();
  });

  test("an exception needs a reason and records its reach", async () => {
    const { onRecordException } = setup();
    const card = row(rawColor.id);
    fireEvent.click(
      within(card).getByRole("button", { name: "Record exception" }),
    );
    const form = within(card).getByRole("form", {
      name: "Exception for color not from tokens",
    });
    const save = within(form).getByRole("button", { name: "Save exception" });
    expect(save).toBeDisabled();
    fireEvent.change(within(form).getByLabelText("Why this is fine here"), {
      target: { value: "Partner brand color" },
    });
    fireEvent.click(save);
    await waitFor(() =>
      expect(onRecordException).toHaveBeenCalledWith(rawColor, {
        op: "recordException",
        rule: "no-raw-colors",
        scope: { artboardId: rawColor.artboardId, nodeId: CARD },
        reason: "Partner brand color",
        issueId: rawColor.id,
      }),
    );
  });

  test("sending to an agent hands over a reference to the finding", async () => {
    const { onSendToAgent } = setup();
    fireEvent.click(
      within(row(rawColor.id)).getByRole("button", { name: "Send to agent" }),
    );
    await waitFor(() => expect(onSendToAgent).toHaveBeenCalledTimes(1));
    const [, reference] = onSendToAgent.mock.calls[0] ?? [];
    expect(reference).toContain(`node=${CARD}`);
    expect(
      await within(row(rawColor.id)).findByRole("button", {
        name: "Reference copied",
      }),
    ).toBeTruthy();
  });

  test("a failed action says so on its row", async () => {
    setup({
      onApplyFix: () => Promise.reject(new Error("The artboard changed.")),
    });
    const card = row(rawColor.id);
    fireEvent.click(within(card).getByRole("button", { name: "Preview fix" }));
    fireEvent.click(within(card).getByRole("button", { name: "Apply fix" }));
    expect((await within(card).findByRole("alert")).textContent).toBe(
      "The artboard changed.",
    );
  });

  test("excepted and resolved findings are one tap away", async () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: /^Excepted/ }));
    await waitFor(() =>
      expect(rows().map((element) => element.dataset.issueId)).toEqual([
        "iss_excepted0001",
      ]),
    );
    expect(
      within(row("iss_excepted0001")).queryByRole("button", {
        name: "Record exception",
      }),
    ).toBeNull();
  });

  test("viewers see findings without the actions", () => {
    setup({ canEdit: false });
    expect(
      within(row(rawColor.id)).queryByRole("button", { name: "Send to agent" }),
    ).toBeNull();
  });

  test("pending and unavailable checks are visible", () => {
    setup({
      checks: {
        structure: { status: "passed" },
        shadcn: { status: "pending" },
        visual: { status: "unavailable", reason: "render_unavailable" },
      },
    });
    const checks = screen.getByRole("list", { name: "Checks" });
    expect(
      within(checks).getByText("Component checks are running"),
    ).toBeTruthy();
    expect(
      within(checks).getByText("Visual checks can't run right now"),
    ).toBeTruthy();
  });
});
