import type { Interaction } from "@delight/protocol";
import { describe, expect, it } from "vitest";
import { billingLibrary } from "@/features/preview/fixtures";
import {
  LAYERS,
  SCREENS,
  shopArtboards,
  shopNodes,
  shopPages,
} from "./fixtures";
import {
  choreography,
  describeInteraction,
  flowsOf,
  hotspotIds,
  matchesShortcut,
  type PrototypeNames,
  patchNodes,
  toggledValue,
} from "./model";

const names: PrototypeNames = {
  screen: (id) =>
    ({ [SCREENS.receipt]: "Receipt", [SCREENS.menu]: "Menu" })[id],
  layer: (id) => ({ [LAYERS.tip]: "Tip" })[id],
};

function sentence(interaction: Interaction, on = "Pay now"): string {
  return describeInteraction(interaction, on, names);
}

const press = (key: string, mods: Partial<Record<string, boolean>> = {}) => ({
  key,
  metaKey: mods.meta ?? false,
  ctrlKey: mods.ctrl ?? false,
  altKey: mods.alt ?? false,
  shiftKey: mods.shift ?? false,
});

describe("describe", () => {
  it("says a click and where it goes, with how it moves", () => {
    expect(
      sentence({
        trigger: { kind: "click" },
        action: {
          kind: "navigate",
          artboardId: SCREENS.receipt,
          transition: { animation: "push", durationMs: 300, easing: "easeOut" },
        },
      }),
    ).toBe("Click “Pay now” → go to Receipt (push from the right)");
  });

  it("says when a while trigger is undone, and what it means", () => {
    expect(
      sentence(
        {
          trigger: { kind: "whileHovering" },
          action: { kind: "show", nodeId: LAYERS.tip },
          intent: "explains returns",
        },
        "Card",
      ),
    ).toBe(
      "While hovering “Card” → show “Tip”, undone after. Means: explains returns",
    );
  });

  it("names missing screens and layers plainly", () => {
    expect(
      sentence({
        trigger: { kind: "afterDelay", delayMs: 2000 },
        action: { kind: "navigate", artboardId: "ab_gone00001" },
      }),
    ).toBe("After 2 seconds → go to a missing screen");
    expect(
      sentence({
        trigger: { kind: "click" },
        action: { kind: "hide", nodeId: "n_gone00001" },
      }),
    ).toBe("Click “Pay now” → hide a missing layer");
  });

  it("says where an overlay opens and quotes set values", () => {
    expect(
      sentence(
        {
          trigger: { kind: "click" },
          action: {
            kind: "openOverlay",
            artboardId: SCREENS.menu,
            position: "bottom",
          },
        },
        "Open menu",
      ),
    ).toBe("Click “Open menu” → open Menu as a sheet along the bottom");
    expect(
      sentence(
        {
          trigger: { kind: "keyDown", shortcut: "Mod+K" },
          action: { kind: "set", name: "variant", value: "outline" },
        },
        "Save",
      ),
    ).toBe("Press Mod+K → set variant of “Save” to “outline”");
  });
});

describe("matchesShortcut", () => {
  it("matches keys, aliases and Mod by platform", () => {
    expect(matchesShortcut("Escape", press("Escape"))).toBe(true);
    expect(matchesShortcut("Esc", press("Escape"))).toBe(true);
    expect(matchesShortcut("k", press("K", { shift: true }))).toBe(false);
    expect(matchesShortcut("Mod+K", press("k", { meta: true }), true)).toBe(
      true,
    );
    expect(matchesShortcut("Mod+K", press("k", { ctrl: true }), false)).toBe(
      true,
    );
    expect(matchesShortcut("Mod+K", press("k", { ctrl: true }), true)).toBe(
      false,
    );
    expect(matchesShortcut("?", press("?", { shift: true }))).toBe(true);
  });
});

describe("what a screen shows", () => {
  it("marks layers people can point at", () => {
    const nodes = shopNodes()[SCREENS.home] ?? [];
    expect([...hotspotIds(nodes)].sort()).toEqual(
      [LAYERS.card, LAYERS.menuButton, LAYERS.pay].sort(),
    );
  });

  it("applies a visit's shown layers and set values", () => {
    const library = billingLibrary();
    const nodes = shopNodes()[SCREENS.home] ?? [];
    const patched = patchNodes(
      nodes,
      {
        visible: { [LAYERS.tip]: true },
        values: { [LAYERS.save]: { variant: "outline", label: "Saved" } },
      },
      library,
    );
    const tip = patched.find((node) => node.id === LAYERS.tip);
    const save = patched.find((node) => node.id === LAYERS.save);
    expect(tip?.visible).toBe(true);
    expect(save?.instance?.variants.variant).toBe("outline");
    expect(save?.instance?.props.label).toBe("Saved");
    // The saved layers are untouched.
    expect(nodes.find((node) => node.id === LAYERS.tip)?.visible).toBe(false);
  });

  it("toggles two-option variants and booleans", () => {
    const library = billingLibrary();
    const save = (shopNodes()[SCREENS.home] ?? []).find(
      (node) => node.id === LAYERS.save,
    );
    if (!save) throw new Error("Save is missing");
    expect(toggledValue(library, save, "variant", "primary")).toBe("outline");
    expect(toggledValue(library, save, "disabled", false)).toBe(true);
    expect(toggledValue(library, save, "label", "Save")).toBeUndefined();
  });
});

describe("flows and motion", () => {
  it("lists flows in page order", () => {
    const flows = flowsOf(shopPages(), shopArtboards());
    expect(flows).toEqual([
      {
        artboardId: SCREENS.home,
        pageId: "pg_shop00001",
        name: "Checkout",
        description: "Paying for an order",
        screenName: "Home",
      },
    ]);
  });

  it("pushes the old screen out the other way", () => {
    const steps = choreography({
      animation: "push",
      from: "right",
      durationMs: 300,
      easing: "easeOut",
    });
    expect(steps.enterFrom.x).toBe(1);
    expect(steps.exitTo.x).toBe(-1);
    expect(steps.enterOnTop).toBe(true);
  });
});
