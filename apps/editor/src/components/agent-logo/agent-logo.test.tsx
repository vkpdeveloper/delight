import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AGENT_LOGO_NAMES, AgentLogo } from "./agent-logo";

describe("AgentLogo", () => {
  it("draws every mark, hidden from assistive tech", () => {
    for (const name of AGENT_LOGO_NAMES) {
      const { container, unmount } = render(<AgentLogo name={name} />);
      const logo = container.querySelector(`[data-agent-logo="${name}"]`);
      expect(logo, name).not.toBeNull();
      expect(logo?.getAttribute("aria-hidden")).toBe("true");
      const source =
        logo?.getAttribute("src") ?? (logo as HTMLElement).style.maskImage;
      expect(source, name).toMatch(/svg/);
      unmount();
    }
  });

  it("draws one-color marks in the text color", () => {
    const { container } = render(
      <AgentLogo name="cursor" className="size-6" />,
    );
    const logo = container.querySelector<HTMLElement>("[data-agent-logo]");
    expect(logo?.tagName).toBe("SPAN");
    expect(logo?.className).toContain("bg-current");
    expect(logo?.className).toContain("size-6");
    expect(logo?.style.maskImage).toContain("svg");
  });

  it("keeps the colors of marks that have them", () => {
    const { container } = render(<AgentLogo name="claudeCode" />);
    const logo = container.querySelector("[data-agent-logo]");
    expect(logo?.tagName).toBe("IMG");
    expect(logo?.getAttribute("alt")).toBe("");
  });
});
