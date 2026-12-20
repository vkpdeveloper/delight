import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";
import { ScrollArea } from "@/components/ui/scroll-area";
import { SHORTCUTS, TOOLS } from "@/shell/commands";
import { useEditor, useEditorState } from "@/shell/context";
import { formatShortcut, isMac, type Shortcut } from "@/shell/shortcuts";

type Row = readonly [label: string, keys: Shortcut | string];

function sections(): { title: string; rows: readonly Row[] }[] {
  const mod = isMac() ? "⌘" : "Ctrl";
  return [
    {
      title: "Tools",
      rows: TOOLS.map(({ label, shortcut }): Row => [label, shortcut]),
    },
    {
      title: "View",
      rows: [
        ["Zoom in", SHORTCUTS.zoomIn],
        ["Zoom out", SHORTCUTS.zoomOut],
        ["Zoom to 100%", SHORTCUTS.zoom100],
        ["Zoom to fit", SHORTCUTS.fitPage],
        ["Zoom to selection", SHORTCUTS.fitSelection],
        ["Show or hide panels", SHORTCUTS.focusMode],
        ["Edit or Preview", SHORTCUTS.preview],
        ["Present", SHORTCUTS.present],
      ],
    },
    {
      title: "Panels",
      rows: [
        ["Layers", SHORTCUTS.layers],
        ["Library", SHORTCUTS.library],
        ["Assets", SHORTCUTS.assets],
        ["Find a layer", SHORTCUTS.findLayer],
        ["Design", SHORTCUTS.design],
        ["Activity", SHORTCUTS.activity],
        ["Issues", SHORTCUTS.issues],
      ],
    },
    {
      title: "Canvas",
      rows: [
        ["Pan", "Space + drag"],
        ["Pan with keys", "Arrow keys"],
        ["Zoom", `${mod} + scroll`],
        ["Step back", "Esc"],
      ],
    },
    {
      title: "Editor",
      rows: [
        ["Command menu", SHORTCUTS.commandMenu],
        ["Copy selection reference", SHORTCUTS.copyReference],
        ["Keyboard shortcuts", SHORTCUTS.shortcuts],
        ["Switch editor theme", SHORTCUTS.theme],
      ],
    },
  ];
}

/** Every shortcut on one sheet, opened with ? or from the menu. */
export function ShortcutsDialog() {
  const { actions } = useEditor();
  const open = useEditorState((s) => s.shortcutsOpen);

  return (
    <Dialog open={open} onOpenChange={(next) => actions.setShortcutsOpen(next)}>
      <DialogContent className="w-[min(680px,calc(100vw-24px))]">
        <div className="flex h-13 shrink-0 items-center border-b px-5">
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <Kbd className="ml-auto">Esc</Kbd>
        </div>
        {/* The scroll area's viewport takes focus for keyboard scrolling
            (WCAG 2.1.1), since the list has no controls of its own. */}
        <ScrollArea className="min-h-0">
          <section
            aria-label="All shortcuts"
            className="grid gap-x-8 gap-y-5 p-5 sm:grid-cols-2"
          >
            {sections().map((section) => (
              <section
                key={section.title}
                aria-labelledby={`keys-${section.title}`}
              >
                <h3
                  id={`keys-${section.title}`}
                  className="mb-1.5 font-medium text-2xs text-muted-foreground"
                >
                  {section.title}
                </h3>
                <dl className="flex flex-col">
                  {section.rows.map(([label, keys]) => (
                    <div
                      key={label}
                      className="flex h-7 items-center justify-between gap-4 text-sm"
                    >
                      <dt className="text-muted-foreground">{label}</dt>
                      <dd>
                        <Kbd>
                          {typeof keys === "string"
                            ? keys
                            : formatShortcut(keys)}
                        </Kbd>
                      </dd>
                    </div>
                  ))}
                </dl>
              </section>
            ))}
          </section>
        </ScrollArea>
      </DialogContent>
    </Dialog>
  );
}
