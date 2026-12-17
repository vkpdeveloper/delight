// Mirrors crates/protocol/src/sync.rs: the live sync protocol between the
// runtime and the editor.
//
// One WebSocket per editor tab at `/ws`. Messages are JSON text frames, one
// message per frame, tagged by `type`. The client says hello, subscribes to
// what it shows and gets a full snapshot per subscription. Every committed
// write produces a patch per affected subscription, with a `seq` that
// increases by one; a client that sees a gap, or gets `resyncRequired`, asks
// for a fresh snapshot with `resync`. Patch changes are whole-record upserts
// and removals, so applying one twice is harmless. A restore sends
// `generationChanged`; the client drops pending writes made against the old
// generation and resubscribes.

import { z } from "zod";
import { ActorSchema } from "./actor";
import { ProtocolErrorSchema } from "./error";
import {
  ActorIdSchema,
  ArtboardIdSchema,
  CheckpointIdSchema,
  GenerationSchema,
  NodeIdSchema,
  OperationIdSchema,
  PageIdSchema,
  ProjectIdSchema,
  RevisionSchema,
  SubscriptionIdSchema,
  UintSchema,
} from "./ids";
import { IssueSchema } from "./issues";
import {
  AssetSchema,
  ComponentDefinitionSchema,
  LibrarySchema,
  VariableCollectionSchema,
  VariableSchema,
} from "./library";
import { ArtboardSchema, NodeSchema, PageSchema, ProjectSchema } from "./model";
import { PolicyExceptionSchema, PolicySchema } from "./policy";
import { WriteRequestSchema, WriteResultSchema } from "./write";

/** Version of this protocol. Bumped on any incompatible change. */
export const PROTOCOL_VERSION = 1;

// Subscriptions.

export const ProjectScopeSchema = z.object({
  projectId: ProjectIdSchema,
});
export type ProjectScope = z.infer<typeof ProjectScopeSchema>;

export const ArtboardScopeSchema = z.object({
  projectId: ProjectIdSchema,
  artboardId: ArtboardIdSchema,
});
export type ArtboardScope = z.infer<typeof ArtboardScopeSchema>;

export const IssuesScopeSchema = z.object({
  projectId: ProjectIdSchema,
  artboardId: ArtboardIdSchema.optional(),
});
export type IssuesScope = z.infer<typeof IssuesScopeSchema>;

/** Something a client can watch, tagged by `kind`. */
export const SubscriptionSchema = z.discriminatedUnion("kind", [
  ProjectScopeSchema.extend({ kind: z.literal("outline") }),
  ProjectScopeSchema.extend({ kind: z.literal("library") }),
  ArtboardScopeSchema.extend({ kind: z.literal("artboard") }),
  ProjectScopeSchema.extend({ kind: z.literal("presence") }),
  IssuesScopeSchema.extend({ kind: z.literal("issues") }),
]);
export type Subscription = z.infer<typeof SubscriptionSchema>;

// Presence.

export const CursorPointSchema = z.object({
  artboardId: ArtboardIdSchema,
  x: z.number(),
  y: z.number(),
});
export type CursorPoint = z.infer<typeof CursorPointSchema>;

export const CursorNodeSchema = z.object({
  artboardId: ArtboardIdSchema,
  nodeId: NodeIdSchema,
});
export type CursorNode = z.infer<typeof CursorNodeSchema>;

/** Where an actor's cursor is, tagged by `kind`. */
export const CursorTargetSchema = z.discriminatedUnion("kind", [
  CursorPointSchema.extend({ kind: z.literal("point") }),
  CursorNodeSchema.extend({ kind: z.literal("node") }),
]);
export type CursorTarget = z.infer<typeof CursorTargetSchema>;

export const ActivitySchema = z.enum([
  "idle",
  "reading",
  "writing",
  "inspecting",
  "reviewing",
]);
export type Activity = z.infer<typeof ActivitySchema>;

/** What a person's client reports. A person's viewport is never shared. */
export const PresenceUpdateSchema = z.object({
  pageId: PageIdSchema.optional(),
  artboardId: ArtboardIdSchema.optional(),
  cursor: CursorTargetSchema.optional(),
  selection: z.array(NodeIdSchema).default([]),
  following: ActorIdSchema.optional(),
});
export type PresenceUpdate = z.infer<typeof PresenceUpdateSchema>;

/** One actor's live presence. Expires on disconnect and is never saved. */
export const PresenceStateSchema = z.object({
  actor: ActorSchema,
  pageId: PageIdSchema.optional(),
  artboardId: ArtboardIdSchema.optional(),
  cursor: CursorTargetSchema.optional(),
  selection: z.array(NodeIdSchema).default([]),
  activity: ActivitySchema,
  /** The label of the actor's latest write, shown under an agent's name. */
  label: z.string().optional(),
  following: ActorIdSchema.optional(),
  updatedAt: z.string(),
});
export type PresenceState = z.infer<typeof PresenceStateSchema>;

// Snapshots.

export const OutlineSnapshotSchema = z.object({
  project: ProjectSchema,
  pages: z.array(PageSchema),
  artboards: z.array(ArtboardSchema),
});
export type OutlineSnapshot = z.infer<typeof OutlineSnapshotSchema>;

export const LibrarySnapshotSchema = z.object({
  library: LibrarySchema,
  policy: PolicySchema,
  /**
   * Every recorded rule exception. Patches on this subscription keep it
   * current with `exceptionUpserted` and `exceptionRemoved`.
   */
  exceptions: z.array(PolicyExceptionSchema).default([]),
});
export type LibrarySnapshot = z.infer<typeof LibrarySnapshotSchema>;

export const ArtboardSnapshotSchema = z.object({
  artboard: ArtboardSchema,
  nodes: z.array(NodeSchema),
});
export type ArtboardSnapshot = z.infer<typeof ArtboardSnapshotSchema>;

export const PresenceSnapshotSchema = z.object({
  presence: z.array(PresenceStateSchema),
});
export type PresenceSnapshot = z.infer<typeof PresenceSnapshotSchema>;

export const IssuesSnapshotSchema = z.object({
  issues: z.array(IssueSchema),
});
export type IssuesSnapshot = z.infer<typeof IssuesSnapshotSchema>;

/** The full state of a subscription, matching its kind. */
export const SnapshotSchema = z.discriminatedUnion("kind", [
  OutlineSnapshotSchema.extend({ kind: z.literal("outline") }),
  LibrarySnapshotSchema.extend({ kind: z.literal("library") }),
  ArtboardSnapshotSchema.extend({ kind: z.literal("artboard") }),
  PresenceSnapshotSchema.extend({ kind: z.literal("presence") }),
  IssuesSnapshotSchema.extend({ kind: z.literal("issues") }),
]);
export type Snapshot = z.infer<typeof SnapshotSchema>;

// Changes.

export const RemovedSchema = z.object({
  id: z.string(),
});
export type Removed = z.infer<typeof RemovedSchema>;

export const ProjectChangedSchema = z.object({
  project: ProjectSchema,
});
export type ProjectChanged = z.infer<typeof ProjectChangedSchema>;

export const PageChangedSchema = z.object({
  page: PageSchema,
});
export type PageChanged = z.infer<typeof PageChangedSchema>;

export const ArtboardChangedSchema = z.object({
  artboard: ArtboardSchema,
});
export type ArtboardChanged = z.infer<typeof ArtboardChangedSchema>;

export const NodeChangedSchema = z.object({
  node: NodeSchema,
});
export type NodeChanged = z.infer<typeof NodeChangedSchema>;

export const CollectionChangedSchema = z.object({
  collection: VariableCollectionSchema,
});
export type CollectionChanged = z.infer<typeof CollectionChangedSchema>;

export const VariableChangedSchema = z.object({
  variable: VariableSchema,
});
export type VariableChanged = z.infer<typeof VariableChangedSchema>;

export const ComponentChangedSchema = z.object({
  component: ComponentDefinitionSchema,
});
export type ComponentChanged = z.infer<typeof ComponentChangedSchema>;

export const AssetChangedSchema = z.object({
  asset: AssetSchema,
});
export type AssetChanged = z.infer<typeof AssetChangedSchema>;

export const IssueChangedSchema = z.object({
  issue: IssueSchema,
});
export type IssueChanged = z.infer<typeof IssueChangedSchema>;

export const PolicyChangedSchema = z.object({
  policy: PolicySchema,
});
export type PolicyChanged = z.infer<typeof PolicyChangedSchema>;

/**
 * A recorded rule exception, created or changed by `recordException`.
 * Exceptions are library-scoped, so these travel on library subscriptions.
 */
export const ExceptionChangedSchema = z.object({
  exception: PolicyExceptionSchema,
});
export type ExceptionChanged = z.infer<typeof ExceptionChangedSchema>;

/** One change in a patch: a whole-record upsert or a removal by ID. */
export const ChangeSchema = z.discriminatedUnion("type", [
  ProjectChangedSchema.extend({ type: z.literal("projectUpdated") }),
  PageChangedSchema.extend({ type: z.literal("pageUpserted") }),
  RemovedSchema.extend({ type: z.literal("pageRemoved") }),
  ArtboardChangedSchema.extend({ type: z.literal("artboardUpserted") }),
  RemovedSchema.extend({ type: z.literal("artboardRemoved") }),
  NodeChangedSchema.extend({ type: z.literal("nodeUpserted") }),
  RemovedSchema.extend({ type: z.literal("nodeRemoved") }),
  CollectionChangedSchema.extend({ type: z.literal("collectionUpserted") }),
  RemovedSchema.extend({ type: z.literal("collectionRemoved") }),
  VariableChangedSchema.extend({ type: z.literal("variableUpserted") }),
  RemovedSchema.extend({ type: z.literal("variableRemoved") }),
  ComponentChangedSchema.extend({ type: z.literal("componentUpserted") }),
  RemovedSchema.extend({ type: z.literal("componentRemoved") }),
  AssetChangedSchema.extend({ type: z.literal("assetUpserted") }),
  RemovedSchema.extend({ type: z.literal("assetRemoved") }),
  IssueChangedSchema.extend({ type: z.literal("issueUpserted") }),
  RemovedSchema.extend({ type: z.literal("issueRemoved") }),
  PolicyChangedSchema.extend({ type: z.literal("policyUpdated") }),
  ExceptionChangedSchema.extend({ type: z.literal("exceptionUpserted") }),
  /** Removed by `removeException`. `id` is the exception ID. */
  RemovedSchema.extend({ type: z.literal("exceptionRemoved") }),
]);
export type Change = z.infer<typeof ChangeSchema>;

/** The changes one committed write made to one subscription's scope. */
export const PatchSchema = z.object({
  subscriptionId: SubscriptionIdSchema,
  /** Increases by exactly one per patch on this subscription. */
  seq: UintSchema,
  generation: GenerationSchema,
  /** The scope's revision after this patch. */
  revision: RevisionSchema,
  operationId: OperationIdSchema.optional(),
  actorId: ActorIdSchema.optional(),
  /** Where the writer was working, for animating its cursor. */
  cursor: CursorTargetSchema.optional(),
  changes: z.array(ChangeSchema),
});
export type Patch = z.infer<typeof PatchSchema>;

// Client messages.

export const HelloSchema = z.object({
  protocolVersion: UintSchema,
  clientId: z.string(),
});
export type Hello = z.infer<typeof HelloSchema>;

export const SubscribeSchema = z.object({
  requestId: z.string(),
  subscription: SubscriptionSchema,
});
export type Subscribe = z.infer<typeof SubscribeSchema>;

export const UnsubscribeSchema = z.object({
  subscriptionId: SubscriptionIdSchema,
});
export type Unsubscribe = z.infer<typeof UnsubscribeSchema>;

export const WriteSchema = z.object({
  requestId: z.string(),
  request: WriteRequestSchema,
});
export type Write = z.infer<typeof WriteSchema>;

export const SetPresenceSchema = z.object({
  projectId: ProjectIdSchema,
  update: PresenceUpdateSchema,
});
export type SetPresence = z.infer<typeof SetPresenceSchema>;

export const ResyncSchema = z.object({
  subscriptionId: SubscriptionIdSchema,
});
export type Resync = z.infer<typeof ResyncSchema>;

export const PingSchema = z.object({
  t: UintSchema,
});
export type Ping = z.infer<typeof PingSchema>;

/** Editor to runtime. */
export const ClientMessageSchema = z.discriminatedUnion("type", [
  HelloSchema.extend({ type: z.literal("hello") }),
  SubscribeSchema.extend({ type: z.literal("subscribe") }),
  UnsubscribeSchema.extend({ type: z.literal("unsubscribe") }),
  WriteSchema.extend({ type: z.literal("write") }),
  SetPresenceSchema.extend({ type: z.literal("presence") }),
  ResyncSchema.extend({ type: z.literal("resync") }),
  PingSchema.extend({ type: z.literal("ping") }),
]);
export type ClientMessage = z.infer<typeof ClientMessageSchema>;

// Server messages.

export const SyncLimitsSchema = z.object({
  maxMessageBytes: UintSchema,
  maxOpsPerBatch: UintSchema,
  maxQueuedPatches: UintSchema,
  presenceTtlMs: UintSchema,
});
export type SyncLimits = z.infer<typeof SyncLimitsSchema>;

export const WelcomeSchema = z.object({
  protocolVersion: UintSchema,
  sessionId: z.string(),
  actor: ActorSchema,
  serverTime: z.string(),
  limits: SyncLimitsSchema,
});
export type Welcome = z.infer<typeof WelcomeSchema>;

export const SubscribedSchema = z.object({
  requestId: z.string(),
  subscriptionId: SubscriptionIdSchema,
  seq: UintSchema,
  generation: GenerationSchema,
  snapshot: SnapshotSchema,
});
export type Subscribed = z.infer<typeof SubscribedSchema>;

export const WriteAcceptedSchema = z.object({
  requestId: z.string(),
  result: WriteResultSchema,
});
export type WriteAccepted = z.infer<typeof WriteAcceptedSchema>;

export const ErrorMessageSchema = z.object({
  requestId: z.string().optional(),
  error: ProtocolErrorSchema,
});
export type ErrorMessage = z.infer<typeof ErrorMessageSchema>;

export const PresenceUpsertedSchema = z.object({
  projectId: ProjectIdSchema,
  state: PresenceStateSchema,
});
export type PresenceUpserted = z.infer<typeof PresenceUpsertedSchema>;

export const PresenceRemovedSchema = z.object({
  projectId: ProjectIdSchema,
  actorId: ActorIdSchema,
});
export type PresenceRemoved = z.infer<typeof PresenceRemovedSchema>;

export const ResyncReasonSchema = z.enum(["behind", "unpatchable", "reopened"]);
export type ResyncReason = z.infer<typeof ResyncReasonSchema>;

export const ResyncRequiredSchema = z.object({
  subscriptionId: SubscriptionIdSchema,
  reason: ResyncReasonSchema,
});
export type ResyncRequired = z.infer<typeof ResyncRequiredSchema>;

export const GenerationChangedSchema = z.object({
  projectId: ProjectIdSchema,
  generation: GenerationSchema,
  checkpointId: CheckpointIdSchema.optional(),
  actorId: ActorIdSchema,
});
export type GenerationChanged = z.infer<typeof GenerationChangedSchema>;

export const PongSchema = z.object({
  t: UintSchema,
});
export type Pong = z.infer<typeof PongSchema>;

/** Runtime to editor. */
export const ServerMessageSchema = z.discriminatedUnion("type", [
  WelcomeSchema.extend({ type: z.literal("welcome") }),
  SubscribedSchema.extend({ type: z.literal("subscribed") }),
  PatchSchema.extend({ type: z.literal("patch") }),
  WriteAcceptedSchema.extend({ type: z.literal("writeAccepted") }),
  ErrorMessageSchema.extend({ type: z.literal("error") }),
  PresenceUpsertedSchema.extend({ type: z.literal("presenceUpserted") }),
  PresenceRemovedSchema.extend({ type: z.literal("presenceRemoved") }),
  ResyncRequiredSchema.extend({ type: z.literal("resyncRequired") }),
  GenerationChangedSchema.extend({ type: z.literal("generationChanged") }),
  PongSchema.extend({ type: z.literal("pong") }),
]);
export type ServerMessage = z.infer<typeof ServerMessageSchema>;
