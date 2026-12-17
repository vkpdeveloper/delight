import { Button } from "@/components/ui/button";
import { Dialog, SheetContent } from "@/components/ui/dialog";
import { formatTime } from "@/panels/time";
import { Avatar, describeModel } from "@/shell/agent-identity";
import { useEditor, useEditorState } from "@/shell/context";
import { SaveState } from "@/shell/save-state";

/**
 * Version history: named checkpoints, newest first, each saying who made
 * it (and, for an agent, which model at which effort). Compare and Restore
 * wait for the document model; until then they say so.
 */
export function HistorySheet() {
  const { actions, data } = useEditor();
  const open = useEditorState((s) => s.historyOpen);
  const checkpoints = [...data.checkpoints].sort((a, b) =>
    b.at.localeCompare(a.at),
  );

  const notYet = () => actions.toast("Version history isn't connected yet");

  return (
    <Dialog open={open} onOpenChange={(next) => actions.setHistoryOpen(next)}>
      <SheetContent
        title="Version history"
        description="Checkpoints for this project. Agents make one before large changes."
      >
        <ol className="scrollbar-quiet flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto p-2">
          <li className="flex items-center gap-2.5 rounded-lg px-2 py-2.5">
            <span className="flex size-6 items-center justify-center">
              <span className="size-2 rounded-full bg-iris" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="font-medium text-sm">Current version</p>
              <SaveState />
            </div>
          </li>
          {checkpoints.map((checkpoint) => {
            const actor = data.collaborators.find(
              (c) => c.id === checkpoint.actorId,
            );
            const model = actor ? describeModel(actor) : null;
            return (
              <li
                key={checkpoint.id}
                className="group flex gap-2.5 rounded-lg px-2 py-2.5 transition-colors hover:bg-accent/60"
              >
                {actor ? <Avatar collaborator={actor} /> : null}
                <div className="min-w-0 flex-1">
                  <p className="flex items-baseline gap-2">
                    <span className="truncate font-medium text-sm">
                      {checkpoint.name}
                    </span>
                    <time
                      dateTime={checkpoint.at}
                      className="ml-auto shrink-0 text-2xs text-muted-foreground tabular-nums"
                    >
                      {formatTime(checkpoint.at)}
                    </time>
                  </p>
                  <p className="truncate text-muted-foreground text-xs">
                    {actor?.name ?? "Someone"}
                    {model ? (
                      <span className="font-mono text-2xs"> · {model}</span>
                    ) : null}
                  </p>
                  {checkpoint.note ? (
                    <p className="mt-1 text-xs">{checkpoint.note}</p>
                  ) : null}
                  <div className="mt-2 flex items-center gap-1">
                    <span className="mr-auto text-2xs text-muted-foreground">
                      {checkpoint.changedArtboards === 1
                        ? "1 artboard changed"
                        : `${checkpoint.changedArtboards} artboards changed`}
                    </span>
                    <Button variant="ghost" size="xs" onClick={notYet}>
                      Compare
                    </Button>
                    <Button variant="ghost" size="xs" onClick={notYet}>
                      Restore
                    </Button>
                  </div>
                </div>
              </li>
            );
          })}
        </ol>
      </SheetContent>
    </Dialog>
  );
}
