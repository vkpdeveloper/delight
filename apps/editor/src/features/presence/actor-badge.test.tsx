import { ClientKindSchema, clientKindLabel } from "@delight/protocol";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";
import { ActorBadge } from "./actor-badge";
import { amberFalcon, cobaltHeron, mayaChen } from "./fixtures";
import { ClientMark } from "./marks";

afterEach(() => {
  cleanup();
});

function badgeOf(actorId: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(
    `button[data-actor-id="${actorId}"]`,
  );
  if (element === null) {
    throw new Error(`no badge for ${actorId}`);
  }
  return element;
}

describe("ActorBadge", () => {
  test("tells a Codex agent and a Claude Code agent apart", () => {
    render(
      <>
        <ActorBadge actor={amberFalcon} size="full" />
        <ActorBadge actor={cobaltHeron} size="full" />
      </>,
    );
    const amber = badgeOf(amberFalcon.id);
    const cobalt = badgeOf(cobaltHeron.id);

    expect(amber.textContent).toContain("Amber Falcon");
    expect(amber.textContent).toContain("Codex");
    expect(amber.querySelector('[data-client-kind="codex"]')).not.toBeNull();
    expect(cobalt.textContent).toContain("Cobalt Heron");
    expect(cobalt.textContent).toContain("Claude Code");
    expect(
      cobalt.querySelector('[data-client-kind="claudeCode"]'),
    ).not.toBeNull();

    const amberColor = amber
      .querySelector("[data-color]")
      ?.getAttribute("data-color");
    const cobaltColor = cobalt
      .querySelector("[data-color]")
      ?.getAttribute("data-color");
    expect(amberColor).toBe(amberFalcon.color);
    expect(cobaltColor).toBe(cobaltHeron.color);
    expect(amberColor).not.toBe(cobaltColor);

    // Agents are rounded squares.
    expect(
      amber
        .querySelector("[data-avatar-shape]")
        ?.getAttribute("data-avatar-shape"),
    ).toBe("square");
  });

  test("hovering shows the client, model and reasoning effort", () => {
    render(
      <>
        <ActorBadge actor={amberFalcon} />
        <ActorBadge actor={cobaltHeron} />
      </>,
    );
    const amber = badgeOf(amberFalcon.id);
    fireEvent.mouseEnter(amber);
    const amberTip = screen.getByRole("tooltip");
    expect(amberTip.textContent).toContain("gpt-6.3-astra");
    expect(amberTip.textContent).toContain("high");
    expect(amberTip.textContent).toContain("codex-mcp-client 0.98.0");
    expect(amber.getAttribute("aria-describedby")).toBe(amberTip.id);
    fireEvent.mouseLeave(amber);
    expect(screen.queryByRole("tooltip")).toBeNull();

    const cobalt = badgeOf(cobaltHeron.id);
    act(() => {
      cobalt.focus();
    });
    const cobaltTip = screen.getByRole("tooltip");
    expect(cobaltTip.textContent).toContain("claude-sonnet-4-5");
    expect(cobaltTip.textContent).toContain("medium");
    fireEvent.keyDown(cobalt, { key: "Escape" });
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  test("the details render into <body> on the solid popover surface, placed in the window", () => {
    // A panel that clips what overflows it, like the Layers island.
    const { container } = render(
      <div style={{ overflow: "hidden", width: 120 }}>
        <ActorBadge actor={amberFalcon} />
      </div>,
    );
    fireEvent.mouseEnter(badgeOf(amberFalcon.id));
    const tip = screen.getByRole("tooltip");
    expect(container.contains(tip)).toBe(false);
    expect(tip.parentElement).toBe(document.body);
    expect(tip.className).toContain("bg-popover");
    expect(tip.style.position).toBe("fixed");
    expect(tip.style.visibility).not.toBe("hidden");
  });

  test("a person shows a name and a circle with no client mark", () => {
    render(<ActorBadge actor={mayaChen} size="full" />);
    const maya = badgeOf(mayaChen.id);
    expect(maya.textContent).toContain("Maya Chen");
    expect(maya.querySelector("[data-client-kind]")).toBeNull();
    expect(
      maya
        .querySelector("[data-avatar-shape]")
        ?.getAttribute("data-avatar-shape"),
    ).toBe("circle");
  });

  test("an unreported reasoning effort says so", () => {
    const agent = amberFalcon.agent;
    if (agent === undefined) {
      throw new Error("fixture agent missing");
    }
    render(
      <ActorBadge
        actor={{
          ...amberFalcon,
          agent: { ...agent, reasoningEffort: "unknown" },
        }}
      />,
    );
    fireEvent.mouseEnter(badgeOf(amberFalcon.id));
    expect(screen.getByRole("tooltip").textContent).toContain("Not reported");
  });
});

describe("ClientMark", () => {
  test("every client kind has a glyph and its label", () => {
    for (const kind of ClientKindSchema.options) {
      const { container, unmount } = render(<ClientMark kind={kind} />);
      const mark = container.querySelector(`[data-client-kind="${kind}"]`);
      expect(mark).not.toBeNull();
      expect(mark?.querySelector("svg path, svg rect")).not.toBeNull();
      expect(mark?.textContent).toBe(clientKindLabel(kind));
      unmount();
    }
  });
});
