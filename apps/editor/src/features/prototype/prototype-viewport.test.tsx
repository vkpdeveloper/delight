import type { ArtboardId, Node } from "@delight/protocol";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { TailwindSourceLoader } from "@/features/preview/types";
import { LAYERS, SCREENS, shopNodes, shopSource } from "./fixtures";
import { MISSING_SCREEN } from "./player";
import { PrototypeViewport } from "./prototype-viewport";
import {
  type PrototypeSource,
  usePrototypePlayer,
} from "./use-prototype-player";

/** Keeps styles loading, so behavior tests never wait on the compiler. */
const neverLoads: TailwindSourceLoader = () => new Promise(() => {});

afterEach(() => cleanup());

function Harness({
  source,
  start,
}: {
  source: PrototypeSource;
  start: ArtboardId;
}) {
  const player = usePrototypePlayer(source, start);
  return (
    <PrototypeViewport
      player={player}
      source={source}
      width={390}
      modes={{}}
      loadTailwind={neverLoads}
      reducedMotion
    />
  );
}

function setup(source: PrototypeSource = shopSource()) {
  const result = render(<Harness source={source} start={SCREENS.home} />);
  const docOf = (artboardId: string) => {
    const frame = result.container.querySelector<HTMLIFrameElement>(
      `[data-prototype-screen="${artboardId}"] iframe`,
    );
    const doc = frame?.contentDocument;
    if (!doc) throw new Error(`${artboardId} is not showing.`);
    return doc;
  };
  const layer = (artboardId: string, nodeId: string) => {
    const element = docOf(artboardId).querySelector<HTMLElement>(
      `[data-node-id="${nodeId}"]`,
    );
    if (!element) throw new Error(`${nodeId} is not drawn.`);
    return element;
  };
  const showing = (artboardId: string) =>
    result.container.querySelector(`[data-prototype-screen="${artboardId}"]`);
  return { ...result, docOf, layer, showing };
}

describe("PrototypeViewport", () => {
  it("marks layers that respond as buttons people can reach", () => {
    const { layer } = setup();
    const pay = layer(SCREENS.home, LAYERS.pay);
    expect(pay.hasAttribute("data-prototype-hotspot")).toBe(true);
    expect(pay.getAttribute("role")).toBe("button");
    expect(pay.getAttribute("tabindex")).toBe("0");
    expect(
      layer(SCREENS.home, LAYERS.root).hasAttribute("data-prototype-hotspot"),
    ).toBe(false);
  });

  it("goes to the next screen on a click, and back again", async () => {
    const { layer, showing } = setup();
    act(() => {
      fireEvent.click(layer(SCREENS.home, LAYERS.pay));
    });
    await waitFor(() => expect(showing(SCREENS.receipt)).toBeTruthy());
    await waitFor(() => expect(showing(SCREENS.home)).toBeNull());

    act(() => {
      fireEvent.click(layer(SCREENS.receipt, LAYERS.back));
    });
    await waitFor(() => expect(showing(SCREENS.home)).toBeTruthy());
  });

  it("goes on with Enter on a focused hotspot", async () => {
    const { layer, showing } = setup();
    act(() => {
      fireEvent.keyDown(layer(SCREENS.home, LAYERS.pay), { key: "Enter" });
    });
    await waitFor(() => expect(showing(SCREENS.receipt)).toBeTruthy());
  });

  it("opens an overlay over the screen and closes it with Escape", async () => {
    const { layer, docOf, container } = setup();
    act(() => {
      fireEvent.click(layer(SCREENS.home, LAYERS.menuButton));
    });
    await waitFor(() =>
      expect(
        container.querySelector('[data-prototype-overlay="bottom"]'),
      ).toBeTruthy(),
    );
    expect(screen.getByRole("dialog", { name: "Menu" })).toBeTruthy();

    act(() => {
      fireEvent.keyDown(docOf(SCREENS.home), { key: "Escape" });
    });
    await waitFor(() =>
      expect(container.querySelector("[data-prototype-overlay]")).toBeNull(),
    );
  });

  it("shows a layer while the pointer is over another", async () => {
    const { layer, docOf } = setup();
    act(() => {
      fireEvent.pointerOver(layer(SCREENS.home, LAYERS.card));
    });
    await waitFor(() =>
      expect(
        docOf(SCREENS.home).querySelector(`[data-node-id="${LAYERS.tip}"]`),
      ).toBeTruthy(),
    );
    act(() => {
      fireEvent.pointerOut(layer(SCREENS.home, LAYERS.card));
    });
    await waitFor(() =>
      expect(
        docOf(SCREENS.home).querySelector(`[data-node-id="${LAYERS.tip}"]`),
      ).toBeNull(),
    );
  });

  it("stays put and says so when a link goes to a missing screen", async () => {
    const nodes = shopNodes();
    const home = (nodes[SCREENS.home] ?? []).map(
      (node): Node =>
        node.id === LAYERS.pay
          ? {
              ...node,
              interactions: [
                {
                  trigger: { kind: "click" },
                  action: { kind: "navigate", artboardId: "ab_gone00001" },
                },
              ],
            }
          : node,
    );
    const { layer, showing } = setup(
      shopSource({ ...nodes, [SCREENS.home]: home }),
    );
    act(() => {
      fireEvent.click(layer(SCREENS.home, LAYERS.pay));
    });
    await waitFor(() => expect(screen.getByText(MISSING_SCREEN)).toBeTruthy());
    expect(showing(SCREENS.home)).toBeTruthy();
  });
});
