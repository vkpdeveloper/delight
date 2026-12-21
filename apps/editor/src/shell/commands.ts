import type { ShellData } from "@/data/model";
import type { EditorActions } from "@/shell/actions";
import type { EditorTool } from "@/shell/canvas-contract";
import type { EditorState } from "@/shell/editor-store";
import type { Shortcut } from "@/shell/shortcuts";

export type CommandGroup = "Tools" | "View" | "Panels" | "Agents" | "Editor";

export interface Command {
  id: string;
  label: string;
  group: CommandGroup;
  shortcut?: Shortcut;
  /** Extra words the command menu matches on. */
  keywords?: string;
  run(): void;
  /** Whether the command applies right now; it is hidden otherwise. */
  when?(state: EditorState): boolean;
  /** Keyboard only: left out of the command menu itself. */
  hidden?: boolean;
}

export interface ToolDefinition {
  tool: EditorTool;
  label: string;
  shortcut: Shortcut;
}

export const TOOLS: readonly ToolDefinition[] = [
  { tool: "select", label: "Select", shortcut: { code: "KeyV" } },
  { tool: "pan", label: "Pan", shortcut: { code: "KeyH" } },
  { tool: "artboard", label: "Artboard", shortcut: { code: "KeyA" } },
  { tool: "frame", label: "Frame", shortcut: { code: "KeyF" } },
  { tool: "text", label: "Text", shortcut: { code: "KeyT" } },
  { tool: "rectangle", label: "Rectangle", shortcut: { code: "KeyR" } },
  { tool: "ellipse", label: "Ellipse", shortcut: { code: "KeyO" } },
  { tool: "line", label: "Line", shortcut: { code: "KeyL" } },
];

export const SHORTCUTS = {
  commandMenu: { code: "KeyK", mod: true },
  shortcuts: { code: "Slash", shift: true, display: "?" },
  zoomIn: { code: "Equal", mod: true },
  zoomOut: { code: "Minus", mod: true },
  zoom100: { code: "Digit0", mod: true },
  fitPage: { code: "Digit1", shift: true },
  fitSelection: { code: "Digit2", shift: true },
  focusMode: { code: "Backslash", mod: true },
  preview: { code: "KeyP", shift: true },
  present: { code: "Enter", mod: true, alt: true },
  layers: { code: "Digit1", alt: true },
  library: { code: "Digit2", alt: true },
  assets: { code: "Digit3", alt: true },
  design: { code: "Digit8", alt: true },
  prototype: { code: "Digit7", alt: true },
  activity: { code: "Digit9", alt: true },
  issues: { code: "Digit0", alt: true },
  findLayer: { code: "KeyF", mod: true },
  theme: { code: "KeyT", mod: true, alt: true },
  copyReference: { code: "KeyC", alt: true, shift: true },
} satisfies Record<string, Shortcut>;

/** Every action in the shell, each with a keyboard route. */
export function createCommands(
  actions: EditorActions,
  _data: ShellData,
): Command[] {
  const commands: Command[] = TOOLS.map(
    ({ tool, label, shortcut }): Command => ({
      id: `tool.${tool}`,
      label: `${label} tool`,
      group: "Tools",
      shortcut,
      run: () => actions.setTool(tool),
    }),
  );

  commands.push(
    {
      id: "view.zoom-in",
      label: "Zoom in",
      group: "View",
      shortcut: SHORTCUTS.zoomIn,
      run: actions.zoomIn,
    },
    {
      id: "view.zoom-out",
      label: "Zoom out",
      group: "View",
      shortcut: SHORTCUTS.zoomOut,
      run: actions.zoomOut,
    },
    {
      id: "view.zoom-100",
      label: "Zoom to 100%",
      group: "View",
      shortcut: SHORTCUTS.zoom100,
      run: () => actions.zoomTo(1),
    },
    {
      id: "view.fit-page",
      label: "Zoom to fit",
      group: "View",
      shortcut: SHORTCUTS.fitPage,
      keywords: "fit page all",
      run: actions.fitPage,
    },
    {
      id: "view.fit-selection",
      label: "Zoom to selection",
      group: "View",
      shortcut: SHORTCUTS.fitSelection,
      run: actions.fitSelection,
      when: (s) => s.selection.length > 0,
    },
    {
      id: "view.focus-mode",
      label: "Show or hide panels",
      group: "View",
      shortcut: SHORTCUTS.focusMode,
      keywords: "focus mode islands sidebars",
      run: actions.togglePanels,
    },
    {
      id: "view.preview",
      label: "Switch between Edit and Preview",
      group: "View",
      shortcut: SHORTCUTS.preview,
      keywords: "mode preview edit",
      run: actions.togglePreview,
    },
    {
      id: "view.present",
      label: "Present",
      group: "View",
      shortcut: SHORTCUTS.present,
      keywords: "presentation fullscreen",
      run: () => actions.setPresenting(true),
      when: (s) => !s.presenting,
    },
    {
      id: "panel.layers",
      label: "Show layers",
      group: "Panels",
      shortcut: SHORTCUTS.layers,
      run: () => actions.showLeft("layers"),
    },
    {
      id: "panel.library",
      label: "Show component library",
      group: "Panels",
      shortcut: SHORTCUTS.library,
      keywords: "components",
      run: () => actions.showLeft("library"),
    },
    {
      id: "panel.assets",
      label: "Show assets",
      group: "Panels",
      shortcut: SHORTCUTS.assets,
      keywords: "images fonts icons",
      run: () => actions.showLeft("assets"),
    },
    {
      id: "panel.find-layer",
      label: "Find a layer",
      group: "Panels",
      shortcut: SHORTCUTS.findLayer,
      keywords: "search",
      run: actions.focusLayerSearch,
    },
    {
      id: "panel.design",
      label: "Show design inspector",
      group: "Panels",
      shortcut: SHORTCUTS.design,
      keywords: "properties",
      run: () => actions.showRight("design"),
    },
    {
      id: "panel.prototype",
      label: "Show prototype",
      group: "Panels",
      shortcut: SHORTCUTS.prototype,
      keywords: "interactions flows links prototyping",
      run: () => actions.showRight("prototype"),
    },
    {
      id: "panel.activity",
      label: "Show agent activity",
      group: "Panels",
      shortcut: SHORTCUTS.activity,
      run: () => actions.showRight("activity"),
    },
    {
      id: "panel.issues",
      label: "Show issues",
      group: "Panels",
      shortcut: SHORTCUTS.issues,
      keywords: "findings lint accessibility",
      run: () => actions.showRight("issues"),
    },
    {
      id: "panel.history",
      label: "Show version history",
      group: "Panels",
      keywords: "checkpoints restore compare",
      run: () => actions.setHistoryOpen(true),
    },
  );

  commands.push(
    {
      id: "agent.stop-following",
      label: "Stop following",
      group: "Agents",
      run: () => actions.follow(null),
      when: (s) => s.following !== null,
    },
    {
      id: "agent.motion-off",
      label: "Turn agent animation off",
      group: "Agents",
      keywords: "motion reduce",
      run: () => actions.setAgentMotion(false),
      when: (s) => s.agentMotion,
    },
    {
      id: "agent.motion-on",
      label: "Turn agent animation on",
      group: "Agents",
      keywords: "motion",
      run: () => actions.setAgentMotion(true),
      when: (s) => !s.agentMotion,
    },
    {
      id: "editor.command-menu",
      label: "Open the command menu",
      group: "Editor",
      shortcut: SHORTCUTS.commandMenu,
      run: actions.toggleCommandMenu,
      hidden: true,
    },
    {
      id: "editor.shortcuts",
      label: "Keyboard shortcuts",
      group: "Editor",
      shortcut: SHORTCUTS.shortcuts,
      keywords: "keys help",
      run: () => actions.setShortcutsOpen(true),
    },
    {
      id: "editor.theme-light",
      label: "Use the Light editor theme",
      group: "Editor",
      shortcut: SHORTCUTS.theme,
      keywords: "appearance",
      run: () => actions.setTheme("light"),
      when: (s) => s.theme !== "light",
    },
    {
      id: "editor.theme-dark",
      label: "Use the Dark editor theme",
      group: "Editor",
      shortcut: SHORTCUTS.theme,
      keywords: "appearance night",
      run: () => actions.setTheme("dark"),
      when: (s) => s.theme !== "dark",
    },
    {
      id: "editor.retry-save",
      label: "Retry saving",
      group: "Editor",
      run: actions.retrySave,
      when: (s) => s.saveState.status === "failed",
    },
    {
      id: "editor.copy-reference",
      label: "Copy selection reference",
      group: "Editor",
      shortcut: SHORTCUTS.copyReference,
      keywords: "link agent selection share",
      run: () => {
        void actions.copySelectionReference();
      },
      when: (s) => s.selection.length > 0,
    },
    {
      id: "editor.share",
      label: "Copy link to this project",
      group: "Editor",
      keywords: "share",
      run: () => {
        void actions.share();
      },
    },
  );

  return commands;
}

/**
 * Follow commands for the agents here now. Agents come and go while the
 * editor is open, so the command menu asks for these each time it opens
 * rather than keeping a list made at start.
 */
export function agentCommands(
  actions: EditorActions,
  data: ShellData,
): Command[] {
  const commands: Command[] = [];
  for (const agent of data.collaborators) {
    if (agent.kind !== "agent") continue;
    commands.push({
      id: `agent.follow.${agent.id}`,
      label: `Follow ${agent.name}`,
      group: "Agents",
      keywords: [agent.client, agent.model].filter(Boolean).join(" "),
      run: () => actions.follow(agent.id),
      when: (s) => s.following !== agent.id,
    });
  }
  return commands;
}

/** Commands shown in the menu: everything that applies now. */
export function availableCommands(
  commands: readonly Command[],
  state: EditorState,
): Command[] {
  return commands.filter(
    (command) => !command.hidden && (!command.when || command.when(state)),
  );
}
