import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";
import type { Collaborator } from "@/data/model";
import { Avatar, describeAgent, describeModel } from "./agent-identity";

afterEach(() => {
  cleanup();
});

const codex: Collaborator = {
  id: "agent-amber",
  kind: "agent",
  name: "Amber Falcon",
  client: "Codex",
  brand: "codex",
  model: "gpt-6.3-astra",
  colorSlot: 1,
  state: "writing",
};

describe("describeModel and describeAgent", () => {
  test("name the tool and model as a person would, never the effort", () => {
    expect(describeModel(codex)).toBe("GPT-6.3 Astra");
    expect(describeAgent(codex)).toBe("Codex · GPT-6.3 Astra");
    expect(
      describeAgent({
        ...codex,
        model: "claude-opus-5-5",
        client: "Claude Code",
      }),
    ).toBe("Claude Code · Claude Opus 5.5");
  });

  test("leave out what an agent didn't report, and say nothing for people", () => {
    expect(describeAgent({ ...codex, model: undefined })).toBe("Codex");
    expect(describeAgent({ ...codex, model: "unknown" })).toBe("Codex");
    expect(
      describeAgent({ id: "you", kind: "person", name: "You" }),
    ).toBeNull();
  });
});

describe("Avatar", () => {
  test("an agent shows its tool's logo instead of initials", () => {
    const { container } = render(<Avatar collaborator={codex} />);
    const avatar = container.firstElementChild as HTMLElement;
    expect(avatar.dataset.agentBrand).toBe("codex");
    expect(avatar.dataset.initials).toBeUndefined();
    expect(
      avatar.querySelector('svg[data-agent-brand="codex"]'),
    ).not.toBeNull();
    expect(avatar.textContent).toBe("Amber Falcon");
  });

  test("an agent from a tool Delight doesn't know keeps its initials", () => {
    const { container } = render(
      <Avatar collaborator={{ ...codex, name: "T3 Code", brand: "other" }} />,
    );
    const avatar = container.firstElementChild as HTMLElement;
    expect(avatar.dataset.initials).toBe("TC");
    expect(avatar.querySelector("svg")).toBeNull();
  });
});
