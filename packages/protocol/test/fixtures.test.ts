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
