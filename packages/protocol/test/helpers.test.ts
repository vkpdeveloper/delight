// Checks the helpers that mirror Rust behavior: ID rules, agent names and
// colors, client kinds, property keys, design links and the tool list.

import { describe, expect, it } from "vitest";
import * as protocol from "../src/index";

/** A UUID v7 as 32 lowercase hex characters. */
const UUID_V7_BODY = /^[0-9a-f]{12}7[0-9a-f]{3}[89ab][0-9a-f]{15}$/;

const ID = "0193f2a4c1d27b3e";

describe("ids", () => {
  it("accepts well-formed IDs and rejects malformed ones", () => {
    expect(protocol.isValidId("n", `n_${ID}`)).toBe(true);
    expect(protocol.isValidId("n", "n_short")).toBe(false);
    expect(protocol.isValidId("n", `ab_${ID}`)).toBe(false);
    expect(protocol.isValidId("n", "n_0193f2a4-c1d27b3e")).toBe(false);
    expect(protocol.isValidId("n", `n_${"a".repeat(65)}`)).toBe(false);
    const artboard = protocol.ArtboardIdSchema.safeParse(`ab_${ID}`);
    expect(artboard.success).toBe(true);
    const wrongPrefix = protocol.ArtboardIdSchema.safeParse(`n_${ID}`);
    expect(wrongPrefix.success).toBe(false);
  });

  it("generates time-ordered IDs that validate", () => {
    const id = protocol.newNodeId();
    expect(protocol.NodeIdSchema.safeParse(id).success).toBe(true);
    expect(id.slice(2)).toMatch(UUID_V7_BODY);
    expect(protocol.newProjectId()).not.toBe(protocol.newProjectId());
    const operationId = protocol.newOperationId();
    expect(operationId.startsWith("op_")).toBe(true);
    expect(protocol.isValidOperationId(operationId)).toBe(true);
  });

  it("checks operation IDs", () => {
    expect(protocol.isValidOperationId("op_1.2:3-x")).toBe(true);
    expect(protocol.isValidOperationId("a".repeat(128))).toBe(true);
    expect(protocol.isValidOperationId("a".repeat(129))).toBe(false);
    expect(protocol.isValidOperationId("")).toBe(false);
    expect(protocol.isValidOperationId("has space")).toBe(false);
  });
});

describe("agent names and colors", () => {
  it("match the runtime's for the same seed", () => {
    expect(protocol.agentDisplayName(0)).toBe("Amber Falcon");
    expect(protocol.agentDisplayName(17)).toBe("Brisk Fox");
    expect(protocol.agentDisplayName(255)).toBe("Velvet Zebra");
    expect(protocol.agentColor(0)).toBe("#e5484d");
    expect(protocol.agentColor(13)).toBe("#f76b15");
  });

  it("are deterministic two-word names", () => {
    for (let seed = 0; seed < 300; seed += 1) {
      const name = protocol.agentDisplayName(seed);
      expect(protocol.isTwoWordName(name)).toBe(true);
      expect(protocol.agentDisplayName(seed)).toBe(name);
      expect(protocol.AGENT_COLORS).toContain(protocol.agentColor(seed));
    }
  });

  it("checks two-word names", () => {
    expect(protocol.isTwoWordName("Amber Fox")).toBe(true);
    expect(protocol.isTwoWordName("amber fox")).toBe(false);
    expect(protocol.isTwoWordName("Amber")).toBe(false);
    expect(protocol.isTwoWordName("Amber Fox Two")).toBe(false);
    expect(protocol.isTwoWordName("Amber  Fox")).toBe(false);
  });
});

describe("client kinds", () => {
  const cases = [
    ["Codex", "codex"],
    ["codex-mcp-client", "codex"],
    ["claude-code", "claudeCode"],
    ["Claude Desktop", "claude"],
    ["Cursor", "cursor"],
    ["some-new-agent", "other"],
  ] as const;

  for (const [name, kind] of cases) {
    it(`guesses ${kind} from ${name}`, () => {
      expect(protocol.clientKindFromClientName(name)).toBe(kind);
    });
  }

  it("labels each kind", () => {
    expect(protocol.clientKindLabel("claudeCode")).toBe("Claude Code");
    expect(protocol.clientKindLabel("codex")).toBe("Codex");
  });
});

describe("agent declarations", () => {
  it("require the model and reasoning effort", () => {
    const missingEffort = protocol.AgentDeclarationSchema.safeParse({
      model: "gpt-6.3-astra",
    });
    expect(missingEffort.success).toBe(false);
    const declared = protocol.AgentDeclarationSchema.safeParse({
      model: "gpt-6.3-astra",
      reasoningEffort: "high",
    });
    expect(declared.success).toBe(true);
  });
});

describe("property keys", () => {
  it("allow breakpoints only on responsive keys", () => {
    expect(protocol.isValidPropKey("gap")).toBe(true);
    expect(protocol.isValidPropKey("md:gap")).toBe(true);
    expect(protocol.isValidPropKey("md:rotation")).toBe(false);
    expect(protocol.isValidPropKey("3xl:gap")).toBe(false);
    expect(protocol.isValidPropKey("notAProperty")).toBe(false);
  });
});

describe("design links", () => {
  const link: protocol.DesignLink = {
    projectId: `prj_${ID}`,
    pageId: `pg_${ID}`,
    artboardId: `ab_${ID}`,
    nodeIds: [`n_${ID}`, "n_0193f2a4c1d27b3f"],
  };
  const path = [
    `/p/prj_${ID}`,
    `?page=pg_${ID}`,
    `&artboard=ab_${ID}`,
    `&node=n_${ID},n_0193f2a4c1d27b3f`,
  ].join("");

  it("round trips through a path", () => {
    expect(protocol.designLinkToPath(link)).toBe(path);
    expect(protocol.parseDesignLink(path)).toEqual(link);
  });

  it("parses full URLs and rejects malformed links", () => {
    const url = `http://127.0.0.1:7410${path}`;
    expect(protocol.parseDesignLink(url)).toEqual(link);
    expect(protocol.parseDesignLink("/p/nope")).toBeUndefined();
    expect(protocol.parseDesignLink(`/p/prj_${ID}?node=`)).toBeUndefined();
    const projectOnly = protocol.designLinkForProject(`prj_${ID}`);
    expect(protocol.designLinkToPath(projectOnly)).toBe(`/p/prj_${ID}`);
  });
});

describe("tools and errors", () => {
  it("list the 15 tools with schemas", () => {
    expect(protocol.TOOL_NAMES).toHaveLength(15);
    for (const name of protocol.TOOL_NAMES) {
      expect(protocol.TOOL_SCHEMAS[name].input).toBeDefined();
      expect(protocol.TOOL_SCHEMAS[name].output).toBeDefined();
    }
  });

  it("scope ops and flag retryable errors", () => {
    expect(protocol.opScope({ op: "deleteNodes" })).toBe("artboard");
    expect(protocol.isRetryable("rate_limited")).toBe(true);
    expect(protocol.isRetryable("stale_revision")).toBe(false);
  });
});
