import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useEditor, useEditorState } from "@/shell/context";

/**
 * The save state as one quiet word: Saved, Saving… or a clear failure
 * with Retry. It is a polite live region, so changes are announced.
 */
export function SaveState({ className }: { className?: string }) {
  const { actions } = useEditor();
  const save = useEditorState((s) => s.saveState);

  return (
    <output
      aria-live="polite"
      className={cn("flex shrink-0 items-center gap-1 text-xs", className)}
    >
      {save.status === "saved" ? (
        <span className="text-muted-foreground">Saved</span>
      ) : null}
      {save.status === "saving" ? (
        <span className="text-muted-foreground">Saving…</span>
      ) : null}
      {save.status === "failed" ? (
        <>
          <span className="text-destructive" title={save.message}>
            Not saved
          </span>
          <Button
            variant="link"
            size="xs"
            className="h-5 px-1"
            onClick={actions.retrySave}
          >
            Retry
          </Button>
        </>
      ) : null}
    </output>
  );
}
