import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TailwindSourceLoader } from "@/features/preview/types";
import {
  LAYERS,
  SCREENS,
  shopArtboards,
  shopNodes,
  shopPages,
  shopSource,
} from "../fixtures";
import { PreviewErrorBoundary } from "./preview-error-boundary";
import { PrototypePreview } from "./prototype-preview";
import { DEFAULT_SETTINGS, type PreviewSettings } from "./settings";

const neverLoads: TailwindSourceLoader = () => new Promise(() => {});
const user = userEvent.setup();

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

function setup(settings: Partial<PreviewSettings> = {}) {
  const onClose = vi.fn();
  const result = render(
    <PrototypePreview
      source={shopSource()}
      pages={shopPages()}
      artboards={shopArtboards()}
      start={SCREENS.home}
      loadTailwind={neverLoads}
      onClose={onClose}
      initialSettings={{ ...DEFAULT_SETTINGS, ...settings }}
      reducedMotion
    />,
  );
  const showing = (artboardId: string) =>
    result.container.querySelector(`[data-prototype-screen="${artboardId}"]`);
  const docOf = (artboardId: string) => {
    const frame = result.container.querySelector<HTMLIFrameElement>(
      `[data-prototype-screen="${artboardId}"] iframe`,
    );
    const doc = frame?.contentDocument;
    if (!doc) throw new Error(`${artboardId} is not showing.`);
    return doc;
  };
  const press = (key: string, code: string, init: KeyboardEventInit = {}) =>
    act(() => {
      fireEvent.keyDown(document.body, { key, code, ...init });
    });
  return { ...result, onClose, showing, docOf, press };
}

describe("PrototypePreview", () => {
  it("plays the flow on a device and lists its screens", () => {
    const { container, showing } = setup();
    expect(showing(SCREENS.home)).toBeTruthy();
    expect(container.querySelector('[data-device-frame="phone"]')).toBeTruthy();
    const flows = screen.getByRole("navigation", { name: "Flows" });
    expect(flows.textContent).toContain("Checkout");
    const list = container.querySelector("[data-preview-screens]");
    expect(list?.textContent).toContain("Home");
    expect(list?.textContent).toContain("Receipt");
    // The overlay opens on a screen; it isn't a step of its own.
    expect(list?.textContent).not.toContain("Menu");
    expect(
      container.querySelector("[data-preview-position]")?.textContent,
    ).toContain("1 of 2");
  });

  it("steps to the next screen and back with the arrow keys", async () => {
    const { showing, press } = setup();
    press("ArrowRight", "ArrowRight");
    await waitFor(() => expect(showing(SCREENS.receipt)).toBeTruthy());
    press("ArrowLeft", "ArrowLeft");
    await waitFor(() => expect(showing(SCREENS.home)).toBeTruthy());
  });

  it("restarts at the flow's first screen", async () => {
    const { showing, press } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Next screen" }));
    await waitFor(() => expect(showing(SCREENS.receipt)).toBeTruthy());
    press("r", "KeyR");
    await waitFor(() => expect(showing(SCREENS.home)).toBeTruthy());
  });

  it("jumps to a screen from the sidebar", async () => {
    const { showing } = setup();
    const list = screen.getByRole("navigation", { name: "Flows" });
    const receipt = [...list.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Receipt"),
    );
    if (!receipt) throw new Error("No Receipt row.");
    fireEvent.click(receipt);
    await waitFor(() => expect(showing(SCREENS.receipt)).toBeTruthy());
    expect(receipt.getAttribute("aria-current")).toBe("true");
  });

  it("closes an open overlay with Escape before it closes Preview", async () => {
    const { container, docOf, onClose, press } = setup();
    const menu = docOf(SCREENS.home).querySelector<HTMLElement>(
      `[data-node-id="${LAYERS.menuButton}"]`,
    );
    if (!menu) throw new Error("No menu button.");
    act(() => {
      fireEvent.click(menu);
    });
    await waitFor(() =>
      expect(container.querySelector("[data-prototype-overlay]")).toBeTruthy(),
    );
    press("Escape", "Escape");
    await waitFor(() =>
      expect(container.querySelector("[data-prototype-overlay]")).toBeNull(),
    );
    expect(onClose).not.toHaveBeenCalled();
    press("Escape", "Escape");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("outlines every hotspot when hints are on", async () => {
    const { docOf, press } = setup();
    press("h", "KeyH");
    await waitFor(() =>
      expect(
        docOf(SCREENS.home).documentElement.hasAttribute(
          "data-prototype-hints",
        ),
      ).toBe(true),
    );
    press("h", "KeyH");
    await waitFor(() =>
      expect(
        docOf(SCREENS.home).documentElement.hasAttribute(
          "data-prototype-hints",
        ),
      ).toBe(false),
    );
  });

  it("plays on a chosen device and keeps the choice for next time", async () => {
    const { container } = setup({ device: { kind: "preset", id: "pixel-9" } });
    expect(
      container.querySelector('[data-device-frame="phone-hole"]'),
    ).toBeTruthy();
    expect(container.querySelector("[data-preview-size]")?.textContent).toBe(
      "412 × 915",
    );
    fireEvent.click(screen.getByRole("button", { name: "Turn to landscape" }));
    await waitFor(() =>
      expect(container.querySelector("[data-preview-size]")?.textContent).toBe(
        "915 × 412",
      ),
    );
    const kept = JSON.parse(
      window.localStorage.getItem("delight.preview-settings") ?? "{}",
    );
    expect(kept.landscape).toBe(true);
    expect(kept.device).toEqual({ kind: "preset", id: "pixel-9" });
  });

  it("drops the frame and hides the controls from the keyboard", async () => {
    const { container, press } = setup();
    press("d", "KeyD");
    await waitFor(() =>
      expect(
        container.querySelector('[data-device-frame="none"]'),
      ).toBeTruthy(),
    );
    // Control or Command, whichever the platform uses; the other must be up.
    press("\\", "Backslash", { ctrlKey: true });
    press("\\", "Backslash", { metaKey: true });
    const header = container.querySelector("header");
    expect(header?.hasAttribute("inert")).toBe(true);
  });

  it("leaves keys the prototype uses to the prototype", async () => {
    const nodes = shopNodes();
    nodes[SCREENS.home] = (nodes[SCREENS.home] ?? []).map((node) =>
      node.id === LAYERS.pay
        ? {
            ...node,
            interactions: [
              {
                trigger: { kind: "keyDown", shortcut: "ArrowRight" },
                action: { kind: "openUrl", url: "https://example.com" },
              },
            ],
          }
        : node,
    );
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    const keyed = shopSource(nodes);
    const { container } = render(
      <PrototypePreview
        source={keyed}
        pages={shopPages()}
        artboards={shopArtboards()}
        start={SCREENS.home}
        loadTailwind={neverLoads}
        onClose={() => {}}
        initialSettings={DEFAULT_SETTINGS}
        reducedMotion
      />,
    );
    act(() => {
      fireEvent.keyDown(document.body, {
        key: "ArrowRight",
        code: "ArrowRight",
      });
    });
    expect(open).toHaveBeenCalledTimes(1);
    expect(
      container.querySelector(`[data-prototype-screen="${SCREENS.home}"]`),
    ).toBeTruthy();
    open.mockRestore();
  });

  it("opens every menu in the top bar without breaking", async () => {
    const { container } = setup();
    const OPEN =
      '[role="menu"]:not([data-closed]):not([hidden]),[role="listbox"]:not([data-closed]):not([hidden])';
    const open = async (name: string | RegExp) => {
      const trigger = screen.getByRole(
        name === "Device" ? "combobox" : "button",
        { name },
      );
      await user.click(trigger);
      await waitFor(() => expect(document.querySelector(OPEN)).toBeTruthy());
      const popup = document.querySelector(OPEN);
      const text = popup?.textContent ?? "";
      await user.keyboard("{Escape}");
      await waitFor(() =>
        expect(
          !popup?.isConnected ||
            popup.hasAttribute("data-closed") ||
            popup.closest("[hidden]") !== null,
        ).toBe(true),
      );
      return text;
    };
    // The design's two mode collections share one menu, each a group.
    const modes = await open("Modes");
    expect(modes).toContain("Color");
    expect(modes).toContain("Density");
    expect(await open("Preview options")).toContain("Background");
    expect(await open(/^Size on screen/)).toContain("Fit to screen");
    expect(await open("Device")).toContain("iPhone 16");
    // Still playing: nothing took the window down.
    expect(container.querySelector("[data-prototype-preview]")).toBeTruthy();
  });

  it("lets Escape close a menu that has just opened, not Preview", async () => {
    const { onClose } = setup();
    await user.click(screen.getByRole("button", { name: "Modes" }));
    await screen.findByRole("menu");
    // Straight onto the page, as if the menu hadn't taken focus yet.
    fireEvent.keyDown(document.body, { key: "Escape", code: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
  });

  it("still steps with the arrow keys after a menu has closed", async () => {
    const { showing, press } = setup();
    await user.click(screen.getByRole("combobox", { name: "Device" }));
    await screen.findByRole("listbox");
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(document.querySelector('[role="listbox"][data-open]')).toBeNull(),
    );
    press("ArrowRight", "ArrowRight");
    await waitFor(() => expect(showing(SCREENS.receipt)).toBeTruthy());
  });

  it("keeps focus in Preview when its effects run twice, as in StrictMode", async () => {
    const opener = document.createElement("button");
    document.body.append(opener);
    opener.focus();
    const { container, unmount } = render(
      <StrictMode>
        <PrototypePreview
          source={shopSource()}
          pages={shopPages()}
          artboards={shopArtboards()}
          start={SCREENS.home}
          loadTailwind={neverLoads}
          onClose={() => {}}
          initialSettings={DEFAULT_SETTINGS}
          reducedMotion
        />
      </StrictMode>,
    );
    const viewport = container.querySelector("[data-prototype-viewport]");
    // Past the frame a replayed cleanup would have used.
    await new Promise((done) => window.setTimeout(done, 50));
    expect(document.activeElement).toBe(viewport);
    unmount();
    await waitFor(() => expect(document.activeElement).toBe(opener));
    opener.remove();
  });

  it("gives focus back to where it was when Preview closes", async () => {
    const opener = document.createElement("button");
    opener.textContent = "Preview";
    document.body.append(opener);
    opener.focus();
    const { unmount } = setup();
    expect(document.activeElement).not.toBe(opener);
    unmount();
    await waitFor(() => expect(document.activeElement).toBe(opener));
    opener.remove();
  });

  it("picks a design mode from the menu", async () => {
    setup();
    await user.click(screen.getByRole("button", { name: "Modes" }));
    const dark = await screen.findByRole("menuitemradio", { name: "Dark" });
    await user.click(dark);
    await user.click(screen.getByRole("button", { name: "Modes" }));
    expect(
      (await screen.findByRole("menuitemradio", { name: "Dark" })).getAttribute(
        "aria-checked",
      ),
    ).toBe("true");
  });

  it("scrolls like a phone on a phone and like a browser on a laptop", () => {
    const phone = setup({ device: { kind: "preset", id: "iphone-16" } });
    const scroller = phone.container.querySelector("[data-prototype-scroll]");
    expect(scroller?.getAttribute("data-prototype-scroll")).toBe("touch");
    expect(scroller?.className).toContain("scrollbar-none");
    expect(
      phone.container.querySelector("[data-prototype-safe-area]"),
    ).toBeTruthy();
    cleanup();
    const laptop = setup({ device: { kind: "preset", id: "laptop" } });
    expect(
      laptop.container
        .querySelector("[data-prototype-scroll]")
        ?.getAttribute("data-prototype-scroll"),
    ).toBe("browser");
    expect(
      laptop.container.querySelector("[data-prototype-safe-area]"),
    ).toBeNull();
  });
});

function Broken(): never {
  throw new Error("Something broke");
}

describe("PreviewErrorBoundary", () => {
  it("shows what went wrong and a way back instead of a blank window", () => {
    const onClose = vi.fn();
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    render(
      <PreviewErrorBoundary onClose={onClose}>
        <Broken />
      </PreviewErrorBoundary>,
    );
    expect(screen.getByRole("alert").textContent).toContain("Something broke");
    fireEvent.click(screen.getByRole("button", { name: "Back to editing" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    quiet.mockRestore();
  });
});
