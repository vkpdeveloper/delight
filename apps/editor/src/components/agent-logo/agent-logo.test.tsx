import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AgentLogo } from "./agent-logo";
import { AGENT_BRANDS } from "./brands";

describe("AgentLogo", () => {
  it("draws every brand as a tile and as a mark", () => {
    for (const brand of AGENT_BRANDS) {
      for (const variant of ["tile", "mark"] as const) {
        const { container, unmount } = render(
          <AgentLogo brand={brand} variant={variant} />,
        );
        const svg = container.querySelector("svg");
        expect(svg?.getAttribute("data-agent-brand")).toBe(brand);
        expect(svg?.querySelectorAll("path").length).toBeGreaterThan(0);
        unmount();
      }
    }
  });

  it("is decoration unless it is given a label", () => {
    const { container, rerender } = render(<AgentLogo brand="codex" />);
    expect(container.querySelector("svg")?.getAttribute("aria-hidden")).toBe(
      "true",
    );
    rerender(<AgentLogo brand="codex" label="Codex" />);
    const svg = container.querySelector("svg");
    expect(svg?.getAttribute("role")).toBe("img");
    expect(svg?.getAttribute("aria-label")).toBe("Codex");
  });

  it("keeps gradient ids apart when a logo shows twice", () => {
    const { container } = render(
      <>
        <AgentLogo brand="gemini" />
        <AgentLogo brand="gemini" />
      </>,
    );
    const ids = [...container.querySelectorAll("linearGradient")].map(
      (node) => node.id,
    );
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[A-Za-z0-9_-]+$/);
  });
});
