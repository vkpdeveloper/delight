import type { SaveState } from "@/data/model";
import type { EditorMode, EditorTool } from "@/shell/canvas-contract";
import { createStore, type Store } from "@/shell/store";

export type Theme = "light" | "dark";
export type LeftTab = "layers" | "library" | "assets";
export type RightTab = "design" | "prototype" | "activity" | "issues";
export type Drawer = "left" | "right" | null;
export type SheetSnap = "peek" | "half" | "full";
export type SheetTab = "layers" | "design" | "activity" | "issues";

export interface Toast {
  id: number;
  message: string;
  tone?: "default" | "error";
}

export interface EditorState {
  theme: Theme;
  tool: EditorTool;
  mode: EditorMode;
  presenting: boolean;
  /** Focus mode: both islands hidden, the dock stays. */
  panelsHidden: boolean;
  leftTab: LeftTab;
  rightTab: RightTab;
  /** In the narrow pane, at most one drawer is open. */
  drawer: Drawer;
  sheetSnap: SheetSnap;
  sheetTab: SheetTab;
  leftWidth: number;
  rightWidth: number;
  commandOpen: boolean;
  shortcutsOpen: boolean;
  historyOpen: boolean;
  /** Agent the viewport follows, or null. */
  following: string | null;
  selection: readonly string[];
  zoom: number;
  saveState: SaveState;
  pageId: string;
  layerQuery: string;
  /** Editor preference: agent outlines, tags and cursors animate. */
  agentMotion: boolean;
  toasts: readonly Toast[];
}

export type EditorStore = Store<EditorState>;

export const LEFT_WIDTH = { min: 220, max: 360, initial: 248 } as const;
export const RIGHT_WIDTH = { min: 240, max: 340, initial: 264 } as const;

export function defaultEditorState(pageId: string): EditorState {
  return {
    theme: "light",
    tool: "select",
    mode: "edit",
    presenting: false,
    panelsHidden: false,
    leftTab: "layers",
    rightTab: "design",
    drawer: null,
    sheetSnap: "peek",
    sheetTab: "layers",
    leftWidth: LEFT_WIDTH.initial,
    rightWidth: RIGHT_WIDTH.initial,
    commandOpen: false,
    shortcutsOpen: false,
    historyOpen: false,
    following: null,
    selection: [],
    zoom: 1,
    saveState: { status: "saved" },
    pageId,
    layerQuery: "",
    agentMotion: true,
    toasts: [],
  };
}

export function createEditorStore(
  pageId: string,
  overrides: Partial<EditorState> = {},
): EditorStore {
  return createStore<EditorState>({
    ...defaultEditorState(pageId),
    ...overrides,
  });
}
