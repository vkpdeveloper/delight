import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { standInData } from "@/data/stand-in";
import type { CanvasSlotProps } from "@/shell/canvas-contract";
import { EditorProvider } from "@/shell/context";
import { EditorShell } from "@/shell/editor-shell";
import type {
  HistorySlotProps,
  PanelSlotProps,
  ShellSlots,
} from "@/shell/slots";
import { setReducedMotion, setViewport } from "@/test/media";

function renderShell(slots?: ShellSlots) {
  return render(
    <EditorProvider data={standInData}>
      <EditorShell slots={slots} />
    </EditorProvider>,
  );
}

/** Presses a key the way a person would, on whatever has focus. */
function press(code: string, modifiers: Partial<KeyboardEventInit> = {}) {
  const target = document.activeElement ?? document.body;
  fireEvent.keyDown(target, { code, key: code, ...modifiers });
}

const panel = (name: string) =>
  screen.getByRole("complementary", { name, hidden: true });

describe("EditorShell", () => {
  beforeEach(() => {
    // Keeps the stand-in agent from writing rows on a timer during tests.
    setReducedMotion(true);
  });

  it("renders the landmarks and names the project", () => {
    renderShell();
    expect(screen.getByRole("main", { name: "Canvas" })).toBeInTheDocument();
    expect(panel("Layers")).not.toHaveAttribute("inert");
    expect(panel("Inspector")).not.toHaveAttribute("inert");
    expect(
      screen.getByRole("heading", { level: 1, name: "Atom" }),
    ).toBeVisible();
    expect(
      screen.getByRole("application", { name: "Canvas, Settings" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Skip to canvas" }),
    ).toHaveAttribute("href", "#canvas");
  });

  it("switches tools from the keyboard", () => {
    renderShell();
    press("KeyH");
    expect(screen.getByRole("button", { name: "Pan" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    press("Escape");
    expect(screen.getByRole("button", { name: "Select" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("puts one active disc under the current tool", () => {
    renderShell();
    const discs = () =>
      screen
        .getByRole("group", { name: "Tools" })
        .querySelectorAll("[data-pressed] > span[aria-hidden]");
    expect(discs()).toHaveLength(1);
    expect(
      screen.getByRole("button", { name: "Select" }).querySelector("span"),
    ).not.toBeNull();
    press("KeyT");
    expect(discs()).toHaveLength(1);
    expect(
      screen.getByRole("button", { name: "Text" }).querySelector("span"),
    ).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Select" }).querySelector("span"),
    ).toBeNull();
  });

  it("ignores single-key shortcuts while typing", async () => {
    const user = userEvent.setup();
    renderShell();
    await user.click(screen.getByRole("button", { name: /^Find layers/ }));
    await user.click(screen.getByRole("searchbox", { name: "Find layers" }));
    await user.keyboard("h");
    expect(screen.getByRole("button", { name: "Select" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("opens and focuses the folded layer search with Mod+F", async () => {
    renderShell();
    expect(
      screen.queryByRole("searchbox", { name: "Find layers" }),
    ).not.toBeInTheDocument();
    press("KeyF", { ctrlKey: true });
    const search = await screen.findByRole("searchbox", {
      name: "Find layers",
    });
    await waitFor(() => expect(search).toHaveFocus());
  });

  it("opens the command menu with the keyboard", async () => {
    renderShell();
    press("KeyK", { ctrlKey: true });
    expect(
      await screen.findByLabelText("Search commands and layers"),
    ).toBeInTheDocument();
  });

  it("links back to all projects from the Delight menu", async () => {
    const user = userEvent.setup();
    renderShell();
    await user.click(
      screen.getAllByRole("button", { name: "Delight menu" })[0] as HTMLElement,
    );
    const home = await screen.findByRole("menuitem", { name: "All projects" });
    expect(home).toHaveAttribute("href", "/");
  });

  it("hides both panels in focus mode and keeps the dock", () => {
    renderShell();
    press("Backslash", { ctrlKey: true });
    expect(panel("Layers")).toHaveAttribute("inert");
    expect(panel("Inspector")).toHaveAttribute("inert");
    expect(screen.getByRole("group", { name: "Tools" })).toBeInTheDocument();
    press("Backslash", { ctrlKey: true });
    expect(panel("Layers")).not.toHaveAttribute("inert");
  });

  it("changes only the editor theme, never the artboards", () => {
    const { container } = renderShell();
    const artboards = Array.from(
      container.querySelectorAll<HTMLElement>(".delight-artboard"),
    );
    expect(artboards.length).toBeGreaterThan(0);
    const before = artboards.map((artboard) => artboard.outerHTML);

    press("KeyT", { ctrlKey: true, altKey: true });
    expect(document.documentElement).toHaveClass("dark");
    expect(window.localStorage.getItem("delight.editor-theme")).toBe("dark");
    expect(artboards.map((artboard) => artboard.outerHTML)).toEqual(before);

    press("KeyT", { ctrlKey: true, altKey: true });
    expect(document.documentElement).not.toHaveClass("dark");
  });

  it("follows an agent from the command menu and stops with Esc", async () => {
    const user = userEvent.setup();
    renderShell();
    press("KeyK", { ctrlKey: true });
    const input = await screen.findByLabelText("Search commands and layers");
    await user.type(input, "Follow Codex");
    await user.click(
      await screen.findByRole("option", { name: /Follow Codex/ }),
    );
    expect(await screen.findByText("Following Codex")).toBeInTheDocument();

    await waitFor(() =>
      expect(
        screen.queryByLabelText("Search commands and layers"),
      ).not.toBeInTheDocument(),
    );
    act(() => {
      document.body.focus();
    });
    fireEvent.keyDown(document.body, { code: "Escape", key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByText("Following Codex")).not.toBeInTheDocument(),
    );
  });

  it("keeps the canvas mounted when the window changes size", () => {
    const { container } = renderShell();
    const world = container.querySelector("[data-world]");
    expect(world).not.toBeNull();
    act(() => setViewport(800));
    expect(container.querySelector("[data-world]")).toBe(world);
    act(() => setViewport(390));
    expect(container.querySelector("[data-world]")).toBe(world);
    act(() => setViewport(1280));
    expect(container.querySelector("[data-world]")).toBe(world);
    expect(world?.isConnected).toBe(true);
  });
});

describe("EditorShell in an agent browser pane", () => {
  beforeEach(() => {
    setReducedMotion(true);
    setViewport(800);
  });

  it("starts with both drawers closed and opens one at a time", async () => {
    const user = userEvent.setup();
    renderShell();
    expect(panel("Layers")).toHaveAttribute("inert");
    expect(panel("Inspector")).toHaveAttribute("inert");
    expect(
      screen.getByRole("heading", { level: 1, name: "Atom" }),
    ).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Layers" }));
    expect(panel("Layers")).not.toHaveAttribute("inert");
    expect(panel("Inspector")).toHaveAttribute("inert");

    await user.click(screen.getByRole("button", { name: "Inspector" }));
    expect(panel("Inspector")).not.toHaveAttribute("inert");
    expect(panel("Layers")).toHaveAttribute("inert");

    press("Escape");
    expect(panel("Inspector")).toHaveAttribute("inert");
  });

  it("opens the Issues panel without a second window", async () => {
    const user = userEvent.setup();
    renderShell();
    await user.click(screen.getByRole("button", { name: /^Issues/ }));
    expect(panel("Inspector")).not.toHaveAttribute("inert");
    expect(
      screen.getByRole("tab", { name: /Issues/, selected: true }),
    ).toBeInTheDocument();
  });
});

describe("EditorShell on a phone", () => {
  beforeEach(() => {
    setReducedMotion(true);
    setViewport(390);
  });

  it("uses a bottom sheet instead of side panels", () => {
    renderShell();
    expect(screen.getByRole("region", { name: "Panels" })).toBeInTheDocument();
    expect(
      screen.queryByRole("complementary", { name: "Layers", hidden: true }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Pan" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Preview" })).toBeInTheDocument();
  });

  it("opens the sheet from its handle", async () => {
    const user = userEvent.setup();
    renderShell();
    await user.click(screen.getByRole("button", { name: "Show panel" }));
    expect(
      screen.getByRole("button", { name: "Expand panel", expanded: true }),
    ).toBeInTheDocument();
  });
});

describe("EditorShell with agent motion", () => {
  it("shows which agent is at work", () => {
    renderShell();
    expect(
      screen.getAllByRole("button", { name: /^Codex, / }).length,
    ).toBeGreaterThan(0);
  });
});

function FixtureCanvas({ pageId, tool }: CanvasSlotProps) {
  return (
    <p>
      Fixture canvas for {pageId} with {tool}
    </p>
  );
}

function FixtureLayers({ place }: PanelSlotProps) {
  return <p>Fixture layers in {place}</p>;
}

function FixturePresence() {
  return <p>Fixture presence</p>;
}

const FIXTURE_SLOTS: ShellSlots = {
  canvas: FixtureCanvas,
  layers: FixtureLayers,
  presence: FixturePresence,
};

describe("EditorShell slots", () => {
  beforeEach(() => {
    setReducedMotion(true);
  });

  it("mounts features in their slots and keeps stand-ins in the rest", () => {
    renderShell(FIXTURE_SLOTS);
    const pageId = standInData.pages[0]?.id ?? "";

    expect(
      screen.getByText(`Fixture canvas for ${pageId} with select`),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("application", { name: "Canvas, Settings" }),
    ).not.toBeInTheDocument();

    expect(screen.getByText("Fixture layers in island")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Find layers/ })).toBeNull();

    expect(screen.getByText("Fixture presence")).toBeInTheDocument();
    expect(
      screen.queryByRole("list", { name: "Who is here" }),
    ).not.toBeInTheDocument();

    // The inspector slot is empty, so its stand-in still shows.
    expect(
      screen.getByRole("tab", { name: "Design", selected: true }),
    ).toBeInTheDocument();
  });

  it("passes the shell's state into the canvas slot", () => {
    renderShell(FIXTURE_SLOTS);
    press("KeyH");
    expect(
      screen.getByText(/^Fixture canvas for .* with pan$/),
    ).toBeInTheDocument();
  });

  it("renders a panel slot in the phone's bottom sheet", () => {
    setViewport(390);
    renderShell(FIXTURE_SLOTS);
    expect(screen.getByText("Fixture layers in sheet")).toBeInTheDocument();
  });
});

describe("EditorShell in a 480px agent pane", () => {
  beforeEach(() => {
    setReducedMotion(true);
    setViewport(480);
  });

  it("uses drawers, not the phone sheet", () => {
    const { container } = renderShell();
    expect(container.querySelector("[data-layout]")).toHaveAttribute(
      "data-layout",
      "pane",
    );
    expect(
      screen.queryByRole("region", { name: "Panels" }),
    ).not.toBeInTheDocument();
  });

  it("copies a reference to the selection from the keyboard", async () => {
    const user = userEvent.setup();
    render(
      <EditorProvider
        data={standInData}
        initialState={{ selection: ["profile-save"] }}
      >
        <EditorShell />
      </EditorProvider>,
    );
    press("KeyC", { altKey: true, shiftKey: true });
    expect(
      await screen.findByText("Copied a reference to Save in Profile"),
    ).toBeInTheDocument();
    const copied = await navigator.clipboard.readText();
    expect(copied).toContain("/p/prj-atom?");
    expect(copied).toContain("artboard=ab-profile");
    expect(copied).toContain("node=profile-save");
    await user.keyboard("{Escape}");
  });

  it("disables copying a reference with nothing selected", () => {
    renderShell();
    const buttons = screen.getAllByRole("button", {
      name: "Copy selection reference",
    });
    expect(buttons.length).toBeGreaterThan(0);
    for (const button of buttons) expect(button).toBeDisabled();
  });
});

function FixtureHistory({ open, onOpenChange, layout }: HistorySlotProps) {
  return open ? (
    <div>
      <p>Fixture history in {layout}</p>
      <button type="button" onClick={() => onOpenChange(false)}>
        Close fixture history
      </button>
    </div>
  ) : null;
}

describe("EditorShell history slot", () => {
  beforeEach(() => {
    setReducedMotion(true);
  });

  it("opens the feature in the history slot instead of the stand-in", async () => {
    const user = userEvent.setup();
    renderShell({ history: FixtureHistory });
    expect(screen.queryByText(/^Fixture history/)).not.toBeInTheDocument();
    await user.click(
      screen.getAllByRole("button", {
        name: "Version history",
      })[0] as HTMLElement,
    );
    expect(screen.getByText("Fixture history in full")).toBeInTheDocument();
    expect(
      screen.queryByRole("dialog", { name: "Version history" }),
    ).not.toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Close fixture history" }),
    );
    expect(screen.queryByText(/^Fixture history/)).not.toBeInTheDocument();
  });
});
