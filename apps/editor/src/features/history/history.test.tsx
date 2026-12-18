import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it } from "vitest";
import { setReducedMotion } from "@/test/media";
import { type DrawArtboard, DrawArtboardContext } from "./artboard-view";
import { BILLING_APPROVED, fakeHost } from "./fixtures";
import { HistoryFeature } from "./history-feature";
import type { HistoryHost } from "./types";

/** Draws an artboard as a labelled box, so tests need no frame. */
const drawStandIn: DrawArtboard = ({ artboard, width, nodes }) => (
  <div data-testid="drawn" data-width={width} data-nodes={nodes.length}>
    {artboard.name}
  </div>
);

function Harness({
  host,
  startOpen = true,
}: {
  host: HistoryHost;
  startOpen?: boolean;
}) {
  const [open, setOpen] = useState(startOpen);
  return (
    <DrawArtboardContext.Provider value={drawStandIn}>
      <HistoryFeature host={host} open={open} onOpenChange={setOpen} />
    </DrawArtboardContext.Provider>
  );
}

const versions = () => screen.findByRole("list", { name: "Versions" });

describe("version history", () => {
  beforeEach(() => setReducedMotion(true));

  it("lists versions with who made them, including an agent's client mark", async () => {
    const { host } = fakeHost();
    render(<Harness host={host} />);
    const list = await versions();
    const approved = await within(list).findByRole("listitem", {
      name: "Billing approved",
    });
    expect(
      within(approved).getByText("Signed off by finance"),
    ).toBeInTheDocument();
    const badge = approved.querySelector("[data-actor-id]");
    expect(badge).toHaveAttribute("data-actor-kind", "agent");
    expect(badge?.textContent).toContain("Amber Falcon");
    expect(approved.querySelector('[data-client-kind="codex"]')).not.toBeNull();
    const draft = within(list).getByRole("listitem", { name: "First draft" });
    expect(draft.querySelector("[data-actor-kind]")).toHaveAttribute(
      "data-actor-kind",
      "person",
    );
  });

  it("saves a named version from the sheet", async () => {
    const user = userEvent.setup();
    const { host } = fakeHost();
    render(<Harness host={host} />);
    await versions();
    await user.type(
      screen.getByRole("textbox", { name: "Version name" }),
      "Compact layout",
    );
    await user.click(screen.getByRole("button", { name: "Save version" }));
    expect(host.api.save).toHaveBeenCalledWith(host.projectId, {
      name: "Compact layout",
      note: "",
    });
    expect(
      await within(await versions()).findByRole("listitem", {
        name: "Compact layout",
      }),
    ).toBeInTheDocument();
  });

  it("shows a version read-only, side by side with current, and goes back", async () => {
    const user = userEvent.setup();
    const { host } = fakeHost();
    render(<Harness host={host} />);
    const row = await within(await versions()).findByRole("listitem", {
      name: "Billing approved",
    });
    await user.click(within(row).getByRole("button", { name: "View" }));
    const view = await screen.findByRole("region", {
      name: "Billing approved, read-only",
    });
    expect(await within(view).findByTestId("drawn")).toHaveTextContent(
      "Billing",
    );
    await user.click(
      within(view).getByRole("button", { name: "Compare with current" }),
    );
    const compare = await screen.findByRole("region", {
      name: "Comparing Billing approved with Current",
    });
    await waitFor(() =>
      expect(within(compare).getAllByTestId("drawn")).toHaveLength(2),
    );
    const widths = within(compare)
      .getAllByTestId("drawn")
      .map((element) => element.getAttribute("data-width"));
    expect(new Set(widths).size).toBe(1);
    expect(within(compare).getByLabelText("What changed")).toHaveTextContent(
      "Button",
    );
    await user.click(
      within(compare).getByRole("button", { name: "Back to current" }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("region", { name: /Comparing/ }),
      ).not.toBeInTheDocument(),
    );
  });

  it("confirms a restore listing the agents at work, by name and client", async () => {
    const user = userEvent.setup();
    const { host } = fakeHost();
    render(<Harness host={host} />);
    const row = await within(await versions()).findByRole("listitem", {
      name: "Billing approved",
    });
    await user.click(within(row).getByRole("button", { name: "Restore…" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Restore Billing approved?",
    });
    const working = await within(dialog).findByRole("list", {
      name: "Working now",
    });
    const badges = [...working.querySelectorAll("[data-actor-id]")];
    expect(badges.map((b) => b.textContent)).toEqual([
      expect.stringContaining("Amber Falcon"),
      expect.stringContaining("Cobalt Heron"),
    ]);
    expect(working.querySelector('[data-client-kind="codex"]')).not.toBeNull();
    expect(
      working.querySelector('[data-client-kind="claudeCode"]'),
    ).not.toBeNull();
    await user.click(
      within(dialog).getByRole("button", { name: "Restore Billing approved" }),
    );
    expect(host.api.restore).toHaveBeenCalledWith(
      host.projectId,
      BILLING_APPROVED,
      1,
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: /Restore/ }),
      ).not.toBeInTheDocument(),
    );
  });

  it("says when someone else restored while looking back", async () => {
    const user = userEvent.setup();
    const { host, restoreElsewhere } = fakeHost();
    render(<Harness host={host} />);
    const row = await within(await versions()).findByRole("listitem", {
      name: "Billing approved",
    });
    await user.click(within(row).getByRole("button", { name: "View" }));
    await screen.findByRole("region", { name: "Billing approved, read-only" });
    act(() => restoreElsewhere());
    expect(
      await screen.findByText(/Someone restored a version/),
    ).toBeInTheDocument();
  });
});
