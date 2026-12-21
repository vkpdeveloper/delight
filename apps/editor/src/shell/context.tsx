import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useState,
} from "react";
import type { ShellData } from "@/data/model";
import {
  type CanvasHandle,
  createActions,
  type EditorActions,
} from "@/shell/actions";
import { type Command, createCommands } from "@/shell/commands";
import {
  createEditorStore,
  type EditorState,
  type EditorStore,
} from "@/shell/editor-store";
import {
  applyAgentMotion,
  applyTheme,
  initialAgentMotion,
  initialTheme,
} from "@/shell/preferences";
import {
  isEditableTarget,
  isInsideClosingWidget,
  isInsideWidget,
  matchesShortcut,
} from "@/shell/shortcuts";
import { useStore } from "@/shell/store";

export interface EditorContextValue {
  store: EditorStore;
  actions: EditorActions;
  data: ShellData;
  commands: readonly Command[];
  canvas: CanvasHandle;
}

const EditorContext = createContext<EditorContextValue | null>(null);

export function useEditor(): EditorContextValue {
  const value = useContext(EditorContext);
  if (!value) throw new Error("useEditor must be used inside EditorProvider");
  return value;
}

/** Subscribes to one slice of the editor state. */
export function useEditorState<S>(selector: (state: EditorState) => S): S {
  return useStore(useEditor().store, selector);
}

export interface EditorProviderProps {
  data: ShellData;
  /** Starting state, mostly for tests and stories. */
  initialState?: Partial<EditorState>;
  children: ReactNode;
}

export function EditorProvider({
  data,
  initialState,
  children,
}: EditorProviderProps) {
  const [value] = useState<EditorContextValue>(() => {
    const store = createEditorStore(data.pages[0]?.id ?? "", {
      theme: initialTheme(),
      agentMotion: initialAgentMotion(),
      ...initialState,
    });
    const canvas: CanvasHandle = { current: null };
    const actions = createActions(store, data, canvas);
    const commands = createCommands(actions, data);
    return { store, actions, data, commands, canvas };
  });

  useEffect(() => {
    const { theme, agentMotion } = value.store.get();
    applyTheme(theme);
    applyAgentMotion(agentMotion);
  }, [value]);

  useGlobalShortcuts(value);

  return (
    <EditorContext.Provider value={value}>{children}</EditorContext.Provider>
  );
}

/** Editor shortcuts that still work while Preview is open. */
const PREVIEW_COMMANDS = new Set([
  "view.preview",
  "editor.command-menu",
  "editor.theme-light",
  "editor.theme-dark",
]);

/**
 * One window-level listener for every shortcut. Single-key shortcuts are
 * ignored while typing in a field or inside a menu or dialog; shortcuts
 * with ⌘ or Ctrl work everywhere.
 */
function useGlobalShortcuts({ store, actions, commands }: EditorContextValue) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      // A closing dialog may still hold focus for a moment; it no longer
      // takes the editor's keys.
      const leaving = isInsideClosingWidget(event.target);
      const typing = !leaving && isEditableTarget(event.target);
      const inWidget = !leaving && isInsideWidget(event.target);

      if (event.code === "Escape") {
        if (typing || inWidget) return;
        if (actions.escape()) event.preventDefault();
        return;
      }

      const state = store.get();
      for (const command of commands) {
        const shortcut = command.shortcut;
        if (!shortcut || !matchesShortcut(event, shortcut)) continue;
        if (command.when && !command.when(state)) continue;
        // Preview takes the keyboard for the prototype and its own keys;
        // only leaving it, the theme and the command menu still work.
        if (state.mode === "preview" && !PREVIEW_COMMANDS.has(command.id)) {
          continue;
        }
        if ((typing || inWidget) && !shortcut.mod) return;
        event.preventDefault();
        command.run();
        return;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [store, actions, commands]);
}
