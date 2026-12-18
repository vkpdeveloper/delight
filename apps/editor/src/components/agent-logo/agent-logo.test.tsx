import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AGENT_LOGO_NAMES, AgentLogo } from "./agent-logo";

describe("AgentLogo", () => {
  it("draws every mark alone and as a tile, hidden from assistive tech", () => {
    for (const name of AGENT_LOGO_NAMES) {
      for (const variant of ["mark", "tile"] as const) {
        const { container, unmount } = render(
          <AgentLogo name={name} variant={variant} />,
        );
        const logo = container.querySelector(`[data-agent-logo="${name}"]`);
        expect(logo, name).not.toBeNull();
        expect(logo?.getAttribute("aria-hidden")).toBe("true");
        expect(logo?.querySelectorAll("path").length, name).toBeGreaterThan(0);
        unmount();
      }
    }
  });

  it("draws one-color marks in the text color", () => {
    const { container } = render(
      <AgentLogo name="cursor" className="size-6" />,
    );
    const logo = container.querySelector<SVGElement>("[data-agent-logo]");
    expect(logo?.getAttribute("class")).toContain("size-6");
    expect(logo?.querySelector("[fill]")?.getAttribute("fill")).toBe(
      "currentColor",
    );
  });

  it("keeps the colors of marks that have them", () => {
    const { container } = render(<AgentLogo name="claudeCode" />);
    expect(
      container.querySelector("[data-agent-logo] [fill]")?.getAttribute("fill"),
    ).toBe("#d97757");
    const codex = render(<AgentLogo name="codex" />).container;
    expect(
      codex.querySelector("[data-agent-logo] g[fill]")?.getAttribute("fill"),
    ).toMatch(/^url\(#/);
  });

  it("draws a tile on the tool's own background", () => {
    const { container } = render(
      <AgentLogo name="claudeCode" variant="tile" />,
    );
    expect(
      container.querySelector("[data-agent-logo] rect")?.getAttribute("fill"),
    ).toBe("#1f1e1d");
  });

  it("is decoration unless it is given a label", () => {
    const { container, rerender } = render(<AgentLogo name="codex" />);
    expect(container.querySelector("svg")?.getAttribute("aria-hidden")).toBe(
      "true",
    );
    rerender(<AgentLogo name="codex" label="Codex" />);
    const svg = container.querySelector("svg");
    expect(svg?.getAttribute("role")).toBe("img");
    expect(svg?.getAttribute("aria-label")).toBe("Codex");
  });

  it("keeps gradient ids apart when a logo shows twice", () => {
    const { container } = render(
      <>
        <AgentLogo name="gemini" variant="tile" />
        <AgentLogo name="gemini" />
      </>,
    );
    const ids = [...container.querySelectorAll("linearGradient")].map(
      (node) => node.id,
    );
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[A-Za-z0-9_-]+$/);
  });
});
