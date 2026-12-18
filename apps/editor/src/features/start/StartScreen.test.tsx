import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { setReducedMotion } from "@/test/media";
import { coverFixture } from "./cover-fixtures";
import { fakeApi, overviewFixture } from "./fixtures";
import { StartScreen } from "./StartScreen";
import { StartError } from "./types";

const FOLDER = "/home/kuru/Delight";

function card(fileName: string, list = "Recent projects") {
  const items = within(screen.getByRole("list", { name: list }))
    .getAllByRole("listitem")
    .find((li) => li.getAttribute("data-file") === fileName);
  if (!items) throw new Error(`no card for ${fileName} in ${list}`);
  return items;
}

function cards(list: string) {
  return within(screen.getByRole("list", { name: list }))
    .getAllByRole("listitem")
    .map((li) => li.getAttribute("data-file"));
}

async function choose(item: HTMLElement, name: string) {
  await userEvent.click(
    within(item).getByRole("button", { name: /^More actions for / }),
  );
  await userEvent.click(await screen.findByRole("menuitem", { name }));
}

/** A clipboard that records what is written to it. */
function mockClipboard() {
  const writeText = vi.fn(async (_text: string) => {});
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  return writeText;
}

async function ready() {
  // The sidebar's footer appears once the list has loaded.
  await screen.findByRole("button", { name: "Connect an agent" });
}

describe("projects home", () => {
  it("shows recent projects as cards with who edited them last", async () => {
    const { api } = fakeApi();
    render(<StartScreen api={api} onOpenProject={() => {}} />);
    await ready();
    expect(
      screen.getByRole("heading", { level: 1, name: "Recent" }),
    ).toBeInTheDocument();
    expect(cards("Recent projects")).toEqual(["atom.delight", "moved.delight"]);
    const atom = card("atom.delight");
    expect(
      within(atom).getByRole("button", { name: "Atom" }),
    ).toHaveAccessibleDescription(/Amber Falcon.*edited/);
    expect(
      screen.getByRole("button", { name: /Recent/, current: "page" }),
    ).toBeInTheDocument();
  });

  it("lists every project in the folder under All projects", async () => {
    const { api } = fakeApi();
    render(<StartScreen api={api} onOpenProject={() => {}} />);
    await ready();
    await userEvent.click(screen.getByRole("button", { name: /All projects/ }));
    expect(
      screen.getByRole("heading", { level: 1, name: "All projects" }),
    ).toBeInTheDocument();
    expect(cards("All projects")).toHaveLength(3);
    expect(card("moved-here.delight", "All projects")).toHaveTextContent(
      "No artboards yet",
    );
  });

  it("starts in All projects when nothing was opened yet", async () => {
    const overview = overviewFixture();
    overview.recents = [];
    const { api } = fakeApi(overview);
    render(<StartScreen api={api} onOpenProject={() => {}} />);
    await ready();
    expect(
      screen.getByRole("heading", { level: 1, name: "All projects" }),
    ).toBeInTheDocument();
  });

  it("invites a first project when the folder is empty", async () => {
    const overview = overviewFixture();
    overview.recents = [];
    overview.files = [];
    const { api } = fakeApi(overview);
    render(<StartScreen api={api} onOpenProject={() => {}} />);
    await ready();
    expect(
      screen.getByRole("heading", { name: "Make your first project" }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "New project" })).toHaveLength(
      2,
    );
  });

  it("opens a project from its card", async () => {
    const { api, calls } = fakeApi();
    const opened = vi.fn();
    render(<StartScreen api={api} onOpenProject={opened} />);
    await ready();
    await userEvent.click(
      within(card("atom.delight")).getByRole("button", { name: "Atom" }),
    );
    await waitFor(() => expect(opened).toHaveBeenCalledTimes(1));
    expect(calls.find((c) => c.method === "open")?.args).toEqual([
      "atom.delight",
    ]);
  });

  it("explains a newer file and never asks the server to open it", async () => {
    const { api, calls } = fakeApi();
    render(<StartScreen api={api} onOpenProject={() => {}} />);
    await ready();
    await userEvent.click(screen.getByRole("button", { name: /All projects/ }));
    const future = card("future.delight", "All projects");
    expect(future).toHaveTextContent(/newer version of Delight/);
    expect(future).toHaveTextContent("Newer version");
    await userEvent.click(
      within(future).getByRole("button", { name: /^More actions for / }),
    );
    expect(screen.queryByRole("menuitem", { name: "Rename…" })).toBeNull();
    await userEvent.keyboard("{Escape}");
    await userEvent.click(
      within(future).getByRole("button", { name: "future" }),
    );
    await waitFor(() =>
      expect(
        screen
          .getAllByRole("status")
          .some((status) => /newer version/.test(status.textContent ?? "")),
      ).toBe(true),
    );
    expect(calls.some((c) => c.method === "open")).toBe(false);
  });

  it("locates a missing recent in the folder", async () => {
    const { api, calls } = fakeApi();
    render(<StartScreen api={api} onOpenProject={() => {}} />);
    await ready();
    const moved = card("moved.delight");
    expect(moved).toHaveTextContent("File missing");
    const loads = calls.filter((c) => c.method === "overview").length;
    await choose(moved, "Locate…");
    // Opening Locate scans the folder again for a file moved back in.
    await waitFor(() =>
      expect(
        calls.filter((c) => c.method === "overview").length,
      ).toBeGreaterThan(loads),
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "moved-here.delight" }),
    );
    await waitFor(() =>
      expect(calls.find((c) => c.method === "locate")?.args).toEqual([
        "moved.delight",
        "moved-here.delight",
      ]),
    );
  });

  it("creates a project with a free name", async () => {
    const { api, calls } = fakeApi();
    const opened = vi.fn();
    render(<StartScreen api={api} onOpenProject={opened} />);
    await ready();
    await userEvent.click(screen.getByRole("button", { name: "New project" }));
    const name = await screen.findByLabelText("Project name");
    expect(name).toHaveValue("Untitled");
    await userEvent.clear(name);
    await userEvent.type(name, "Billing");
    await userEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(opened).toHaveBeenCalledTimes(1));
    expect(calls.find((c) => c.method === "create")?.args).toEqual([
      "Billing",
      true,
    ]);
  });

  it("renames, duplicates, exports, closes and forgets from the card menu", async () => {
    const { api, calls } = fakeApi();
    const download = vi.fn();
    render(
      <StartScreen api={api} onOpenProject={() => {}} onDownload={download} />,
    );
    await ready();
    const atom = () => card("atom.delight");

    await choose(atom(), "Rename…");
    const name = await screen.findByLabelText("Project name");
    await userEvent.clear(name);
    await userEvent.type(name, "Atom 2{Enter}");
    await waitFor(() =>
      expect(calls.find((c) => c.method === "rename")?.args).toEqual([
        { projectId: "prj_atom0000001", fileName: "atom.delight" },
        "Atom 2",
      ]),
    );

    await choose(atom(), "Duplicate");
    await waitFor(() =>
      expect(calls.some((c) => c.method === "duplicate")).toBe(true),
    );

    await choose(atom(), "Export copy");
    await waitFor(() =>
      expect(download).toHaveBeenCalledWith("/api/start/exports/atom.delight"),
    );

    await choose(atom(), "Close");
    await waitFor(() =>
      expect(calls.find((c) => c.method === "close")?.args).toEqual([
        "prj_atom0000001",
      ]),
    );

    await choose(atom(), "Remove from recent");
    await waitFor(() =>
      expect(calls.find((c) => c.method === "forget")?.args).toEqual([
        "atom.delight",
      ]),
    );
  });

  it("copies a project's file path", async () => {
    const { api } = fakeApi();
    render(<StartScreen api={api} onOpenProject={() => {}} />);
    await ready();
    await userEvent.click(
      within(card("atom.delight")).getByRole("button", {
        name: /^More actions for /,
      }),
    );
    const item = await screen.findByRole("menuitem", {
      name: "Copy file path",
    });
    const writeText = mockClipboard();
    fireEvent.click(item);
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(`${FOLDER}/atom.delight`),
    );
    // The path goes to the clipboard; the page only says it was copied.
    expect(
      await screen.findByText("Copied the file path for “Atom”."),
    ).toBeInTheDocument();
    expect(screen.queryByText(new RegExp(FOLDER))).toBeNull();
  });

  it("searches every project by name or by who edited it", async () => {
    const { api } = fakeApi();
    render(<StartScreen api={api} onOpenProject={() => {}} />);
    await ready();
    const search = screen.getByRole("searchbox", { name: "Search projects" });
    await userEvent.type(search, "maya");
    expect(
      screen.getByRole("heading", { level: 1, name: "Search" }),
    ).toBeInTheDocument();
    expect(cards("Search results")).toEqual(["moved-here.delight"]);

    await userEvent.clear(search);
    await userEvent.type(search, "no such thing");
    expect(
      screen.getByRole("heading", { name: /No projects match/ }),
    ).toBeInTheDocument();

    await userEvent.keyboard("{Escape}");
    expect(search).toHaveValue("");
    expect(cards("Recent projects")).toHaveLength(2);
  });

  it("goes to search with Ctrl+K or /", async () => {
    const { api } = fakeApi();
    render(<StartScreen api={api} onOpenProject={() => {}} />);
    await ready();
    const search = screen.getByRole("searchbox", { name: "Search projects" });
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    expect(search).toHaveFocus();
    search.blur();
    fireEvent.keyDown(document.body, { key: "/" });
    expect(search).toHaveFocus();
  });

  it("sorts by name and switches to a list, and remembers both", async () => {
    const { api } = fakeApi();
    render(<StartScreen api={api} onOpenProject={() => {}} />);
    await ready();
    await userEvent.click(screen.getByRole("button", { name: /All projects/ }));
    await userEvent.click(screen.getByRole("button", { name: /^Sort by/ }));
    await userEvent.click(
      await screen.findByRole("menuitemradio", { name: "Name" }),
    );
    await waitFor(() =>
      expect(cards("All projects")).toEqual([
        "atom.delight",
        "future.delight",
        "moved-here.delight",
      ]),
    );
    expect(window.localStorage.getItem("delight.home-sort")).toBe("name");

    await userEvent.click(screen.getByRole("button", { name: "List" }));
    expect(screen.getByRole("list", { name: "All projects" })).toHaveAttribute(
      "data-layout",
      "list",
    );
    expect(screen.getByRole("button", { name: "List" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(window.localStorage.getItem("delight.home-layout")).toBe("list");
  });

  it("moves between cards with the arrow keys, one tab stop for the grid", async () => {
    const { api } = fakeApi();
    render(<StartScreen api={api} onOpenProject={() => {}} />);
    await ready();
    await userEvent.click(screen.getByRole("button", { name: /All projects/ }));
    const openers = () =>
      within(screen.getByRole("list", { name: "All projects" }))
        .getAllByRole("button")
        .filter((button) => button.hasAttribute("data-opener"));
    expect(openers().map((button) => button.tabIndex)).toEqual([0, -1, -1]);

    openers()[0]?.focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(openers()[1]).toHaveFocus();
    expect(openers().map((button) => button.tabIndex)).toEqual([-1, 0, -1]);
    await userEvent.keyboard("{End}");
    expect(openers()[2]).toHaveFocus();
    await userEvent.keyboard("{Home}");
    expect(openers()[0]).toHaveFocus();
  });

  it("opens a card's menu with Shift+F10", async () => {
    const { api } = fakeApi();
    render(<StartScreen api={api} onOpenProject={() => {}} />);
    await ready();
    within(card("atom.delight")).getByRole("button", { name: "Atom" }).focus();
    await userEvent.keyboard("{Shift>}{F10}{/Shift}");
    expect(
      await screen.findByRole("menuitem", { name: "Rename…" }),
    ).toBeInTheDocument();
  });

  it("draws each card's cover artboard, and asks again only when it changes", async () => {
    const { api, calls } = fakeApi(overviewFixture(), {
      cover: () => coverFixture(),
    });
    const { container } = render(
      <StartScreen api={api} onOpenProject={() => {}} />,
    );
    await ready();
    await waitFor(() =>
      expect(
        container.querySelector('[data-artboard-thumbnail="ab_billing01"]'),
      ).not.toBeNull(),
    );
    expect(
      calls.filter((c) => c.method === "cover").map((c) => c.args),
    ).toEqual([["atom.delight"]]);
    // The moved recent has no file to draw, so it is never asked for.
    expect(card("moved.delight")).toHaveTextContent("File missing");
    // Coming back to the page reads the list again; the cover is unchanged.
    fireEvent.focus(window);
    await waitFor(() =>
      expect(calls.filter((c) => c.method === "overview").length).toBe(2),
    );
    expect(calls.filter((c) => c.method === "cover")).toHaveLength(1);
  });

  it("shows no preview when a cover can't be read", async () => {
    const { api } = fakeApi(overviewFixture(), {
      cover: () => {
        throw new Error("busy");
      },
    });
    render(<StartScreen api={api} onOpenProject={() => {}} />);
    await ready();
    await waitFor(() =>
      expect(card("atom.delight")).toHaveTextContent("No preview"),
    );
  });

  it("opens Connect an agent in a dialog instead of showing the address", async () => {
    const { api, calls } = fakeApi();
    render(<StartScreen api={api} onOpenProject={() => {}} />);
    await ready();
    expect(screen.queryByText("http://127.0.0.1:7410/mcp")).toBeNull();
    const button = screen.getByRole("button", { name: "Connect an agent" });
    expect(button).toHaveAccessibleDescription(/Claude Code, Codex, Cursor/);
    await userEvent.click(button);

    const dialog = await screen.findByRole("dialog", {
      name: "Connect an agent",
    });
    // One Make token at the top, and it has focus.
    const make = within(dialog).getByRole("button", { name: "Make token" });
    await waitFor(() => expect(make).toHaveFocus());
    const tiles = within(dialog).getByRole("tablist", { name: "Agent" });
    expect(
      within(tiles)
        .getAllByRole("tab")
        .map((tab) => tab.textContent),
    ).toEqual([
      "Claude Code",
      "Codex",
      "Cursor",
      "GitHub Copilot",
      "Antigravity",
      "Claude Desktop",
      "OpenCode",
      "Junie",
      "Other agents",
    ]);
    expect(
      within(tiles).getByRole("tab", { name: "Claude Code", selected: true }),
    ).toBeInTheDocument();
    // Each tile shows its agent's real logo.
    expect(
      tiles.querySelector('[data-agent-logo="claudeCode"]'),
    ).not.toBeNull();
    expect(tiles.querySelector('[data-agent-logo="copilot"]')).not.toBeNull();

    // Nothing to copy until the token is in the command.
    expect(
      within(dialog).getByRole("button", { name: "Copy command" }),
    ).toBeDisabled();
    expect(
      within(dialog).getByRole("figure", { name: "Command" }),
    ).toHaveTextContent("YOUR_DELIGHT_TOKEN");

    await userEvent.click(make);
    const token = `dlt_${"0123456789abcdef".repeat(4)}`;
    const command = `claude mcp add --transport http --scope user delight http://127.0.0.1:7410/mcp --header 'Authorization: Bearer ${token}'`;
    await waitFor(() =>
      expect(
        within(dialog).getByRole("figure", { name: "Command" }),
      ).toHaveTextContent(command),
    );
    const paired = calls.filter((c) => c.method === "pairAgent");
    expect(paired).toHaveLength(1);
    expect(paired[0].args[0]).toMatch(/^Agent, /);
    expect(
      within(dialog).queryByRole("button", { name: "Make token" }),
    ).toBeNull();
    expect(within(dialog).getByText(/Token ready/)).toBeInTheDocument();

    const writeText = mockClipboard();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Copy command" }),
    );
    expect(writeText).toHaveBeenCalledWith(command);
    expect(
      await within(dialog).findByRole("button", { name: "Copied" }),
    ).toBeInTheDocument();
  });

  it("uses one token for every agent and remembers the last agent", async () => {
    const { api, calls } = fakeApi();
    const { unmount } = render(
      <StartScreen api={api} onOpenProject={() => {}} />,
    );
    await ready();
    await userEvent.click(
      screen.getByRole("button", { name: "Connect an agent" }),
    );
    let dialog = await screen.findByRole("dialog", {
      name: "Connect an agent",
    });
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Make token" }),
    );
    await within(dialog).findByText(/Token ready/);
    const token = `dlt_${"0123456789abcdef".repeat(4)}`;

    await userEvent.click(within(dialog).getByRole("tab", { name: "Codex" }));
    expect(window.localStorage.getItem("delight.agent-tool")).toBe("codex");
    const codex = within(dialog).getByRole("figure", { name: "Command" });
    expect(codex).toHaveTextContent("codex mcp remove delight");
    expect(codex).toHaveTextContent(token);

    await userEvent.click(
      within(dialog).getByRole("tab", { name: "GitHub Copilot" }),
    );
    expect(
      within(dialog).getByRole("figure", { name: "VS Code" }),
    ).toHaveTextContent("code --add-mcp");
    expect(
      within(dialog).getByRole("figure", { name: "Copilot CLI" }),
    ).toHaveTextContent(
      `copilot mcp add --transport http --header 'Authorization: Bearer ${token}' delight`,
    );

    await userEvent.click(
      within(dialog).getByRole("tab", { name: "Antigravity" }),
    );
    expect(
      within(dialog).getByRole("figure", { name: "Command" }),
    ).toHaveTextContent("agy mcp add --type http -H");

    // No settings to paste by hand: one command per agent.
    expect(dialog).not.toHaveTextContent("yourself");
    expect(calls.filter((c) => c.method === "pairAgent")).toHaveLength(1);

    // Closing and opening again keeps the token for this visit.
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await userEvent.click(
      screen.getByRole("button", { name: "Connect an agent" }),
    );
    dialog = await screen.findByRole("dialog", { name: "Connect an agent" });
    expect(within(dialog).getByText(/Token ready/)).toBeInTheDocument();
    expect(
      within(dialog).getByRole("tab", { name: "Antigravity", selected: true }),
    ).toBeInTheDocument();

    unmount();
    render(<StartScreen api={api} onOpenProject={() => {}} />);
    await ready();
    await userEvent.click(
      screen.getByRole("button", { name: "Connect an agent" }),
    );
    dialog = await screen.findByRole("dialog", { name: "Connect an agent" });
    expect(
      within(dialog).getByRole("tab", { name: "Antigravity", selected: true }),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: "Make token" }),
    ).toBeInTheDocument();
  });

  it("gives other agents one prompt that sets them up", async () => {
    const { api } = fakeApi();
    render(<StartScreen api={api} onOpenProject={() => {}} />);
    await ready();
    await userEvent.click(
      screen.getByRole("button", { name: "Connect an agent" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Connect an agent",
    });
    await userEvent.click(
      within(dialog).getByRole("tab", { name: "Other agents" }),
    );
    const prompt = within(dialog).getByRole("figure", { name: "Prompt" });
    expect(prompt).toHaveTextContent("URL: http://127.0.0.1:7410/mcp");
    expect(
      within(dialog).getByRole("button", { name: "Copy prompt" }),
    ).toBeDisabled();
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Make token" }),
    );
    await waitFor(() =>
      expect(prompt).toHaveTextContent(
        `Authorization: Bearer dlt_${"0123456789abcdef".repeat(4)}`,
      ),
    );
    const writeText = mockClipboard();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Copy prompt" }),
    );
    expect(writeText).toHaveBeenCalledWith(
      expect.stringMatching(/^Add the Delight MCP server/),
    );
  });

  it("sets up Claude Desktop with the mcp-remote bridge", async () => {
    const { api } = fakeApi();
    window.localStorage.setItem("delight.agent-tool", "claudeDesktop");
    render(<StartScreen api={api} onOpenProject={() => {}} />);
    await ready();
    await userEvent.click(
      screen.getByRole("button", { name: "Connect an agent" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Connect an agent",
    });
    expect(
      within(dialog).getByRole("tab", {
        name: "Claude Desktop",
        selected: true,
      }),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("figure", { name: "Command" }),
    ).toHaveTextContent("mcp-remote@");
    expect(dialog).toHaveTextContent(/Quit and reopen Claude Desktop/);
  });

  it("copies the raw MCP address from the dialog", async () => {
    const { api } = fakeApi();
    render(<StartScreen api={api} onOpenProject={() => {}} />);
    await ready();
    await userEvent.click(
      screen.getByRole("button", { name: "Connect an agent" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Connect an agent",
    });
    expect(
      within(dialog).getByText("http://127.0.0.1:7410/mcp"),
    ).toBeInTheDocument();
    const writeText = mockClipboard();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Copy MCP address" }),
    );
    expect(writeText).toHaveBeenCalledWith("http://127.0.0.1:7410/mcp");
    expect(
      await within(dialog).findByRole("button", { name: "Copied" }),
    ).toBeInTheDocument();
  });

  it("says why a token couldn't be made", async () => {
    const { api } = fakeApi();
    api.pairAgent = async () => {
      throw new StartError({
        code: "permission_denied",
        message: "Your sign-in can't pair or revoke agents.",
        nextAction: "Ask the person who runs Delight to pair the agent.",
      });
    };
    render(<StartScreen api={api} onOpenProject={() => {}} />);
    await ready();
    await userEvent.click(
      screen.getByRole("button", { name: "Connect an agent" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Connect an agent",
    });
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Make token" }),
    );
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Delight couldn't make a token. Your sign-in can't pair or revoke agents.",
    );
    expect(
      within(dialog).getByRole("button", { name: "Copy command" }),
    ).toBeDisabled();
  });

  it("closes the dialog with Escape and gives focus back to the card", async () => {
    const { api } = fakeApi();
    render(<StartScreen api={api} onOpenProject={() => {}} />);
    await ready();
    const button = screen.getByRole("button", { name: "Connect an agent" });
    await userEvent.click(button);
    await screen.findByRole("dialog", { name: "Connect an agent" });
    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Connect an agent" }),
      ).toBeNull(),
    );
    await waitFor(() => expect(button).toHaveFocus());
  });

  it("keeps the projects folder and version out of the sidebar", async () => {
    const { api } = fakeApi();
    render(<StartScreen api={api} onOpenProject={() => {}} />);
    await ready();
    const sidebar = screen.getByRole("complementary", { name: "Projects home" })
      .parentElement as HTMLElement;
    expect(sidebar).not.toHaveTextContent(FOLDER);
    expect(sidebar).not.toHaveTextContent(/Projects folder/);
    expect(sidebar).not.toHaveTextContent(/\d+\.\d+\.\d+/);
  });

  it("switches between the light and dark theme", async () => {
    const { api } = fakeApi();
    render(<StartScreen api={api} onOpenProject={() => {}} />);
    await ready();
    const theme = screen.getByRole("group", { name: "Theme" });
    const dark = within(theme).getByRole("button", { name: "Dark theme" });
    const light = within(theme).getByRole("button", { name: "Light theme" });
    await userEvent.click(dark);
    expect(document.documentElement).toHaveClass("dark");
    expect(dark).toHaveAttribute("aria-pressed", "true");
    expect(light).toHaveAttribute("aria-pressed", "false");
    expect(window.localStorage.getItem("delight.editor-theme")).toBe("dark");
    await userEvent.click(light);
    expect(document.documentElement).not.toHaveClass("dark");
    expect(light).toHaveAttribute("aria-pressed", "true");
  });

  it("shows the cards at once with reduced motion", async () => {
    setReducedMotion(true);
    const { api } = fakeApi();
    render(<StartScreen api={api} onOpenProject={() => {}} />);
    await ready();
    expect(card("atom.delight")).toBeVisible();
  });

  it("puts the frame probe on the page", async () => {
    const { api } = fakeApi();
    render(<StartScreen api={api} onOpenProject={() => {}} />);
    await ready();
    expect(window.__delightFrameProbe).toBeDefined();
  });

  it("offers to try again when the list fails", async () => {
    const { api } = fakeApi();
    api.overview = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockImplementation(fakeApi().api.overview);
    render(<StartScreen api={api} onOpenProject={() => {}} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Can't reach Delight. Check that it's running and try again.",
    );
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Atom")).toBeInTheDocument();
  });
});
