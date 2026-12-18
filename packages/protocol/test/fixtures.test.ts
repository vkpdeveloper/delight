// Parses every golden fixture in crates/protocol/fixtures with the zod
// schemas. A fixture is exactly what the Rust runtime sends, so each value
// must parse and come back unchanged; this keeps the TypeScript mirror in
// step with the Rust contracts.

import * as fs from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { ZodType } from "zod";
import * as protocol from "../src/index";

const FIXTURES_DIR = fileURLToPath(
  new URL("../../../crates/protocol/fixtures/", import.meta.url),
);

/** The schema for each Rust type name a fixture may use. */
const SCHEMAS = new Map<string, ZodType>([
  ["Actor", protocol.ActorSchema],
  ["AgentDeclaration", protocol.AgentDeclarationSchema],
  ["Project", protocol.ProjectSchema],
  ["Artboard", protocol.ArtboardSchema],
  ["Node", protocol.NodeSchema],
  ["VariableCollection", protocol.VariableCollectionSchema],
  ["Variable", protocol.VariableSchema],
  ["ComponentDefinition", protocol.ComponentDefinitionSchema],
  ["Asset", protocol.AssetSchema],
  ["Library", protocol.LibrarySchema],
  ["WriteRequest", protocol.WriteRequestSchema],
  ["WriteResult", protocol.WriteResultSchema],
  ["ProtocolError", protocol.ProtocolErrorSchema],
  ["Issue", protocol.IssueSchema],
  ["Policy", protocol.PolicySchema],
  ["HistoryEntry", protocol.HistoryEntrySchema],
  ["Checkpoint", protocol.CheckpointSchema],
  ["DesignLink", protocol.DesignLinkSchema],
  ["ClientMessage", protocol.ClientMessageSchema],
  ["ServerMessage", protocol.ServerMessageSchema],
  ["PresenceState", protocol.PresenceStateSchema],
  ["ContextInput", protocol.ContextInputSchema],
  ["ContextOutput", protocol.ContextOutputSchema],
  ["ReadOutput", protocol.ReadOutputSchema],
  ["InspectOutput", protocol.InspectOutputSchema],
  ["LintInput", protocol.LintInputSchema],
  ["ExportOutput", protocol.ExportOutputSchema],
]);

interface TypedFixture {
  type: string;
  value: unknown;
}

function readFixture(name: string): unknown {
  const text = fs.readFileSync(`${FIXTURES_DIR}${name}`, "utf8");
  return JSON.parse(text);
}

function isTypedFixture(fixture: unknown): fixture is TypedFixture {
  if (typeof fixture !== "object" || fixture === null) {
    return false;
  }
  return "type" in fixture && typeof fixture.type === "string";
}

function fixtureNames(): string[] {
  const entries = fs.readdirSync(FIXTURES_DIR);
  return entries.filter((entry) => entry.endsWith(".json"));
}

const names = fixtureNames();

describe("golden fixtures", () => {
  it("exist", () => {
    expect(names.length).toBeGreaterThan(0);
  });

  for (const name of names) {
    it(name, () => {
      const fixture = readFixture(name);
      if (name === "properties.json") {
        expect(fixture).toEqual(protocol.PROPERTIES);
        return;
      }
      if (!isTypedFixture(fixture)) {
        throw new Error(`${name}: no string \`type\` field`);
      }
      const schema = SCHEMAS.get(fixture.type);
      if (schema === undefined) {
        throw new Error(`${name}: unknown type ${fixture.type}`);
      }
      expect(schema.parse(fixture.value)).toEqual(fixture.value);
    });
  }
});

describe("agent identity", () => {
  it("refuses a mutating call before the agent declares itself", () => {
    const fixture = readFixture("error-agent-identity-required.json");
    expect(isTypedFixture(fixture)).toBe(true);
    const expected = isTypedFixture(fixture) ? fixture.value : undefined;
    const write = { projectId: "prj_0193f2a4c1d27b3e", ops: [] };
    const error = protocol.checkAgentIdentity("write", write, undefined);
    expect(error).toEqual(expected);
  });

  it("only checks calls that can change the project", () => {
    const deletePage = { op: "deletePage", pageId: "pg_0193f2a4c1d27b3e" };
    const refused: [string, unknown][] = [
      ["canvas", { ops: [deletePage] }],
      ["tokens", { action: "apply" }],
      ["components", { action: "apply" }],
      ["assets", { action: "upload" }],
      ["lint", { action: "applyFix" }],
      ["history", { action: "undo" }],
      ["checkpoint", { action: "restore" }],
    ];
    for (const [tool, args] of refused) {
      expect(protocol.callMutates(tool, args)).toBe(true);
    }
    const allowed: [string, unknown][] = [
      ["context", {}],
      ["project", { action: "create" }],
      ["read", {}],
      ["canvas", { ops: [] }],
      ["tokens", { action: "list" }],
      ["lint", { action: "run" }],
      ["history", { action: "list" }],
      ["checkpoint", { action: "compare" }],
      ["export", { kind: "react" }],
    ];
    for (const [tool, args] of allowed) {
      const error = protocol.checkAgentIdentity(tool, args, undefined);
      expect(error).toBeUndefined();
    }
    const agent: protocol.AgentInfo = {
      sessionId: "ses_0193f2a4c1d27b3e",
      client: { name: "codex-mcp-client", version: "1.0.0" },
      clientKind: "codex",
      model: "gpt-6.3-astra",
      reasoningEffort: "high",
    };
    expect(protocol.checkAgentIdentity("write", {}, agent)).toBeUndefined();
  });
});
