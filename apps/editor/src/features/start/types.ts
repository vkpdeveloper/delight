// What the start screen reads from and sends to the server's start API
// (`/api/start`, served by `apps/server/src/cli/start.rs`).

import type {
  Actor,
  Artboard,
  Library,
  Node,
  ProjectSummary,
  ProtocolError,
} from "@delight/protocol";

/** Whether this build can open a file, as the server's probe saw it. */
export type FileStatus =
  "ready" | "newerFormat" | "unsupported" | "unreadable" | "missing";

/** The artboard that stands for a project on the projects home. */
export interface CoverSummary {
  id: string;
  name: string;
  width: number;
  height: number;
}

/** The newest change a person or an agent made to a project. */
export interface LastEdit {
  actor: Actor;
  at: string;
}

/** A `.delight` file in the projects folder. */
export interface StartFile {
  fileName: string;
  status: FileStatus;
  projectId?: string;
  name?: string;
  updatedAt?: string;
  nodes?: number;
  bytes: number;
  /** Why it can't be opened, in a sentence, when it can't. */
  message?: string;
  /** Open in the runtime right now. */
  open: boolean;
  /**
   * Changes with every edit, undo or restore, so a preview drawn at one
   * revision is known to be out of date at the next.
   */
  revision?: string;
  pages?: number;
  artboards?: number;
  /** Missing when the project has no artboards yet. */
  cover?: CoverSummary;
  /** Missing when only Delight itself has written to the file. */
  lastEdit?: LastEdit;
}

/** What a project's preview draws: its cover artboard, nodes and library. */
export interface CoverData {
  projectId: string;
  revision: string;
  artboard: Artboard;
  nodes: Node[];
  library: Library;
}

/** A file this person opened before, newest first. */
export interface StartRecent {
  fileName: string;
  projectId: string;
  name: string;
  openedAt: string;
  status: FileStatus;
  message?: string;
  open: boolean;
}

export interface StartOverview {
  version: string;
  projectsDir: string;
  editorUrl: string;
  mcpUrl: string;
  remote: boolean;
  recents: StartRecent[];
  files: StartFile[];
}

/** Where a project lives, so a closed project can be opened first. */
export interface ProjectRef {
  projectId: string;
  fileName?: string;
}

export interface ExportedCopy {
  project: ProjectSummary;
  /** Same-origin address that downloads the copy. */
  download: string;
}

/** An agent paired from the projects home, with its token shown once. */
export interface PairedAgent {
  agent: { id: string; name: string };
  /** The bearer token the agent sends to `/mcp`. Delight keeps only a hash. */
  token: string;
}

/** The start API. `createStartApi` talks to the server; tests pass a fake. */
export interface StartApi {
  overview(): Promise<StartOverview>;
  create(name: string, starter: boolean): Promise<ProjectSummary>;
  open(fileName: string): Promise<ProjectSummary>;
  rename(project: ProjectRef, name: string): Promise<ProjectSummary>;
  duplicate(fileName: string, name?: string): Promise<ProjectSummary>;
  exportCopy(project: ProjectRef, name?: string): Promise<ExportedCopy>;
  close(projectId: string): Promise<ProjectSummary>;
  locate(fileName: string, to: string): Promise<void>;
  forget(fileName: string): Promise<void>;
  /** Pairs an agent and returns its token, which the server shows once. */
  pairAgent(name: string): Promise<PairedAgent>;
  /**
   * The cover artboard of a project file, read without opening it. Without
   * it, the projects home shows each project without a preview.
   */
  cover?(fileName: string): Promise<CoverData>;
  /** The address of an image on a project, by content hash. */
  contentUrl?(fileName: string, sha256: string): string;
}

/** An error from the start API, carrying the server's `ProtocolError`. */
export class StartError extends Error {
  readonly error: ProtocolError;

  constructor(error: ProtocolError) {
    super(error.message);
    this.name = "StartError";
    this.error = error;
  }
}

export interface StartScreenProps {
  api: StartApi;
  /** Opens the editor on a project. Defaults to following its link. */
  onOpenProject?: (project: ProjectSummary) => void;
  /** Starts a download of an exported copy. Defaults to following it. */
  onDownload?: (url: string) => void;
}
