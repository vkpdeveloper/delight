import type { Op, Page } from "@delight/protocol";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  fixtureArtboards,
  fixturePages,
  fixturePresence,
  renderFixtureActor,
} from "./fixtures";
import { PagesPanel } from "./PagesPanel";

afterEach(() => {
  cleanup();
});

function pageButtons(): HTMLElement[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>("button[data-page-id]"),
  );
}

function pageButton(name: string): HTMLElement {
  const button = pageButtons().find(
    (item) => item.querySelector("[data-page-name]")?.textContent === name,
  );
  if (button === undefined) {
    throw new Error(`no row for page ${name}`);
  }
  return button;
}

function setup(pages: Page[] = fixturePages, currentPageId = "pg_home0001") {
  const onWrite = vi.fn<(ops: Op[], label: string) => void>();
  const onOpenPage = vi.fn<(pageId: string) => void>();
  render(
    <PagesPanel
      pages={pages}
      artboards={fixtureArtboards}
      presence={fixturePresence}
      currentPageId={currentPageId}
      onOpenPage={onOpenPage}
      onWrite={onWrite}
      renderActor={renderFixtureActor}
      createId={() => "pg_created01"}
    />,
  );
  return { onWrite, onOpenPage };
}

describe("PagesPanel", () => {
  test("lists pages in order by name and marks the open one", () => {
    setup();
    expect(screen.getByRole("list", { name: "Page list" })).toBeTruthy();
    expect(pageButtons().map((button) => button.textContent)).toEqual(
      fixturePages.map((page) => page.name),
    );
    expect(pageButton("Home").getAttribute("aria-current")).toBe("page");
    expect(pageButton("Checkout").getAttribute("aria-current")).toBeNull();
  });

  test("the Pages section folds and names the open page while folded", () => {
    setup();
    const toggle = screen.getByRole("button", { name: /^Pages/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.textContent).toBe("Pages, Home");
    expect(screen.queryByRole("list", { name: "Page list" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add page" }));
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
  });

  test("deleting a populated page lists artboards and editors first", () => {
    const { onWrite, onOpenPage } = setup();
    fireEvent.keyDown(pageButton("Home"), { key: "Delete" });
    expect(onWrite).not.toHaveBeenCalled();

    const dialog = screen.getByRole("alertdialog", { name: "Delete “Home”?" });
    const artboards = within(dialog).getByRole("region", {
      name: "Artboards on this page",
    });
    expect(
      within(artboards)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["Desktop", "Mobile"]);
    const editors = within(dialog).getByRole("region", {
      name: "On this page now",
    });
    expect(
      within(editors)
        .getAllByTestId("actor-badge")
        .map((badge) => badge.textContent),
    ).toEqual([
      "Cobalt Heron · Claude Code · claude-sonnet-4-5 · medium",
      "Amber Falcon · Codex · gpt-6.3-astra · high",
    ]);
    expect(document.activeElement?.textContent).toBe("Cancel");

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Delete page" }),
    );
    expect(onWrite).toHaveBeenCalledWith(
      [{ op: "deletePage", pageId: "pg_home0001" }],
      "Deleting a page",
    );
    expect(onOpenPage).toHaveBeenCalledWith("pg_checkout1");
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  test("cancelling the delete writes nothing", () => {
    const { onWrite } = setup();
    fireEvent.keyDown(pageButton("Checkout"), { key: "Backspace" });
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(onWrite).not.toHaveBeenCalled();
  });

  test("an empty page with nobody on it is deleted at once", () => {
    const { onWrite, onOpenPage } = setup();
    fireEvent.keyDown(pageButton("Scratch"), { key: "Delete" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(onWrite).toHaveBeenCalledWith(
      [{ op: "deletePage", pageId: "pg_empty001" }],
      "Deleting a page",
    );
    expect(onOpenPage).not.toHaveBeenCalled();
  });

  test("the last page cannot be deleted", () => {
    const { onWrite } = setup(fixturePages.slice(2), "pg_empty001");
    fireEvent.keyDown(pageButton("Scratch"), { key: "Delete" });
    expect(onWrite).not.toHaveBeenCalled();
  });

  test("adds a page after the current one", () => {
    const { onWrite } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Add page" }));
    expect(onWrite).toHaveBeenCalledWith(
      [
        {
          op: "createPage",
          id: "pg_created01",
          name: "Page 4",
          position: { kind: "after", siblingId: "pg_home0001" },
        },
      ],
      "Adding a page",
    );
  });

  test("renames with F2 and Enter, and returns focus to the row", () => {
    const { onWrite } = setup();
    fireEvent.keyDown(pageButton("Checkout"), { key: "F2" });
    const field = screen.getByRole("textbox", { name: "Page name" });
    fireEvent.change(field, { target: { value: "Payment" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onWrite).toHaveBeenCalledWith(
      [{ op: "renamePage", pageId: "pg_checkout1", name: "Payment" }],
      "Renaming a page",
    );
    expect(screen.queryByRole("textbox", { name: "Page name" })).toBeNull();
    expect(document.activeElement).toBe(pageButton("Checkout"));
  });

  test("Escape cancels a rename", () => {
    const { onWrite } = setup();
    fireEvent.keyDown(pageButton("Home"), { key: "F2" });
    const field = screen.getByRole("textbox", { name: "Page name" });
    fireEvent.change(field, { target: { value: "Landing" } });
    fireEvent.keyDown(field, { key: "Escape" });
    expect(onWrite).not.toHaveBeenCalled();
  });

  test("reorders with Alt+arrows and duplicates with Mod+D", () => {
    const { onWrite } = setup();
    fireEvent.keyDown(pageButton("Checkout"), { key: "ArrowUp", altKey: true });
    expect(onWrite).toHaveBeenLastCalledWith(
      [
        {
          op: "movePage",
          pageId: "pg_checkout1",
          position: { kind: "before", siblingId: "pg_home0001" },
        },
      ],
      "Moving a page",
    );
    fireEvent.keyDown(pageButton("Home"), {
      key: "d",
      code: "KeyD",
      ctrlKey: true,
    });
    expect(onWrite).toHaveBeenLastCalledWith(
      [
        {
          op: "duplicatePage",
          pageId: "pg_home0001",
          id: "pg_created01",
          name: "Home copy",
        },
      ],
      "Duplicating a page",
    );
  });

  test("arrow keys move focus and Enter opens a page", () => {
    const { onOpenPage } = setup();
    pageButton("Home").focus();
    fireEvent.keyDown(pageButton("Home"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(pageButton("Checkout"));
    fireEvent.click(pageButton("Checkout"));
    expect(onOpenPage).toHaveBeenCalledWith("pg_checkout1");
  });

  test("the actions menu opens from the keyboard and runs an action", () => {
    const { onWrite } = setup();
    fireEvent.keyDown(pageButton("Scratch"), { key: "F10", shiftKey: true });
    const menu = screen.getByLabelText("Page actions");
    const moveUp = within(menu).getByRole("button", { name: /^Move up/ });
    expect(document.activeElement).toBe(
      within(menu).getByRole("button", { name: /^Rename/ }),
    );
    expect(
      within(menu)
        .getByRole("button", { name: /^Move down/ })
        .hasAttribute("disabled"),
    ).toBe(true);
    fireEvent.click(moveUp);
    expect(onWrite).toHaveBeenCalledWith(
      [
        {
          op: "movePage",
          pageId: "pg_empty001",
          position: { kind: "before", siblingId: "pg_checkout1" },
        },
      ],
      "Moving a page",
    );
    expect(screen.queryByLabelText("Page actions")).toBeNull();
  });

  test("finds pages by name once the list is long", async () => {
    const many: Page[] = Array.from({ length: 8 }, (_, index) => ({
      id: `pg_many000${index}`,
      name: index === 5 ? "Pricing" : `Section ${index}`,
      order: `a${index}`,
    }));
    render(
      <PagesPanel
        pages={many}
        artboards={[]}
        presence={[]}
        currentPageId="pg_many0000"
        onOpenPage={() => {}}
        onWrite={() => {}}
        renderActor={renderFixtureActor}
      />,
    );
    const find = screen.getByRole("searchbox", { name: "Find pages" });
    fireEvent.change(find, { target: { value: "pric" } });
    expect(pageButton("Pricing")).toBeTruthy();
    // Rows that no longer match fade out before they unmount.
    await waitFor(() => {
      expect(pageButtons().map((button) => button.dataset.pageId)).toEqual([
        "pg_many0005",
      ]);
    });
    fireEvent.change(find, { target: { value: "nothing" } });
    expect(screen.getByText("No pages match")).toBeTruthy();
  });
});
