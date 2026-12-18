import type { DesignLink } from "@delight/protocol";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { searchSource } from "./fixtures";
import { SearchPanel } from "./SearchPanel";

afterEach(() => {
  cleanup();
});

function setup(limit?: number) {
  const onOpenLink = vi.fn<(link: DesignLink, path: string) => void>();
  render(
    <SearchPanel source={searchSource} onOpenLink={onOpenLink} limit={limit} />,
  );
  const input = screen.getByRole("searchbox", { name: "Search project" });
  return { onOpenLink, input };
}

function results(): HTMLElement[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>("button[data-result]"),
  );
}

describe("SearchPanel", () => {
  test("each result shows its page and artboard and opens its link", async () => {
    const { onOpenLink, input } = setup();
    fireEvent.change(input, { target: { value: "welcome" } });
    await waitFor(() => expect(results()).toHaveLength(1));
    const [title] = results();
    expect(within(title).getByText("Home · Desktop")).toBeTruthy();
    expect(title.querySelector("mark")?.textContent).toBe("Welcome");
    fireEvent.click(title);
    expect(onOpenLink).toHaveBeenCalledWith(
      {
        projectId: "prj_delight01",
        pageId: "pg_home0001",
        artboardId: "ab_desktop01",
        nodeIds: ["n_title001"],
      },
      "/p/prj_delight01?page=pg_home0001&artboard=ab_desktop01&node=n_title001",
    );
    expect(screen.getByText("1 result")).toBeTruthy();
  });

  test("Enter in the field opens the best result", async () => {
    const { onOpenLink, input } = setup();
    fireEvent.change(input, { target: { value: "checkout" } });
    await waitFor(() => expect(results()).toHaveLength(2));
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onOpenLink).toHaveBeenCalledWith(
      { projectId: "prj_delight01", pageId: "pg_checkout1", nodeIds: [] },
      "/p/prj_delight01?page=pg_checkout1",
    );
  });

  test("arrow keys move between the field and the results", async () => {
    const { input } = setup();
    fireEvent.change(input, { target: { value: "button" } });
    await waitFor(() => expect(results()).toHaveLength(3));
    input.focus();
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(document.activeElement).toBe(results()[0]);
    fireEvent.keyDown(results()[0], { key: "ArrowDown" });
    expect(document.activeElement).toBe(results()[1]);
    fireEvent.keyDown(results()[1], { key: "End" });
    expect(document.activeElement).toBe(results()[2]);
    fireEvent.keyDown(results()[2], { key: "Escape" });
    expect(document.activeElement).toBe(input);
  });

  test("says when nothing matches and when results are cut", async () => {
    const { input } = setup(1);
    fireEvent.change(input, { target: { value: "zzz" } });
    await waitFor(() => expect(screen.getByText("No results")).toBeTruthy());
    fireEvent.change(input, { target: { value: "o" } });
    await waitFor(() =>
      expect(screen.getByText(/^Showing 1 of \d+ results$/)).toBeTruthy(),
    );
    fireEvent.keyDown(input, { key: "Escape" });
    expect((input as HTMLInputElement).value).toBe("");
  });
});
