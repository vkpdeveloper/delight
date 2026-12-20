import { Button } from "@/components/ui/button";
import { Dialog, SheetContent } from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { formatTime } from "@/panels/time";
import { Avatar, describeAgent } from "@/shell/agent-identity";
import { useEditor, useEditorState } from "@/shell/context";
import { useShellLayout } from "@/shell/layout";
import { SaveState } from "@/shell/save-state";

/**
 * On a phone, history rises from the bottom edge like the details sheet,
 * so it is in reach of a thumb and the artboard above stays in sight.
 */
const PHONE_SHEET =
  "top-auto! left-2! w-auto! max-h-[75dvh]! data-starting-style:translate-x-0! data-starting-style:translate-y-4! data-ending-style:translate-x-0! data-ending-style:translate-y-4!";

/**
 * Version history: named checkpoints, newest first, each saying who made
 * it (and, for an agent, its tool and model). Compare and Restore
 * wait for the document model; until then they say so.
 */
export function HistorySheet() {
  const { actions, data } = useEditor();
  const open = useEditorState((s) => s.historyOpen);
  const phone = useShellLayout() === "phone";
  const checkpoints = [...data.checkpoints].sort((a, b) =>
    b.at.localeCompare(a.at),
  );

  const notYet = () => actions.toast("Version history isn't connected yet");

  return (
    <Dialog open={open} onOpenChange={(next) => actions.setHistoryOpen(next)}>
      <SheetContent
        className={phone ? PHONE_SHEET : undefined}
        title="Version history"
        description="Checkpoints for this project. Agents make one before large changes."
      >
        <ScrollArea className="min-h-0 flex-1">
          <ol className="flex flex-col gap-1 p-2">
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
              const model = actor ? describeAgent(actor) : null;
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
                        <span className="text-2xs"> · {model}</span>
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
        </ScrollArea>
      </SheetContent>
    </Dialog>
  );
}
