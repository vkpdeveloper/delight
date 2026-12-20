import type { Node, Op } from "@delight/protocol";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  amberFalcon,
  applyPatches,
  bigPage,
  fixtureActors,
  renderFixtureActor,
  smallArtboards,
  smallNodes,
} from "./fixtures";
import { LayersPanel } from "./LayersPanel";

afterEach(() => {
  cleanup();
});

function rows(): HTMLElement[] {
  return screen.queryAllByRole("treeitem");
}

function row(id: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(
    `[data-layer-id="${id}"]`,
  );
  if (element === null) {
    throw new Error(`row ${id} is not mounted`);
  }
  return element;
}

function Harness({
  onWrite,
  onSelectionChange,
}: {
  onWrite: (ops: Op[], label: string) => void;
  onSelectionChange: (ids: string[]) => void;
}) {
  const [nodes, setNodes] = useState<Node[]>(smallNodes);
  const [selection, setSelection] = useState<string[]>([]);
  return (
    <LayersPanel
      artboards={smallArtboards}
      nodes={nodes}
      actors={fixtureActors}
      selection={selection}
      onSelectionChange={(ids) => {
        onSelectionChange(ids);
        setSelection(ids);
      }}
      onWrite={(ops, label) => {
        onWrite(ops, label);
        setNodes((current) => applyPatches(current, ops));
      }}
      renderActor={renderFixtureActor}
    />
  );
}

describe("LayersPanel", () => {
  test("a 100,000-node page scrolls with fewer than 200 mounted rows", () => {
    const page = bigPage();
    render(
      <LayersPanel
        artboards={page.artboards}
        nodes={page.nodes}
        actors={fixtureActors}
        selection={[]}
        onSelectionChange={() => {}}
        onWrite={() => {}}
        renderActor={renderFixtureActor}
        defaultExpandAll
        viewportHeight={900}
      />,
    );
    expect(rows().length).toBeGreaterThan(0);
    expect(rows().length).toBeLessThan(200);
    expect(row("ab_big00000")).toBeTruthy();

    const tree = screen.getByRole("tree", { name: "Layer tree" });
    expect(tree.style.height).toBe(`${100_010 * 30}px`);
    // The tree sits in the scroll area's content, inside its viewport.
    const scroller = tree.parentElement?.parentElement ?? null;
    if (scroller === null) {
      throw new Error("no scroller");
    }
    Object.defineProperty(scroller, "scrollTop", {
      configurable: true,
      writable: true,
      value: 1_500_000,
    });
    fireEvent.scroll(scroller);
    expect(rows().length).toBeLessThan(200);
    expect(document.querySelector('[data-layer-id="ab_big00000"]')).toBeNull();
    // Row 50,000 is in view: the 5th artboard, its last frame, cell 95.
    expect(row("n_t0040099094")).toBeTruthy();

    fireEvent.keyDown(rows()[0], { key: "End" });
    expect(row("n_t0090099098")).toBeTruthy();
    expect(rows().length).toBeLessThan(200);
  });

  test("renaming a layer keeps the selection", () => {
    const onWrite = vi.fn();
    const onSelectionChange = vi.fn();
    render(<Harness onWrite={onWrite} onSelectionChange={onSelectionChange} />);
    fireEvent.click(row("n_title001"));
    expect(onSelectionChange).toHaveBeenLastCalledWith(["n_title001"]);
    const selectionCalls = onSelectionChange.mock.calls.length;

    fireEvent.keyDown(row("n_title001"), { key: "F2" });
    const input = screen.getByRole("textbox", { name: "Layer name" });
    fireEvent.change(input, { target: { value: "Headline" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(onWrite).toHaveBeenCalledWith(
      [
        {
          op: "patchNode",
          nodeId: "n_title001",
          name: "Headline",
          set: {},
          unset: [],
        },
      ],
      "Renaming layer",
    );
    expect(within(row("n_title001")).getByText("Headline")).toBeTruthy();
    expect(row("n_title001").getAttribute("aria-selected")).toBe("true");
    expect(onSelectionChange.mock.calls.length).toBe(selectionCalls);
  });

  test("a layer last edited by the Claude Code agent shows it on focus", () => {
    render(<Harness onWrite={() => {}} onSelectionChange={() => {}} />);
    expect(screen.queryByTestId("actor-badge")).toBeNull();
    act(() => {
      row("n_title001").focus();
    });
    expect(
      within(row("n_title001")).getByTestId("actor-badge").textContent,
    ).toBe("Cobalt Heron · Claude Code · claude-sonnet-4-5 · medium");
    expect(within(row("n_title001")).getByText(/Last edited by/)).toBeTruthy();
  });

  test("shows the agent's model and effort on hover", () => {
    render(<Harness onWrite={() => {}} onSelectionChange={() => {}} />);
    fireEvent.pointerEnter(row("n_button01"));
    expect(
      within(row("n_button01")).getByTestId("actor-badge").textContent,
    ).toBe("Amber Falcon · Codex · gpt-6.3-astra · high");
    fireEvent.pointerLeave(row("n_button01"));
    expect(screen.queryByTestId("actor-badge")).toBeNull();
  });

  test("a row an agent just changed carries a tint in the agent's color", () => {
    const props = {
      artboards: smallArtboards,
      actors: fixtureActors,
      selection: [],
      onSelectionChange: () => {},
      onWrite: () => {},
      renderActor: renderFixtureActor,
    };
    const { rerender } = render(<LayersPanel {...props} nodes={smallNodes} />);
    expect(row("n_button01").getAttribute("data-agent-tint")).toBeNull();
    const changed = smallNodes.map((item) =>
      item.id === "n_button01"
        ? { ...item, lastEditedBy: amberFalcon.id, lastEditedRevision: 9 }
        : item,
    );
    rerender(<LayersPanel {...props} nodes={changed} />);
    expect(row("n_button01").getAttribute("data-agent-tint")).toBe(
      amberFalcon.color,
    );
    expect(row("n_title001").getAttribute("data-agent-tint")).toBeNull();
  });

  test("keyboard routes emit layer ops", () => {
    const onWrite = vi.fn();
    const onSelectionChange = vi.fn();
    render(
      <LayersPanel
        artboards={smallArtboards}
        nodes={smallNodes}
        actors={fixtureActors}
        selection={["n_title001"]}
        onSelectionChange={onSelectionChange}
        onWrite={onWrite}
        renderActor={renderFixtureActor}
      />,
    );
    const title = row("n_title001");

    fireEvent.keyDown(title, { key: "ArrowDown", altKey: true });
    expect(onWrite).toHaveBeenLastCalledWith(
      [
        {
          op: "moveNodes",
          nodeIds: ["n_title001"],
          parent: { artboardId: "ab_desktop01" },
          position: { kind: "after", siblingId: "n_button01" },
        },
      ],
      "Moving layers",
    );

    fireEvent.keyDown(title, { key: "g", code: "KeyG", ctrlKey: true });
    expect(onWrite.mock.lastCall?.[0][0]).toMatchObject({
      op: "wrapNodes",
      nodeIds: ["n_title001"],
      wrapper: { kind: "group" },
    });

    fireEvent.keyDown(title, {
      key: "g",
      code: "KeyG",
      ctrlKey: true,
      altKey: true,
    });
    expect(onWrite.mock.lastCall?.[0][0]).toMatchObject({
      op: "wrapNodes",
      wrapper: { kind: "frame", name: "Frame" },
    });

    fireEvent.keyDown(title, {
      key: "H",
      code: "KeyH",
      ctrlKey: true,
      shiftKey: true,
    });
    expect(onWrite.mock.lastCall?.[0]).toEqual([
      {
        op: "patchNode",
        nodeId: "n_title001",
        visible: false,
        set: {},
        unset: [],
      },
    ]);

    fireEvent.keyDown(title, { key: "d", code: "KeyD", metaKey: true });
    expect(onWrite.mock.lastCall?.[0]).toEqual([
      { op: "duplicateNodes", nodeIds: ["n_title001"] },
    ]);

    fireEvent.keyDown(title, { key: "Delete" });
    expect(onWrite.mock.lastCall?.[0]).toEqual([
      { op: "deleteNodes", nodeIds: ["n_title001"] },
    ]);

    fireEvent.keyDown(title, { key: "ArrowDown" });
    expect(onSelectionChange).toHaveBeenLastCalledWith(["n_button01"]);

    fireEvent.keyDown(title, { key: "ArrowLeft" });
    expect(onSelectionChange).toHaveBeenLastCalledWith(["ab_desktop01"]);
  });

  test("opening a branch shows its children and closing hides them", () => {
    render(<Harness onWrite={() => {}} onSelectionChange={() => {}} />);
    expect(document.querySelector('[data-layer-id="n_logo0001"]')).toBeNull();
    const header = row("n_header01");
    expect(header.getAttribute("aria-expanded")).toBe("false");
    fireEvent.keyDown(header, { key: "ArrowRight" });
    expect(row("n_logo0001").getAttribute("aria-level")).toBe("3");
    expect(row("n_header01").getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(row("n_header01"), { key: "ArrowLeft" });
    expect(document.querySelector('[data-layer-id="n_logo0001"]')).toBeNull();
  });

  test("finding layers expands only the branches that hold matches", () => {
    render(<Harness onWrite={() => {}} onSelectionChange={() => {}} />);
    expect(screen.queryByRole("searchbox", { name: "Find layers" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Find layers/ }));
    const search = screen.getByRole("searchbox", { name: "Find layers" });
    expect(document.activeElement).toBe(search);
    fireEvent.change(search, {
      target: { value: "logo" },
    });
    expect(rows().map((item) => item.getAttribute("data-layer-id"))).toEqual([
      "ab_desktop01",
      "n_header01",
      "n_logo0001",
    ]);
    fireEvent.keyDown(search, { key: "Escape" });
    expect((search as HTMLInputElement).value).toBe("");
    fireEvent.keyDown(search, { key: "Escape" });
    expect(screen.queryByRole("searchbox", { name: "Find layers" })).toBeNull();
  });

  test("the actions menu lists every layer action with a shortcut", () => {
    const onWrite = vi.fn();
    render(<Harness onWrite={onWrite} onSelectionChange={() => {}} />);
    fireEvent.keyDown(row("n_title001"), { key: "F10", shiftKey: true });
    const menu = screen.getByLabelText("Layer actions");
    const lock = within(menu).getByRole("button", { name: /^Lock/ });
    fireEvent.click(lock);
    expect(onWrite).toHaveBeenLastCalledWith(
      [
        {
          op: "patchNode",
          nodeId: "n_title001",
          locked: true,
          set: {},
          unset: [],
        },
      ],
      "Locking layers",
    );
    expect(screen.queryByLabelText("Layer actions")).toBeNull();
  });
});
