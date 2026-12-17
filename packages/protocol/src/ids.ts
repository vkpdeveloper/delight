// Mirrors crates/protocol/src/ids.rs: typed identifiers.
//
// Every stored entity has an opaque string ID made of a type prefix, an
// underscore and 8 to 64 ASCII letters or digits, for example
// `n_0193f2a4c1d27b3e9a5f6c7d8e9f0a1b`. IDs never change for the life of the
// entity. Clients may choose IDs for new entities (the editor does, for
// optimistic inserts); the runtime rejects an ID that is malformed or
// already used.

import { z } from "zod";

/** Version of the `.delight` file format these contracts describe. */
export const FORMAT_VERSION = 1;

/** A non-negative integer below 2^53. */
export const UintSchema = z.number().int().nonnegative();
export type Uint = z.infer<typeof UintSchema>;

/** A document or library revision. */
export const RevisionSchema = UintSchema;
export type Revision = z.infer<typeof RevisionSchema>;

/** The project generation. Advances when a checkpoint is restored. */
export const GenerationSchema = UintSchema;
export type Generation = z.infer<typeof GenerationSchema>;

/** The prefix of every ID type. */
export const ID_PREFIXES = {
  project: "prj",
  page: "pg",
  artboard: "ab",
  node: "n",
  component: "cmp",
  collection: "col",
  mode: "mode",
  variable: "var",
  asset: "ast",
  checkpoint: "cp",
  issue: "iss",
  exception: "exc",
  actor: "act",
  agentSession: "ses",
  subscription: "sub",
} as const;

const ID_BODY = /^[A-Za-z0-9]{8,64}$/;

/** Whether `value` is `prefix` + `_` + 8 to 64 ASCII letters or digits. */
export function isValidId(prefix: string, value: string): boolean {
  if (!value.startsWith(`${prefix}_`)) {
    return false;
  }
  return ID_BODY.test(value.slice(prefix.length + 1));
}

/**
 * Makes a new random, time-ordered ID body: a UUID v7 as 32 lowercase hex
 * characters, like the runtime's.
 */
export function newIdBody(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let ms = Date.now();
  for (let index = 5; index >= 0; index -= 1) {
    bytes[index] = ms % 256;
    ms = Math.floor(ms / 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x70;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  let hex = "";
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
}

function idSchema(prefix: string) {
  return z.string().regex(new RegExp(`^${prefix}_[A-Za-z0-9]{8,64}$`));
}

/** A project, which is one `.delight` file. */
export const ProjectIdSchema = idSchema(ID_PREFIXES.project);
export type ProjectId = z.infer<typeof ProjectIdSchema>;

/** A page: a named canvas inside a project. */
export const PageIdSchema = idSchema(ID_PREFIXES.page);
export type PageId = z.infer<typeof PageIdSchema>;

/** An artboard: a bounded design on a page. */
export const ArtboardIdSchema = idSchema(ID_PREFIXES.artboard);
export type ArtboardId = z.infer<typeof ArtboardIdSchema>;

/** A layer inside an artboard. */
export const NodeIdSchema = idSchema(ID_PREFIXES.node);
export type NodeId = z.infer<typeof NodeIdSchema>;

/** A component definition in the project library. */
export const ComponentIdSchema = idSchema(ID_PREFIXES.component);
export type ComponentId = z.infer<typeof ComponentIdSchema>;

/** A collection of variables that share a set of modes. */
export const CollectionIdSchema = idSchema(ID_PREFIXES.collection);
export type CollectionId = z.infer<typeof CollectionIdSchema>;

/** A mode of a collection, such as Light, Dark or Compact. */
export const ModeIdSchema = idSchema(ID_PREFIXES.mode);
export type ModeId = z.infer<typeof ModeIdSchema>;

/** A variable (primitive, semantic or component token). */
export const VariableIdSchema = idSchema(ID_PREFIXES.variable);
export type VariableId = z.infer<typeof VariableIdSchema>;

/** An image or font stored in the project. */
export const AssetIdSchema = idSchema(ID_PREFIXES.asset);
export type AssetId = z.infer<typeof AssetIdSchema>;

/** A named or automatic checkpoint. */
export const CheckpointIdSchema = idSchema(ID_PREFIXES.checkpoint);
export type CheckpointId = z.infer<typeof CheckpointIdSchema>;

/** A finding in the issue list. */
export const IssueIdSchema = idSchema(ID_PREFIXES.issue);
export type IssueId = z.infer<typeof IssueIdSchema>;

/** A recorded exception to a rule. */
export const ExceptionIdSchema = idSchema(ID_PREFIXES.exception);
export type ExceptionId = z.infer<typeof ExceptionIdSchema>;

/** A person, agent or system process that changes a project. */
export const ActorIdSchema = idSchema(ID_PREFIXES.actor);
export type ActorId = z.infer<typeof ActorIdSchema>;

/** One agent connection (one MCP session). */
export const AgentSessionIdSchema = idSchema(ID_PREFIXES.agentSession);
export type AgentSessionId = z.infer<typeof AgentSessionIdSchema>;

/** A live sync subscription. */
export const SubscriptionIdSchema = idSchema(ID_PREFIXES.subscription);
export type SubscriptionId = z.infer<typeof SubscriptionIdSchema>;

export function newProjectId(): ProjectId {
  return `${ID_PREFIXES.project}_${newIdBody()}`;
}

export function newPageId(): PageId {
  return `${ID_PREFIXES.page}_${newIdBody()}`;
}

export function newArtboardId(): ArtboardId {
  return `${ID_PREFIXES.artboard}_${newIdBody()}`;
}

export function newNodeId(): NodeId {
  return `${ID_PREFIXES.node}_${newIdBody()}`;
}

export function newComponentId(): ComponentId {
  return `${ID_PREFIXES.component}_${newIdBody()}`;
}

export function newCollectionId(): CollectionId {
  return `${ID_PREFIXES.collection}_${newIdBody()}`;
}

export function newModeId(): ModeId {
  return `${ID_PREFIXES.mode}_${newIdBody()}`;
}

export function newVariableId(): VariableId {
  return `${ID_PREFIXES.variable}_${newIdBody()}`;
}

export function newAssetId(): AssetId {
  return `${ID_PREFIXES.asset}_${newIdBody()}`;
}

export function newCheckpointId(): CheckpointId {
  return `${ID_PREFIXES.checkpoint}_${newIdBody()}`;
}

export function newIssueId(): IssueId {
  return `${ID_PREFIXES.issue}_${newIdBody()}`;
}

export function newExceptionId(): ExceptionId {
  return `${ID_PREFIXES.exception}_${newIdBody()}`;
}

export function newActorId(): ActorId {
  return `${ID_PREFIXES.actor}_${newIdBody()}`;
}

export function newAgentSessionId(): AgentSessionId {
  return `${ID_PREFIXES.agentSession}_${newIdBody()}`;
}

export function newSubscriptionId(): SubscriptionId {
  return `${ID_PREFIXES.subscription}_${newIdBody()}`;
}

/** Longest operation ID. */
export const MAX_OPERATION_ID_LEN = 128;

const OPERATION_ID = /^[A-Za-z0-9._:-]{1,128}$/;

/**
 * A client-chosen idempotency key for one write batch: 1 to 128 characters
 * from `A-Z a-z 0-9 . _ : -`. Retrying a batch with the same operation ID and
 * the same content returns the original result once; reusing it with
 * different content is rejected with `operation_id_reused`.
 */
export const OperationIdSchema = z.string().regex(OPERATION_ID);
export type OperationId = z.infer<typeof OperationIdSchema>;

/** Whether an operation ID is well formed. */
export function isValidOperationId(value: string): boolean {
  return OPERATION_ID.test(value);
}

/** Makes a new random operation ID. */
export function newOperationId(): OperationId {
  return `op_${newIdBody()}`;
}
