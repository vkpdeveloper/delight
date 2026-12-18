import type { ShellData } from "@/data/model";
import { ancestorIds } from "@/data/stand-in";
import { formatTime } from "@/panels/time";
import { Avatar, describeModel } from "@/shell/agent-identity";

/**
 * Who last changed the selection, with the model and reasoning effort
 * behind it. Every write carries this identity, so a person can always
 * tell which agent did what.
 */
export function ChangedBy({
  data,
  nodeId,
}: {
  data: ShellData;
  nodeId: string;
}) {
  const lineage = new Set([nodeId, ...ancestorIds(data, nodeId)]);
  const entry = [...data.activity]
    .reverse()
    .find((item) => item.nodeId && lineage.has(item.nodeId));
  const actor = entry
    ? data.collaborators.find((c) => c.id === entry.actorId)
    : undefined;
  if (!entry || !actor) return null;
  const model = describeModel(actor);

  return (
    <section
      aria-label="Last change"
      className="mx-3 mt-3 mb-1 flex items-start gap-2.5 rounded-lg bg-field p-2.5"
    >
      <Avatar collaborator={actor} size="sm" />
      <div className="min-w-0 flex-1">
        <p className="flex items-baseline gap-1.5 text-xs">
          <span className="truncate font-medium">{actor.name}</span>
          <span className="ml-auto shrink-0 text-2xs text-muted-foreground tabular-nums">
            {formatTime(entry.at)}
          </span>
        </p>
        {model ? (
          <p className="truncate font-mono text-2xs text-muted-foreground">
            {model}
          </p>
        ) : null}
        <p className="mt-0.5 text-muted-foreground text-xs">{entry.text}</p>
      </div>
    </section>
  );
}
