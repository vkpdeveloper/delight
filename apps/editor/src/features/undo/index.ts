// Undo and redo per actor: the person's ⌘Z only ever takes back their own
// edits, steps over everyone else's, and stops with an explanation when
// someone changed the same thing later.

export {
  explain,
  titleOf,
  UndoController,
  type UndoOptions,
  type UndoResult,
} from "./controller";
export { plan, type Plan } from "./inverse";
export {
  connectUndo,
  sessionHost,
  type UndoSentWrite,
  type UndoSession,
  UNKNOWN_PERSON,
} from "./live";
export { LiveUndo } from "./live-undo";
export {
  footprintOf,
  LIBRARY_REFUSAL,
  PROJECT_REFUSAL,
  type Step,
} from "./step";
export type {
  Blocked,
  EntityKey,
  EntityRecord,
  NextStep,
  Touch,
  UndoHost,
  UndoSnapshot,
  UndoWorld,
  WriteHandle,
  WriteOutcome,
} from "./types";
export {
  UndoToolbar,
  type UndoToolbarProps,
  useUndo,
  useUndoShortcuts,
} from "./undo-toolbar";
