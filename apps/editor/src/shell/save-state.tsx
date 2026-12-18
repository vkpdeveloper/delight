import { Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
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
      {/* Each state fades in as it replaces the last, so the word never
          just blinks. */}
      {save.status === "saved" ? (
        <span
          key="saved"
          className="flex animate-fade-in items-center gap-1 text-muted-foreground"
        >
          <Icon icon={Check} className="size-3.5" />
          Saved
        </span>
      ) : null}
      {save.status === "saving" ? (
        <span key="saving" className="animate-fade-in text-muted-foreground">
          Saving…
        </span>
      ) : null}
      {save.status === "failed" ? (
        <>
          <span
            className="animate-fade-in text-destructive"
            title={save.message}
          >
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
