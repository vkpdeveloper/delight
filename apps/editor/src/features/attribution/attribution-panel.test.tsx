import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { setReducedMotion } from "@/test/media";
import { AttributionPanel } from "./attribution-panel";
import {
  ARTBOARDS,
  claudeAgent,
  codexAgent,
  fixtureSource,
  node,
} from "./fixtures";
import { AttributionHighlightLayer, outlineBoxes } from "./highlight-layer";
import { createAttributionStore } from "./store";
import type { AttributionDocument } from "./types";

const doc: AttributionDocument = {
  artboards: ARTBOARDS,
  findNode: () => undefined,
};

function rows(): HTMLElement[] {
  return [
    ...document.querySelectorAll<HTMLElement>("[data-attribution-change]"),
  ];
}

describe("AttributionPanel", () => {
  test("names the agent, its tool and model of every change, never its effort", async () => {
    setReducedMotion(true);
    const source = fixtureSource();
    const store = createAttributionStore();
    render(<AttributionPanel source={source} store={store} document={doc} />);
    await waitFor(() => expect(rows()).toHaveLength(4));

    const [newest] = rows();
    expect(newest.dataset.actorId).toBe(claudeAgent.id);
    expect(newest.dataset.clientKind).toBe("claudeCode");
    expect(newest.dataset.clientName).toBe("claude-code");
    expect(newest.dataset.clientVersion).toBe("2.1.0");
    expect(newest.dataset.model).toBe("claude-sonnet-4-5");
    expect(newest.dataset.effort).toBeUndefined();
    expect(newest.textContent).toContain("Cobalt Heron");
    expect(newest.textContent).toContain("Claude Code · Claude Sonnet 4.5");
    expect(newest.textContent).not.toContain("claude-sonnet-4-5");
    expect(newest.textContent).not.toContain("medium");
    expect(newest.textContent).toContain("Changed 1 layer on Billing");
    expect(
      newest.querySelector(`button[data-actor-id="${claudeAgent.id}"]`),
    ).not.toBeNull();
    expect(
      document.querySelector("[data-attribution-checkpoint]")?.textContent,
    ).toContain("Before billing work");
  });

  test("filters by agent from its badge and by client kind", async () => {
    setReducedMotion(true);
    const source = fixtureSource();
    const store = createAttributionStore();
    render(<AttributionPanel source={source} store={store} document={doc} />);
    await waitFor(() => expect(rows()).toHaveLength(4));

    const badge = rows()[1].querySelector<HTMLElement>(
      `button[data-actor-id="${codexAgent.id}"]`,
    );
    if (!badge) throw new Error("no Codex badge");
    fireEvent.click(badge);
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(rows().every((row) => row.dataset.actorId === codexAgent.id)).toBe(
      true,
    );
    expect(source.calls.at(-1)?.actorId).toBe(codexAgent.id);

    act(() => store.setFilter({ clientKind: "claudeCode" }));
    await waitFor(() =>
      expect(rows().map((row) => row.dataset.clientKind)).toEqual([
        "claudeCode",
        "claudeCode",
      ]),
    );
    expect(document.querySelector("[data-attribution-checkpoint]")).toBeNull();
  });

  test("offers to outline the filtered agent's changes", async () => {
    setReducedMotion(true);
    const store = createAttributionStore();
    store.setFilter({ actorId: codexAgent.id });
    render(
      <AttributionPanel
        source={fixtureSource()}
        store={store}
        document={doc}
      />,
    );
    const toggle = await screen.findByRole("button", {
      name: "Outline Amber Falcon's changes",
    });
    fireEvent.click(toggle);
    expect(store.getState().highlight?.id).toBe(codexAgent.id);
    act(() => store.setFilter({ actorId: claudeAgent.id }));
    expect(store.getState().highlight).toBeUndefined();
  });

  test("shows who last changed the selected layer", async () => {
    setReducedMotion(true);
    const button = node("n_savebutton01", claudeAgent.id, 4);
    render(
      <AttributionPanel
        source={fixtureSource()}
        store={createAttributionStore()}
        document={doc}
        selectedNode={button}
      />,
    );
    const card = document.querySelector<HTMLElement>("[data-node-attribution]");
    if (!card) throw new Error("no node card");
    await waitFor(() => expect(card.textContent).toContain("Last changed by"));
    expect(card.dataset.lastActorId).toBe(claudeAgent.id);
    expect(card.dataset.model).toBe("claude-sonnet-4-5");
    expect(card.dataset.effort).toBeUndefined();
    expect(card.textContent).toContain("Claude Code · Claude Sonnet 4.5");
    expect(card.textContent).toContain("Relabel the save button");
  });
});

describe("AttributionHighlightLayer", () => {
  const boxes: Record<
    string,
    { x: number; y: number; width: number; height: number }
  > = {
    n_one00000001: { x: 10, y: 20, width: 100, height: 40 },
    n_two00000001: { x: 10, y: 80, width: 0, height: 40 },
  };
  const resolve = (_artboard: string, nodeId: string) => boxes[nodeId];

  test("outlines only nodes with a box, in the agent's color", () => {
    const targets = [
      { artboardId: "ab_billing0001", nodeId: "n_one00000001" },
      { artboardId: "ab_billing0001", nodeId: "n_two00000001" },
      { artboardId: "ab_billing0001", nodeId: "n_gone0000001" },
    ];
    expect(outlineBoxes(targets, resolve).map((item) => item.key)).toEqual([
      "n_one00000001",
    ]);
    render(
      <AttributionHighlightLayer
        actor={codexAgent}
        targets={targets}
        resolveNodeBox={resolve}
        transform={{ x: 5, y: 6, scale: 2 }}
        reducedMotion
      />,
    );
    const layer = document.querySelector<HTMLElement>(
      "[data-attribution-highlight]",
    );
    expect(layer?.dataset.actorId).toBe(codexAgent.id);
    const rect = layer?.querySelector("rect");
    expect(rect?.getAttribute("stroke")).toBe(codexAgent.color);
    expect(rect?.closest("g")?.getAttribute("transform")).toBe(
      "translate(5 6) scale(2)",
    );
    expect(screen.getByRole("status").textContent).toContain(
      "3 layers outlined",
    );
  });
});
