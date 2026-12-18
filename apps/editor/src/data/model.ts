/**
 * The shapes the editor shell reads. They are deliberately small: the shell
 * only needs names, structure and status to draw its panels. When the shared
 * document model lands, an adapter maps it onto these types and the shell
 * stays as it is.
 */

import type { AgentBrand } from "@/components/agent-logo";

export type NodeKind =
  | "artboard"
  | "frame"
  | "group"
  | "text"
  | "instance"
  | "component"
  | "image"
  | "rectangle"
  | "ellipse"
  | "line";

export interface LayerNode {
  id: string;
  name: string;
  kind: NodeKind;
  children?: LayerNode[];
  hidden?: boolean;
  locked?: boolean;
  /** For instances: the component they link to. */
  componentId?: string;
}

export interface PageSummary {
  id: string;
  name: string;
  /** Top-level artboards of the page, with their layer trees. */
  artboards: ArtboardSummary[];
}

export interface ArtboardSummary extends LayerNode {
  kind: "artboard";
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ProjectSummary {
  id: string;
  name: string;
  componentCount: number;
  tokenCount: number;
}

export interface ComponentSummary {
  id: string;
  name: string;
  group: string;
  variants: string[];
  instanceCount: number;
}

export interface AssetSummary {
  id: string;
  name: string;
  kind: "image" | "font" | "icon";
  detail: string;
}

export type SaveState =
  | { status: "saved" }
  | { status: "saving" }
  | { status: "failed"; message: string };

export type AgentState = "reading" | "writing" | "checking" | "done" | "idle";

/**
 * Who made a change. Every write carries this, so the editor can say which
 * agent (and which model) did what. Reasoning effort is never shown.
 */
export interface ActorIdentity {
  id: string;
  kind: "agent" | "person";
  name: string;
  /** Agents only: the host they run in, such as Codex or Claude Code. */
  client?: string;
  /** Agents only: the host's logo; `other` shows initials instead. */
  brand?: AgentBrand;
  /** The model ID the agent declared; shown as a person would say it. */
  model?: string;
}

export interface Collaborator extends ActorIdentity {
  /** 1 to 6 for agents, picking a fixed agent colour. */
  colorSlot?: AgentColorSlot;
  state: AgentState;
  /** The artboard the agent is working on, if any. */
  artboardId?: string;
  activity?: string;
}

export type AgentColorSlot = 1 | 2 | 3 | 4 | 5 | 6;

export interface ActivityEntry {
  id: string;
  actorId: string;
  /** Plain sentence, such as "Created artboard Billing". */
  text: string;
  /** Tool name shown in mono, such as write or lint. */
  tool?: string;
  at: string;
  nodeId?: string;
}

export type IssueSeverity = "error" | "warning" | "info";

export interface Issue {
  id: string;
  rule: string;
  severity: IssueSeverity;
  message: string;
  nodeId: string;
  artboardId: string;
  /** Preview conditions that produced the finding. */
  width?: number;
  mode?: "light" | "dark";
  actorId?: string;
  suggestion?: string;
}

export interface Checkpoint {
  id: string;
  name: string;
  at: string;
  actorId: string;
  note?: string;
  changedArtboards: number;
}

/** Everything the shell's panels read, in one place. */
export interface ShellData {
  project: ProjectSummary;
  pages: PageSummary[];
  components: ComponentSummary[];
  assets: AssetSummary[];
  collaborators: Collaborator[];
  activity: ActivityEntry[];
  issues: Issue[];
  checkpoints: Checkpoint[];
}
