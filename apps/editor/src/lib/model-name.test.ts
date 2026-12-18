import { describe, expect, it } from "vitest";
import { readableModelName } from "./model-name";

describe("readableModelName", () => {
  it.each([
    ["claude-opus-5-5", "Claude Opus 5.5"],
    ["claude-opus-5-5[1m]", "Claude Opus 5.5"],
    ["claude-fable-5-2", "Claude Fable 5.2"],
    ["claude-sonnet-4-5-20250929", "Claude Sonnet 4.5"],
    ["claude-3-5-sonnet-latest", "Claude 3.5 Sonnet"],
    ["claude-3-7-sonnet-20250219", "Claude 3.7 Sonnet"],
    ["claude-haiku-4-5", "Claude Haiku 4.5"],
    ["claude-opus-4-1@20250805", "Claude Opus 4.1"],
    ["us.anthropic.claude-sonnet-4-5-20250929-v1:0", "Claude Sonnet 4.5"],
    ["anthropic/claude-sonnet-4.5", "Claude Sonnet 4.5"],
    ["gpt-6.3-astra", "GPT-6.3 Astra"],
    ["gpt-5-codex", "GPT-5 Codex"],
    ["gpt-5.1-codex-max", "GPT-5.1 Codex Max"],
    ["gpt-4o", "GPT-4o"],
    ["gpt-4o-2024-08-06", "GPT-4o"],
    ["gpt-4.1-mini", "GPT-4.1 mini"],
    ["gpt-oss-120b", "GPT-OSS 120B"],
    ["o3", "o3"],
    ["o4-mini-2025-04-16", "o4-mini"],
    ["gemini-2.5-pro", "Gemini 2.5 Pro"],
    ["gemini-2.5-flash-preview-05-20", "Gemini 2.5 Flash Preview"],
    ["gemini-3-pro-preview", "Gemini 3 Pro Preview"],
    ["grok-code-fast-1", "Grok Code Fast 1"],
    ["deepseek-v3.1", "DeepSeek V3.1"],
    ["deepseek-r1-0528", "DeepSeek R1"],
    ["kimi-k2-thinking", "Kimi K2 Thinking"],
    ["qwen3-coder-480b-a35b-instruct", "Qwen3 Coder 480B A35B Instruct"],
    ["glm-4.6", "GLM-4.6"],
    ["minimax-m2", "MiniMax M2"],
    ["llama-3.3-70b", "Llama 3.3 70B"],
    ["mistral-medium-latest", "Mistral Medium"],
    ["composer-1", "Composer 1"],
    ["auto", "Auto"],
  ])("%s reads as %s", (id, name) => {
    expect(readableModelName(id)).toBe(name);
  });

  it("drops a reasoning effort folded into the ID", () => {
    expect(readableModelName("gpt-5-high")).toBe("GPT-5");
    expect(readableModelName("gpt-5.1-codex-max-xhigh")).toBe(
      "GPT-5.1 Codex Max",
    );
    expect(readableModelName("o3-high")).toBe("o3");
    expect(readableModelName("GPT-6.3 Astra · high effort")).toBe(
      "GPT-6.3 Astra",
    );
    expect(readableModelName("GPT-5 (high)")).toBe("GPT-5");
    expect(readableModelName("claude-opus-5-5 (high)")).toBe("Claude Opus 5.5");
    expect(readableModelName("gpt-5-2025-08-07-high")).toBe("GPT-5");
    expect(readableModelName("gpt-5-2025-08-07")).toBe("GPT-5");
    expect(readableModelName("o3-2025-04-16-high")).toBe("o3");
  });

  it("doesn't read names inherited from Object", () => {
    expect(readableModelName("constructor")).toBe("Constructor");
    expect(readableModelName("toString")).toBe("ToString");
  });

  it("keeps a name that already reads as one", () => {
    expect(readableModelName("GPT-6.3 Astra")).toBe("GPT-6.3 Astra");
    expect(readableModelName("  Claude Opus 5.5 ")).toBe("Claude Opus 5.5");
    expect(readableModelName("Mistral Medium")).toBe("Mistral Medium");
  });

  it("has no name when the agent didn't give one", () => {
    expect(readableModelName("")).toBeNull();
    expect(readableModelName("unknown")).toBeNull();
    expect(readableModelName(undefined)).toBeNull();
  });
});
