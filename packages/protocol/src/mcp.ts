// Mirrors crates/protocol/src/mcp.rs: the 15 MCP tools' input and output
// types.
//
// Delight serves one authenticated Streamable HTTP endpoint at `/mcp`. Every
// tool input is a JSON object (never a top-level union); tools with several
// actions take an `action` field. Mutations name the project, carry an
// operation ID and the revisions they were made against, and are stamped with
// the calling agent's actor. The first call is always `context`, which
// requires the agent to declare its model and reasoning effort. Large results
// are paged with `cursor` / `nextCursor`.
//
// The Rust crate also builds tool descriptors with JSON Schemas; here each
// tool's zod schemas are in TOOL_SCHEMAS.

import { z } from "zod";
import { ActorSchema, AgentDeclarationSchema, type AgentInfo } from "./actor";
import type { ProtocolError } from "./error";
import {
  CheckpointSchema,
  ComparisonSchema,
  HistoryEntrySchema,
  RecoverModeSchema,
  RestorePlanSchema,
  VersionRefSchema,
} from "./history";
import {
  ActorIdSchema,
  ArtboardIdSchema,
  AssetIdSchema,
  CheckpointIdSchema,
  CollectionIdSchema,
  ComponentIdSchema,
  GenerationSchema,
  IssueIdSchema,
  ModeIdSchema,
  NodeIdSchema,
  OperationIdSchema,
  PageIdSchema,
  ProjectIdSchema,
  RevisionSchema,
  UintSchema,
  VariableIdSchema,
} from "./ids";
import { IssueSchema, IssueStatusSchema, SeveritySchema } from "./issues";
import {
  AssetSchema,
  ComponentDefinitionSchema,
  VariableCollectionSchema,
  VariableSchema,
  VariableValueSchema,
} from "./library";
import { DesignLinkSchema } from "./link";
import { NodeKindSchema, NodeSchema, PageSchema, ProjectSchema } from "./model";
import { OpSchema } from "./ops";
import { FlowSchema, InteractionSchema } from "./prototype";
import { EnforcementSchema, RuleConfigSchema } from "./policy";
import {
  CheckStatusSchema,
  CheckSummarySchema,
  ExpectationsSchema,
  WriteRequestSchema,
  WriteResultSchema,
} from "./write";

/** Mode selection: chosen mode per collection. */
export const ModeSelectionSchema = z.record(CollectionIdSchema, ModeIdSchema);
export type ModeSelection = z.infer<typeof ModeSelectionSchema>;

/** Instructions returned in the MCP `initialize` result. */
export const SERVER_INSTRUCTIONS = [
  "Delight is a design canvas shared by people and agents. Call `context`",
  "first and declare your model and reasoning effort in `agent`; mutating",
  "tools fail until you do. Never assume the focused browser tab is your",
  "target: work from the project and the links you are given. Reuse library",
  "components and tokens before creating anything: use `find` and",
  "`components` to discover them, insert linked instances, and bind values",
  "to tokens instead of raw colors or arbitrary values. Every mutation",
  "names the project, a unique operation ID and the revisions you read; on",
  "`stale_revision`, read again and retry. A save is not a verified design:",
  "run `inspect` and `lint` and resolve blocking issues before you save a",
  'checkpoint. To prototype, put `<Interaction on="click" navigate="ab_…" />`',
  "inside the layer people act on (open overlays, go back, show, hide, set",
  "variants the same way), mark a flow's first screen with `updateArtboard`",
  "`flow`, and read the result with `read` format `prototype`: it lists every",
  "flow, screen and interaction in plain words, which is what to build in",
  "code.",
].join(" ");

// Project.

export const ProjectActionSchema = z.enum([
  "list",
  "open",
  "create",
  "rename",
  "duplicate",
  "exportCopy",
  "close",
]);
export type ProjectAction = z.infer<typeof ProjectActionSchema>;

export const ProjectInputSchema = z.object({
  action: ProjectActionSchema,
  /** Required for rename, duplicate, exportCopy and close. */
  projectId: ProjectIdSchema.optional(),
  /** For open: a file name in the runtime's project directory. */
  fileName: z.string().optional(),
  /** For create, rename, duplicate and exportCopy. */
  name: z.string().optional(),
  /** For create: start from the bundled shadcn/ui foundation. */
  starter: z.boolean().default(false),
});
export type ProjectInput = z.infer<typeof ProjectInputSchema>;

export const ProjectSummarySchema = z.object({
  project: ProjectSchema,
  fileName: z.string(),
  link: z.string(),
  /** The file could not be found; the editor offers Locate. */
  missing: z.boolean().default(false),
});
export type ProjectSummary = z.infer<typeof ProjectSummarySchema>;

export const ProjectOutputSchema = z.object({
  projects: z.array(ProjectSummarySchema),
});
export type ProjectOutput = z.infer<typeof ProjectOutputSchema>;

// Context.

export const ContextInputSchema = z.object({
  projectId: ProjectIdSchema,
  /** Required: who you are. Stamped on every write you make. */
  agent: AgentDeclarationSchema,
  /** Expands this page's artboards first. */
  pageId: PageIdSchema.optional(),
  cursor: z.string().optional(),
});
export type ContextInput = z.infer<typeof ContextInputSchema>;

export const ArtboardSummarySchema = z.object({
  id: ArtboardIdSchema,
  name: z.string(),
  width: z.number(),
  height: z.number(),
  revision: RevisionSchema,
  modes: ModeSelectionSchema.default({}),
  /** Present when the artboard starts a prototype flow. */
  flow: FlowSchema.optional(),
});
export type ArtboardSummary = z.infer<typeof ArtboardSummarySchema>;

export const PageOutlineSchema = z.object({
  page: PageSchema,
  artboards: z.array(ArtboardSummarySchema),
});
export type PageOutline = z.infer<typeof PageOutlineSchema>;

/** A prototype flow in one line. */
export const FlowSummarySchema = z.object({
  /** The flow's first screen. */
  artboardId: ArtboardIdSchema,
  name: z.string(),
  description: z.string().default(""),
  /** Screens reachable from the first one, itself included. */
  screenCount: UintSchema,
});
export type FlowSummary = z.infer<typeof FlowSummarySchema>;

/** One interaction on one layer, with what it means in words. */
export const PrototypeLinkSchema = z.object({
  nodeId: NodeIdSchema,
  nodeName: z.string(),
  /** The element or component the layer is, such as `Button` or `a`. */
  element: z.string(),
  interaction: InteractionSchema,
  /** The interaction as a sentence. */
  summary: z.string(),
  /** The screen or layer it names no longer exists. */
  broken: z.boolean().default(false),
});
export type PrototypeLink = z.infer<typeof PrototypeLinkSchema>;

/** One screen of a prototype. */
export const PrototypeScreenSchema = z.object({
  artboardId: ArtboardIdSchema,
  name: z.string(),
  pageId: PageIdSchema,
  width: z.number(),
  height: z.number(),
  flow: FlowSchema.optional(),
  /** Whether some interaction opens this screen as an overlay. */
  overlay: z.boolean().default(false),
  /** Screens with an interaction that shows this one. */
  reachedFrom: z.array(ArtboardIdSchema).default([]),
  /** Every interaction on this screen's layers, in layer order. */
  links: z.array(PrototypeLinkSchema).default([]),
});
export type PrototypeScreen = z.infer<typeof PrototypeScreenSchema>;

/** A prototype as people and agents read it. */
export const PrototypeMapSchema = z.object({
  flows: z.array(FlowSummarySchema).default([]),
  screens: z.array(PrototypeScreenSchema).default([]),
  /** More screens are reachable than one read returns. */
  truncated: z.boolean().default(false),
});
export type PrototypeMap = z.infer<typeof PrototypeMapSchema>;

/** A component in one line: what an agent needs to decide whether to use it. */
export const ComponentSummarySchema = z.object({
  id: ComponentIdSchema,
  name: z.string(),
  description: z.string().default(""),
  /** One entry per axis, such as `variant: primary | secondary | ghost`. */
  variants: z.array(z.string()).default([]),
  /** Declared properties, such as `label: string`. */
  properties: z.array(z.string()).default([]),
  instanceCount: UintSchema,
});
export type ComponentSummary = z.infer<typeof ComponentSummarySchema>;

export const ContextOutputSchema = z.object({
  project: ProjectSchema,
  /** Your actor, as stamped on your writes. */
  actor: ActorSchema,
  pages: z.array(PageOutlineSchema),
  enforcement: EnforcementSchema,
  rules: z.array(RuleConfigSchema),
  collections: z.array(VariableCollectionSchema),
  /** Components most likely to be useful, most used first. */
  components: z.array(ComponentSummarySchema),
  /** Prototype flows, in page and artboard order. */
  flows: z.array(FlowSummarySchema).default([]),
  link: z.string(),
  nextCursor: z.string().optional(),
});
export type ContextOutput = z.infer<typeof ContextOutputSchema>;

// Selection.

export const SelectionInputSchema = z.object({
  projectId: ProjectIdSchema,
  /** A design link to resolve, such as one a person pasted. */
  link: z.string().optional(),
});
export type SelectionInput = z.infer<typeof SelectionInputSchema>;

/** What a person has selected and shared. */
export const SharedSelectionSchema = z.object({
  actor: ActorSchema,
  pageId: PageIdSchema.optional(),
  artboardId: ArtboardIdSchema.optional(),
  nodeIds: z.array(NodeIdSchema),
  link: z.string(),
});
export type SharedSelection = z.infer<typeof SharedSelectionSchema>;

export const ResolvedLinkSchema = z.object({
  link: DesignLinkSchema,
  found: z.boolean(),
  /** When the target was deleted: its nearest surviving parent. */
  fallback: DesignLinkSchema.optional(),
  explanation: z.string().optional(),
});
export type ResolvedLink = z.infer<typeof ResolvedLinkSchema>;

export const SelectionOutputSchema = z.object({
  selections: z.array(SharedSelectionSchema),
  resolved: ResolvedLinkSchema.optional(),
});
export type SelectionOutput = z.infer<typeof SelectionOutputSchema>;

// Find.

export const FindKindSchema = z.enum([
  "page",
  "artboard",
  "layer",
  "text",
  "component",
  "variable",
]);
export type FindKind = z.infer<typeof FindKindSchema>;

export const FindInputSchema = z.object({
  projectId: ProjectIdSchema,
  query: z.string(),
  /** Empty means every kind. */
  kinds: z.array(FindKindSchema).default([]),
  pageId: PageIdSchema.optional(),
  artboardId: ArtboardIdSchema.optional(),
  /** Defaults to 20, at most 100. */
  limit: UintSchema.optional(),
  cursor: z.string().optional(),
});
export type FindInput = z.infer<typeof FindInputSchema>;

export const FindResultSchema = z.object({
  kind: FindKindSchema,
  id: z.string(),
  name: z.string(),
  pageId: PageIdSchema.optional(),
  pageName: z.string().optional(),
  artboardId: ArtboardIdSchema.optional(),
  artboardName: z.string().optional(),
  /** Matching text, for text results. */
  snippet: z.string().optional(),
  link: z.string(),
});
export type FindResult = z.infer<typeof FindResultSchema>;

export const FindOutputSchema = z.object({
  results: z.array(FindResultSchema),
  nextCursor: z.string().optional(),
});
export type FindOutput = z.infer<typeof FindOutputSchema>;

// Read.

/**
 * `tsx`: declarative TSX of the subtree, with `data-id` on every element.
 * `nodes`: node records with all properties. `outline`: names and structure
 * only.
 */
export const ReadFormatSchema = z.enum([
  "tsx",
  "nodes",
  "outline",
  "prototype",
]);
export type ReadFormat = z.infer<typeof ReadFormatSchema>;

export const ReadInputSchema = z.object({
  projectId: ProjectIdSchema,
  /** Read a page's outline. */
  pageId: PageIdSchema.optional(),
  /** Read an artboard, or the node inside it. */
  artboardId: ArtboardIdSchema.optional(),
  nodeId: NodeIdSchema.optional(),
  /** Levels below the target. Defaults to 3. */
  depth: UintSchema.optional(),
  format: ReadFormatSchema,
  cursor: z.string().optional(),
});
export type ReadInput = z.infer<typeof ReadInputSchema>;

export const OutlineEntrySchema = z.object({
  id: z.string(),
  /** `page`, `artboard` or a node kind. */
  kind: z.string(),
  name: z.string(),
  depth: UintSchema,
  childCount: UintSchema,
});
export type OutlineEntry = z.infer<typeof OutlineEntrySchema>;

export const ReadOutputSchema = z.object({
  projectId: ProjectIdSchema,
  generation: GenerationSchema,
  documentRevision: RevisionSchema,
  libraryRevision: RevisionSchema,
  artboardId: ArtboardIdSchema.optional(),
  /** Pass this back in `expect.artboards` when writing. */
  artboardRevision: RevisionSchema.optional(),
  tsx: z.string().optional(),
  nodes: z.array(NodeSchema).default([]),
  outline: z.array(OutlineEntrySchema).default([]),
  /** With format `prototype`. */
  prototype: PrototypeMapSchema.optional(),
  /** Deeper levels were cut; read them by node. */
  truncated: z.boolean().default(false),
  nextCursor: z.string().optional(),
});
export type ReadOutput = z.infer<typeof ReadOutputSchema>;

// Canvas.

/**
 * Pages and artboards. With no ops it returns the outline; with ops (page and
 * artboard ops only) it writes them as one batch.
 */
export const CanvasInputSchema = z.object({
  projectId: ProjectIdSchema,
  pageId: PageIdSchema.optional(),
  ops: z.array(OpSchema).default([]),
  /** Required with ops. */
  operationId: OperationIdSchema.optional(),
  /** Required with ops. */
  expect: ExpectationsSchema.optional(),
  dryRun: z.boolean().default(false),
  label: z.string().optional(),
});
export type CanvasInput = z.infer<typeof CanvasInputSchema>;

export const CanvasOutputSchema = z.object({
  pages: z.array(PageOutlineSchema),
  result: WriteResultSchema.optional(),
});
export type CanvasOutput = z.infer<typeof CanvasOutputSchema>;

// Tokens.

export const TokensActionSchema = z.enum([
  "list",
  "get",
  "resolve",
  "usages",
  "apply",
]);
export type TokensAction = z.infer<typeof TokensActionSchema>;

export const TokensInputSchema = z.object({
  action: TokensActionSchema,
  projectId: ProjectIdSchema,
  collectionId: CollectionIdSchema.optional(),
  variableId: VariableIdSchema.optional(),
  query: z.string().optional(),
  modes: ModeSelectionSchema.default({}),
  write: WriteRequestSchema.optional(),
  cursor: z.string().optional(),
});
export type TokensInput = z.infer<typeof TokensInputSchema>;

export const ResolutionStepSchema = z.object({
  variableId: VariableIdSchema,
  name: z.string(),
  modeId: ModeIdSchema,
  value: VariableValueSchema,
});
export type ResolutionStep = z.infer<typeof ResolutionStepSchema>;

export const TokenUsageSchema = z.object({
  /** A node property bound to the variable. */
  nodeId: NodeIdSchema.optional(),
  artboardId: ArtboardIdSchema.optional(),
  key: z.string().optional(),
  /** A variable aliasing it. */
  variableId: VariableIdSchema.optional(),
  /** A component definition referencing it. */
  componentId: ComponentIdSchema.optional(),
});
export type TokenUsage = z.infer<typeof TokenUsageSchema>;

export const TokensOutputSchema = z.object({
  collections: z.array(VariableCollectionSchema).default([]),
  variables: z.array(VariableSchema).default([]),
  /** For resolve: from the variable to its final literal value. */
  chain: z.array(ResolutionStepSchema).default([]),
  usages: z.array(TokenUsageSchema).default([]),
  /** Usage counts per artboard, without listing every instance. */
  usageCounts: z.record(ArtboardIdSchema, UintSchema).default({}),
  result: WriteResultSchema.optional(),
  nextCursor: z.string().optional(),
});
export type TokensOutput = z.infer<typeof TokensOutputSchema>;

// Components.

export const ComponentsActionSchema = z.enum([
  "list",
  "get",
  "usages",
  "apply",
]);
export type ComponentsAction = z.infer<typeof ComponentsActionSchema>;

export const ComponentsInputSchema = z.object({
  action: ComponentsActionSchema,
  projectId: ProjectIdSchema,
  componentId: ComponentIdSchema.optional(),
  query: z.string().optional(),
  write: WriteRequestSchema.optional(),
  cursor: z.string().optional(),
});
export type ComponentsInput = z.infer<typeof ComponentsInputSchema>;

export const InstanceUsageSchema = z.object({
  nodeId: NodeIdSchema,
  artboardId: ArtboardIdSchema,
  pageId: PageIdSchema,
  variants: z.record(z.string(), z.string()).default({}),
  /** Number of local overrides. */
  overrides: UintSchema,
});
export type InstanceUsage = z.infer<typeof InstanceUsageSchema>;

export const ComponentsOutputSchema = z.object({
  components: z.array(ComponentSummarySchema).default([]),
  definition: ComponentDefinitionSchema.optional(),
  usages: z.array(InstanceUsageSchema).default([]),
  /** Components whose definitions use this one. */
  dependents: z.array(ComponentIdSchema).default([]),
  result: WriteResultSchema.optional(),
  nextCursor: z.string().optional(),
});
export type ComponentsOutput = z.infer<typeof ComponentsOutputSchema>;

// Assets.

export const AssetsActionSchema = z.enum(["list", "get", "upload", "apply"]);
export type AssetsAction = z.infer<typeof AssetsActionSchema>;

export const AssetsInputSchema = z.object({
  action: AssetsActionSchema,
  projectId: ProjectIdSchema,
  assetId: AssetIdSchema.optional(),
  name: z.string().optional(),
  mime: z.string().optional(),
  dataBase64: z.string().optional(),
  /** For upload: the operation ID and library revision. */
  operationId: OperationIdSchema.optional(),
  expect: ExpectationsSchema.optional(),
  write: WriteRequestSchema.optional(),
  cursor: z.string().optional(),
});
export type AssetsInput = z.infer<typeof AssetsInputSchema>;

export const AssetsOutputSchema = z.object({
  assets: z.array(AssetSchema),
  /** For get and upload: where the runtime serves the bytes. */
  url: z.string().optional(),
  result: WriteResultSchema.optional(),
  nextCursor: z.string().optional(),
});
export type AssetsOutput = z.infer<typeof AssetsOutputSchema>;

// Inspect.

export const InspectCheckSchema = z.enum([
  "screenshot",
  "layout",
  "overflow",
  "contrast",
  "accessibility",
]);
export type InspectCheck = z.infer<typeof InspectCheckSchema>;

export const InspectInputSchema = z.object({
  projectId: ProjectIdSchema,
  artboardId: ArtboardIdSchema,
  nodeId: NodeIdSchema.optional(),
  /** Preview widths in px. Empty means the artboard's saved width. */
  widths: z.array(z.number()).default([]),
  /** Mode selections to render. Empty means the artboard's own modes. */
  modes: z.array(ModeSelectionSchema).default([]),
  /** Component or preview states. Empty means rest. */
  states: z.array(z.string()).default([]),
  /** Empty means all checks. */
  checks: z.array(InspectCheckSchema).default([]),
});
export type InspectInput = z.infer<typeof InspectInputSchema>;

export const LayoutBoxSchema = z.object({
  nodeId: NodeIdSchema,
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
  overflows: z.boolean().default(false),
});
export type LayoutBox = z.infer<typeof LayoutBoxSchema>;

/** One rendering: one width, mode selection and state. */
export const RenderResultSchema = z.object({
  width: z.number(),
  modes: ModeSelectionSchema.default({}),
  state: z.string().optional(),
  /** `unavailable` when no trusted renderer could run. */
  result: CheckStatusSchema,
  screenshotUrl: z.string().optional(),
  layout: z.array(LayoutBoxSchema).default([]),
  issues: z.array(IssueSchema).default([]),
});
export type RenderResult = z.infer<typeof RenderResultSchema>;

export const InspectOutputSchema = z.object({
  artboardId: ArtboardIdSchema,
  /** The artboard revision that was rendered. */
  revision: RevisionSchema,
  renders: z.array(RenderResultSchema),
});
export type InspectOutput = z.infer<typeof InspectOutputSchema>;

// Lint.

export const LintActionSchema = z.enum([
  "run",
  "list",
  "applyFix",
  "recordException",
]);
export type LintAction = z.infer<typeof LintActionSchema>;

export const IssueFilterSchema = z.object({
  pageId: PageIdSchema.optional(),
  artboardId: ArtboardIdSchema.optional(),
  componentId: ComponentIdSchema.optional(),
  rule: z.string().optional(),
  severity: SeveritySchema.optional(),
  status: IssueStatusSchema.optional(),
  /** Findings on changes made by this actor. */
  actorId: ActorIdSchema.optional(),
});
export type IssueFilter = z.infer<typeof IssueFilterSchema>;

export const LintInputSchema = z.object({
  action: LintActionSchema,
  projectId: ProjectIdSchema,
  artboardId: ArtboardIdSchema.optional(),
  nodeId: NodeIdSchema.optional(),
  filter: IssueFilterSchema.default({}),
  issueId: IssueIdSchema.optional(),
  /** For applyFix: which suggestion. Defaults to the first. */
  suggestion: UintSchema.optional(),
  /** For recordException. */
  reason: z.string().optional(),
  operationId: OperationIdSchema.optional(),
  expect: ExpectationsSchema.optional(),
  cursor: z.string().optional(),
});
export type LintInput = z.infer<typeof LintInputSchema>;

export const LintOutputSchema = z.object({
  issues: z.array(IssueSchema),
  /** For run: each check family's status on the scope. */
  checks: CheckSummarySchema.optional(),
  result: WriteResultSchema.optional(),
  nextCursor: z.string().optional(),
});
export type LintOutput = z.infer<typeof LintOutputSchema>;

// History.

export const HistoryActionSchema = z.enum(["list", "undo", "redo"]);
export type HistoryAction = z.infer<typeof HistoryActionSchema>;

export const HistoryInputSchema = z.object({
  action: HistoryActionSchema,
  projectId: ProjectIdSchema,
  artboardId: ArtboardIdSchema.optional(),
  actorId: ActorIdSchema.optional(),
  /** For undo and redo. */
  operationId: OperationIdSchema.optional(),
  limit: UintSchema.optional(),
  cursor: z.string().optional(),
});
export type HistoryInput = z.infer<typeof HistoryInputSchema>;

export const HistoryOutputSchema = z.object({
  entries: z.array(HistoryEntrySchema),
  /** What undo would revert next, and whose it is. */
  nextUndo: HistoryEntrySchema.optional(),
  nextRedo: HistoryEntrySchema.optional(),
  result: WriteResultSchema.optional(),
  nextCursor: z.string().optional(),
});
export type HistoryOutput = z.infer<typeof HistoryOutputSchema>;

// Checkpoint.

export const CheckpointActionSchema = z.enum([
  "list",
  "create",
  "get",
  "compare",
  "planRestore",
  "restore",
  "recover",
  "delete",
]);
export type CheckpointAction = z.infer<typeof CheckpointActionSchema>;

export const CheckpointInputSchema = z.object({
  action: CheckpointActionSchema,
  projectId: ProjectIdSchema,
  checkpointId: CheckpointIdSchema.optional(),
  name: z.string().optional(),
  note: z.string().optional(),
  operationId: OperationIdSchema.optional(),
  from: VersionRefSchema.optional(),
  to: VersionRefSchema.optional(),
  expectedGeneration: GenerationSchema.optional(),
  /** For recover: the historical artboard and the destination page. */
  artboardId: ArtboardIdSchema.optional(),
  pageId: PageIdSchema.optional(),
  recoverMode: RecoverModeSchema.optional(),
  expect: ExpectationsSchema.optional(),
  cursor: z.string().optional(),
});
export type CheckpointInput = z.infer<typeof CheckpointInputSchema>;

export const CheckpointOutputSchema = z.object({
  checkpoints: z.array(CheckpointSchema).default([]),
  comparison: ComparisonSchema.optional(),
  restorePlan: RestorePlanSchema.optional(),
  result: WriteResultSchema.optional(),
  /** A viewer link to the checkpoint. */
  link: z.string().optional(),
  /** For delete: bytes freed. */
  reclaimedBytes: UintSchema.optional(),
  nextCursor: z.string().optional(),
});
export type CheckpointOutput = z.infer<typeof CheckpointOutputSchema>;

// Export.

export const ExportKindSchema = z.enum([
  "tsx",
  "react",
  "designSystem",
  "png",
  "delight",
]);
export type ExportKind = z.infer<typeof ExportKindSchema>;

export const ExportInputSchema = z.object({
  projectId: ProjectIdSchema,
  kind: ExportKindSchema,
  /** Export a checkpoint instead of the current state. */
  checkpointId: CheckpointIdSchema.optional(),
  artboardId: ArtboardIdSchema.optional(),
  nodeId: NodeIdSchema.optional(),
  widths: z.array(z.number()).default([]),
  modes: z.array(ModeSelectionSchema).default([]),
});
export type ExportInput = z.infer<typeof ExportInputSchema>;

export const ExportFileSchema = z.object({
  path: z.string(),
  bytes: UintSchema,
  sha256: z.string(),
  /** Where to download it, for binary or large files. */
  url: z.string().optional(),
  /** Inline text contents, for small text files. */
  contents: z.string().optional(),
});
export type ExportFile = z.infer<typeof ExportFileSchema>;

/** Where one design layer ended up in the exported source. */
export const ExportNodeRefSchema = z.object({
  nodeId: NodeIdSchema,
  name: z.string(),
  kind: NodeKindSchema,
  /** Path of the file in `files`. */
  file: z.string(),
  /** 1-based line and column of the element's opening tag. */
  line: UintSchema,
  column: UintSchema,
  /** The element or component it became, or `#text` for a text node. */
  element: z.string(),
});
export type ExportNodeRef = z.infer<typeof ExportNodeRefSchema>;

/** One prototype interaction as the exported code carries it. */
export const ExportInteractionSchema = z.object({
  nodeId: NodeIdSchema,
  interaction: InteractionSchema,
  /** The interaction as a sentence. */
  summary: z.string(),
  /**
   * The callback prop the exported component takes for it, such as
   * `onPayNow`, when the app decides what happens. Absent when the code does
   * it on its own: local state, scrolling or opening an address.
   */
  handler: z.string().optional(),
});
export type ExportInteraction = z.infer<typeof ExportInteractionSchema>;

export const ExportManifestSchema = z.object({
  /** Packages and versions the export needs. */
  dependencies: z.array(z.string()).default([]),
  components: z.array(ComponentIdSchema).default([]),
  missingFonts: z.array(z.string()).default([]),
  /** Behaviors that need real app logic or were not verified. */
  unverified: z.array(z.string()).default([]),
  /** Lossy or unsupported conversions, such as DTCG fields. */
  lossy: z.array(z.string()).default([]),
  /**
   * Where each exported design layer ended up in the source, so an exported
   * element can be traced back to its node.
   */
  nodeRefs: z.array(ExportNodeRefSchema).default([]),
  /**
   * Every prototype interaction in the exported scope and what the code does
   * with it, so a developer can wire the callbacks to real routes.
   */
  interactions: z.array(ExportInteractionSchema).default([]),
});
export type ExportManifest = z.infer<typeof ExportManifestSchema>;

export const ExportOutputSchema = z.object({
  checkpointId: CheckpointIdSchema.optional(),
  files: z.array(ExportFileSchema),
  manifest: ExportManifestSchema,
  /** Unresolved findings on the exported scope. */
  openIssues: z.array(IssueSchema),
});
export type ExportOutput = z.infer<typeof ExportOutputSchema>;

// Tool list.

/** The tool names, in the order `tools/list` returns them. */
export const TOOL_NAMES = [
  "project",
  "context",
  "selection",
  "find",
  "read",
  "canvas",
  "write",
  "tokens",
  "components",
  "assets",
  "inspect",
  "lint",
  "history",
  "checkpoint",
  "export",
] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

/** A tool's input and output schemas. */
export interface ToolSchemas {
  input: z.ZodType;
  output: z.ZodType;
}

/** Each tool's input and output schemas, by tool name. */
export const TOOL_SCHEMAS = {
  project: {
    input: ProjectInputSchema,
    output: ProjectOutputSchema,
  },
  context: {
    input: ContextInputSchema,
    output: ContextOutputSchema,
  },
  selection: {
    input: SelectionInputSchema,
    output: SelectionOutputSchema,
  },
  find: {
    input: FindInputSchema,
    output: FindOutputSchema,
  },
  read: {
    input: ReadInputSchema,
    output: ReadOutputSchema,
  },
  canvas: {
    input: CanvasInputSchema,
    output: CanvasOutputSchema,
  },
  write: {
    input: WriteRequestSchema,
    output: WriteResultSchema,
  },
  tokens: {
    input: TokensInputSchema,
    output: TokensOutputSchema,
  },
  components: {
    input: ComponentsInputSchema,
    output: ComponentsOutputSchema,
  },
  assets: {
    input: AssetsInputSchema,
    output: AssetsOutputSchema,
  },
  inspect: {
    input: InspectInputSchema,
    output: InspectOutputSchema,
  },
  lint: {
    input: LintInputSchema,
    output: LintOutputSchema,
  },
  history: {
    input: HistoryInputSchema,
    output: HistoryOutputSchema,
  },
  checkpoint: {
    input: CheckpointInputSchema,
    output: CheckpointOutputSchema,
  },
  export: {
    input: ExportInputSchema,
    output: ExportOutputSchema,
  },
} as const satisfies Record<ToolName, ToolSchemas>;

function readAction(args: unknown): string | undefined {
  if (typeof args !== "object" || args === null || !("action" in args)) {
    return undefined;
  }
  return typeof args.action === "string" ? args.action : undefined;
}

function hasOps(args: unknown): boolean {
  if (typeof args !== "object" || args === null || !("ops" in args)) {
    return false;
  }
  return Array.isArray(args.ops) && args.ops.length > 0;
}

/**
 * Whether a tool call can change the project. `args` is the call's raw input.
 * Reads, renders, exports, the canvas outline and project management do not
 * count; `project` works on files before any `context` call.
 */
export function callMutates(tool: string, args: unknown): boolean {
  const action = readAction(args);
  switch (tool) {
    case "write":
      return true;
    case "canvas":
      return hasOps(args);
    case "tokens":
    case "components":
      return action === "apply";
    case "assets":
      return action === "upload" || action === "apply";
    case "lint":
      return action === "applyFix" || action === "recordException";
    case "history":
      return action === "undo" || action === "redo";
    case "checkpoint":
      return (
        action === "create" ||
        action === "restore" ||
        action === "recover" ||
        action === "delete"
      );
    default:
      return false;
  }
}

const IDENTITY_NEXT_ACTION =
  "Call `context` with `agent: { model, reasoningEffort }`, then retry this call.";

/**
 * Checks a tool call against the agent identity its session declared in
 * `context`. A call that can change the project fails with
 * `agent_identity_required` until the agent has declared itself, so every
 * write is attributed to a model and reasoning effort. Returns the error, or
 * `undefined` when the call may go ahead.
 */
export function checkAgentIdentity(
  tool: string,
  args: unknown,
  declared: AgentInfo | undefined,
): ProtocolError | undefined {
  if (declared !== undefined || !callMutates(tool, args)) {
    return undefined;
  }
  const message = [
    `\`${tool}\` can change the project, so call \`context\` first and`,
    "declare your model and reasoning effort in `agent`.",
  ].join(" ");
  return {
    code: "agent_identity_required",
    message,
    nextAction: IDENTITY_NEXT_ACTION,
  };
}
