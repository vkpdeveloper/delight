import type { ArtboardId, Op } from "@delight/protocol";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { billingLibrary } from "@/features/preview/fixtures";
import {
  LAYERS,
  PAGE,
  SCREENS,
  shopArtboards,
  shopNodes,
  shopPages,
} from "./fixtures";
import { PrototypePanel } from "./prototype-panel";

afterEach(() => cleanup());

function setup(selection: string[]) {
  const onWrite = vi.fn<(ops: Op[], label: string) => void>();
  const onSelect = vi.fn<(id: string) => void>();
  const nodes = shopNodes();
  render(
    <PrototypePanel
      selection={selection}
      pages={shopPages()}
      artboards={shopArtboards()}
      nodesOf={(id: ArtboardId) => nodes[id]}
      library={billingLibrary()}
      currentPageId={PAGE}
      onWrite={onWrite}
      onSelect={onSelect}
    />,
  );
  return { onWrite, onSelect };
}

const PAY_SENTENCE = "Click “Pay now” → go to Receipt (push from the right)";
const PUSH = {
  animation: "push",
  from: "right",
  durationMs: 300,
  easing: "easeOut",
};

describe("PrototypePanel", () => {
  it("says what a layer does in plain words", () => {
    setup([LAYERS.pay]);
    expect(screen.getByRole("button", { name: PAY_SENTENCE })).toBeTruthy();
  });

  it("adds an interaction that goes somewhere new", () => {
    const { onWrite } = setup([LAYERS.pay]);
    fireEvent.click(screen.getByRole("button", { name: "Add interaction" }));
    expect(onWrite).toHaveBeenCalledWith(
      [
        {
          op: "patchNode",
          nodeId: LAYERS.pay,
          set: {},
          unset: [],
          interactions: [
            {
              trigger: { kind: "click" },
              action: {
                kind: "navigate",
                artboardId: SCREENS.receipt,
                transition: PUSH,
              },
            },
            {
              trigger: { kind: "click" },
              action: { kind: "navigate", artboardId: SCREENS.menu },
            },
          ],
        },
      ],
      "Add interaction",
    );
  });

  it("changes what happens and keeps how it moves", () => {
    const { onWrite } = setup([LAYERS.pay]);
    fireEvent.click(screen.getByRole("button", { name: PAY_SENTENCE }));
    fireEvent.change(screen.getByRole("combobox", { name: "Do" }), {
      target: { value: "back" },
    });
    expect(onWrite).toHaveBeenLastCalledWith(
      [
        {
          op: "patchNode",
          nodeId: LAYERS.pay,
          set: {},
          unset: [],
          interactions: [
            {
              trigger: { kind: "click" },
              action: { kind: "back", transition: PUSH },
            },
          ],
        },
      ],
      "Edit interaction",
    );
  });

  it("offers every screen, grouped by page, as a destination", () => {
    setup([LAYERS.pay]);
    fireEvent.click(screen.getByRole("button", { name: PAY_SENTENCE }));
    const picker = screen.getByRole("combobox", { name: "Screen" });
    const groups = [...picker.querySelectorAll("optgroup")].map((group) =>
      group.getAttribute("label"),
    );
    expect(groups).toEqual(["Shop", "Admin"]);
    expect((picker as HTMLSelectElement).value).toBe(SCREENS.receipt);
  });

  it("saves a typed key only once it is a real shortcut", () => {
    const { onWrite } = setup([LAYERS.pay]);
    fireEvent.click(screen.getByRole("button", { name: PAY_SENTENCE }));
    fireEvent.change(screen.getByRole("combobox", { name: "When" }), {
      target: { value: "keyDown" },
    });
    expect(onWrite).toHaveBeenLastCalledWith(
      [
        expect.objectContaining({
          interactions: [
            expect.objectContaining({
              trigger: { kind: "keyDown", shortcut: "Enter" },
            }),
          ],
        }),
      ],
      "Edit interaction",
    );
  });

  it("removes an interaction with an empty list", () => {
    const { onWrite } = setup([LAYERS.pay]);
    fireEvent.click(screen.getByRole("button", { name: "Remove interaction" }));
    expect(onWrite).toHaveBeenCalledWith(
      [
        {
          op: "patchNode",
          nodeId: LAYERS.pay,
          set: {},
          unset: [],
          interactions: [],
        },
      ],
      "Remove interaction",
    );
  });

  it("starts a flow on an artboard and removes one", () => {
    const first = setup([SCREENS.receipt]);
    fireEvent.click(screen.getByRole("button", { name: "Start a flow here" }));
    expect(first.onWrite).toHaveBeenCalledWith(
      [
        {
          op: "updateArtboard",
          artboardId: SCREENS.receipt,
          flow: { name: "Flow", description: "" },
        },
      ],
      "Start flow",
    );
    cleanup();

    const second = setup([SCREENS.home]);
    fireEvent.click(screen.getByRole("button", { name: "Remove flow" }));
    expect(second.onWrite).toHaveBeenCalledWith(
      [{ op: "updateArtboard", artboardId: SCREENS.home, removeFlow: true }],
      "Remove flow",
    );
  });

  it("lists the page's flows when nothing is selected", () => {
    const { onSelect } = setup([]);
    fireEvent.click(screen.getByRole("button", { name: /Checkout/ }));
    expect(onSelect).toHaveBeenCalledWith(SCREENS.home);
  });
});
