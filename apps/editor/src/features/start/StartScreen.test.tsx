import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { setReducedMotion } from "@/test/media";
import { fakeApi } from "./fixtures";
import { StartScreen } from "./StartScreen";

function row(fileName: string, section: string) {
  const list = screen.getByRole("region", { name: section });
  const item = within(list)
    .getAllByRole("listitem")
    .find((li) => li.getAttribute("data-file") === fileName);
  if (!item) throw new Error(`no row for ${fileName} in ${section}`);
  return item;
}

describe("StartScreen", () => {
  it("lists recent files and the other files in the folder", async () => {
    const { api } = fakeApi();
    render(<StartScreen api={api} onOpenProject={() => {}} />);
    expect(await screen.findByText("/home/kuru/Delight")).toBeInTheDocument();
    expect(row("atom.delight", "Recent")).toHaveTextContent("Atom");
    expect(row("moved-here.delight", "In the projects folder")).toBeTruthy();
    // A file that is both recent and in the folder shows once.
    expect(
      within(
        screen.getByRole("region", { name: "In the projects folder" }),
      ).queryByText("atom.delight", { exact: false }),
    ).toBeNull();
  });

  it("opens a ready file and hands the project to the editor", async () => {
    const { api, calls } = fakeApi();
    const opened = vi.fn();
    render(<StartScreen api={api} onOpenProject={opened} />);
    await screen.findByText("/home/kuru/Delight");
    const atom = row("atom.delight", "Recent");
    await userEvent.click(within(atom).getByRole("button", { name: /Atom/ }));
    await waitFor(() => expect(opened).toHaveBeenCalledTimes(1));
    expect(calls.find((c) => c.method === "open")?.args).toEqual([
      "atom.delight",
    ]);
  });

  it("explains a newer file and never asks the server to open it", async () => {
    const { api, calls } = fakeApi();
    render(<StartScreen api={api} onOpenProject={() => {}} />);
    await screen.findByText("/home/kuru/Delight");
    const future = row("future.delight", "In the projects folder");
    expect(future).toHaveTextContent(/newer version of Delight/);
    expect(within(future).queryByRole("button", { name: "Rename" })).toBeNull();
    await userEvent.click(
      within(future).getByRole("button", { name: /future/ }),
    );
    expect(await screen.findByRole("status")).toHaveTextContent(
      /newer version/,
    );
    expect(calls.some((c) => c.method === "open")).toBe(false);
  });

  it("locates a missing recent in the folder", async () => {
    const { api, calls } = fakeApi();
    render(<StartScreen api={api} onOpenProject={() => {}} />);
    await screen.findByText("/home/kuru/Delight");
    const moved = row("moved.delight", "Recent");
    const loads = calls.filter((c) => c.method === "overview").length;
    await userEvent.click(
      within(moved).getByRole("button", { name: "Locate" }),
    );
    // Opening Locate scans the folder again for a file moved back in.
    await waitFor(() =>
      expect(calls.filter((c) => c.method === "overview").length).toBe(
        loads + 1,
      ),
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
    await screen.findByText("/home/kuru/Delight");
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

  it("renames, duplicates, exports and closes", async () => {
    const { api, calls } = fakeApi();
    const download = vi.fn();
    render(
      <StartScreen api={api} onOpenProject={() => {}} onDownload={download} />,
    );
    await screen.findByText("/home/kuru/Delight");
    const atom = () => row("atom.delight", "Recent");

    await userEvent.click(
      within(atom()).getByRole("button", { name: "Rename" }),
    );
    const name = await screen.findByLabelText("Project name");
    await userEvent.clear(name);
    await userEvent.type(name, "Atom 2{Enter}");
    await waitFor(() =>
      expect(calls.find((c) => c.method === "rename")?.args).toEqual([
        { projectId: "prj_atom0000001", fileName: "atom.delight" },
        "Atom 2",
      ]),
    );

    await userEvent.click(
      within(atom()).getByRole("button", { name: "Duplicate" }),
    );
    await waitFor(() =>
      expect(calls.some((c) => c.method === "duplicate")).toBe(true),
    );

    await userEvent.click(
      within(atom()).getByRole("button", { name: "Export copy" }),
    );
    await waitFor(() =>
      expect(download).toHaveBeenCalledWith("/api/start/exports/atom.delight"),
    );

    await userEvent.click(
      within(atom()).getByRole("button", { name: "Close" }),
    );
    await waitFor(() =>
      expect(calls.find((c) => c.method === "close")?.args).toEqual([
        "prj_atom0000001",
      ]),
    );
  });

  it("shows the list at once with reduced motion", async () => {
    setReducedMotion(true);
    const { api } = fakeApi();
    render(<StartScreen api={api} onOpenProject={() => {}} />);
    await screen.findByText("/home/kuru/Delight");
    expect(row("atom.delight", "Recent")).toBeVisible();
  });

  it("puts the frame probe on the page", async () => {
    const { api } = fakeApi();
    render(<StartScreen api={api} onOpenProject={() => {}} />);
    await screen.findByText("/home/kuru/Delight");
    expect(window.__delightFrameProbe).toBeDefined();
  });

  it("offers to try again when the list fails", async () => {
    const { api } = fakeApi();
    api.overview = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockImplementation(fakeApi().api.overview);
    render(<StartScreen api={api} onOpenProject={() => {}} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("offline");
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("/home/kuru/Delight")).toBeInTheDocument();
  });
});
