import { History } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { ScrollArea } from "@/components/ui/scroll-area";
import type { ActivityEntry, Collaborator } from "@/data/model";
import { cn } from "@/lib/utils";
import { formatTime } from "@/panels/time";
import {
  AGENT_TEXT,
  Avatar,
  describeAgent,
  isWorking,
  STATE_WORD,
} from "@/shell/agent-identity";
import { useEditor } from "@/shell/context";

/**
 * What each agent has done, grouped by agent and newest at the bottom.
 * Each group names the agent's tool and model, and
 * every line that touched a layer can focus it.
 */
export function ActivityPanel() {
  const { data, actions } = useEditor();
  const groups = data.collaborators
    .filter((c) => c.kind === "agent")
    .map((agent) => ({
      agent,
      entries: data.activity.filter((entry) => entry.actorId === agent.id),
    }))
    .filter((group) => group.entries.length > 0);

  if (groups.length === 0) {
    return (
      <p className="px-4 py-6 text-center text-muted-foreground text-xs">
        When an agent works on this project, its steps show here.
      </p>
    );
  }

  return (
    <ScrollArea className="h-full" contentClassName="flex min-h-full flex-col">
      {groups.map(({ agent, entries }) => (
        <AgentGroup key={agent.id} agent={agent} entries={entries} />
      ))}
      <div className="mt-auto border-t p-2">
        <Button
          variant="ghost"
          size="sm"
          className="w-full justify-start text-muted-foreground"
          onClick={() => actions.setHistoryOpen(true)}
        >
          <Icon icon={History} />
          Compare with last checkpoint
        </Button>
      </div>
    </ScrollArea>
  );
}

function AgentGroup({
  agent,
  entries,
}: {
  agent: Collaborator;
  entries: ActivityEntry[];
}) {
  const { actions } = useEditor();
  const model = describeAgent(agent);
  const slot = agent.colorSlot ?? 1;

  return (
    <section aria-label={`${agent.name} activity`} className="border-b py-2">
      <header className="flex items-center gap-2 px-3 pb-1.5">
        <Avatar collaborator={agent} size="sm" />
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1.5 text-sm">
            <span className="truncate font-medium">{agent.name}</span>
            <span
              className={cn(
                "text-xs",
                isWorking(agent) ? AGENT_TEXT[slot] : "text-muted-foreground",
              )}
            >
              {STATE_WORD[agent.state]}
            </span>
          </p>
          {model ? (
            <p className="truncate text-2xs text-muted-foreground">{model}</p>
          ) : null}
        </div>
      </header>
      <ol className="flex flex-col">
        {entries.map((entry) => {
          const nodeId = entry.nodeId;
          const body = (
            <>
              <span className="min-w-0 flex-1">
                {entry.text}
                {entry.tool ? (
                  <span className="ml-1.5 font-mono text-2xs text-muted-foreground">
                    {entry.tool}
                  </span>
                ) : null}
              </span>
              <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
                {formatTime(entry.at)}
              </span>
            </>
          );
          return (
            <li key={entry.id} className="animate-agent-in px-1.5">
              {nodeId ? (
                <button
                  type="button"
                  onClick={() => actions.focusNode(nodeId)}
                  className="flex w-full items-start gap-2 rounded-md px-1.5 py-1 text-left text-sm outline-none transition-colors hover:bg-accent focus-visible:focus-ring"
                >
                  {body}
                </button>
              ) : (
                <div className="flex items-start gap-2 px-1.5 py-1 text-sm">
                  {body}
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
