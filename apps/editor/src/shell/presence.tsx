import { Crosshair, ListTree } from "lucide-react";
import { Icon } from "@/components/ui/icon";
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
} from "@/components/ui/menu";
import { Tip } from "@/components/ui/tooltip";
import type { Collaborator } from "@/data/model";
import { cn } from "@/lib/utils";
import {
  AGENT_TEXT,
  Avatar,
  describeModel,
  isWorking,
  STATE_WORD,
} from "@/shell/agent-identity";
import { useEditor, useEditorState } from "@/shell/context";

/**
 * Who is here: people as circles, agents as rounded squares. Each agent
 * opens a small card naming its client, model and reasoning effort, with
 * Follow and its Activity.
 */
export function Presence({ className }: { className?: string }) {
  const { data } = useEditor();
  const agents = data.collaborators.filter((c) => c.kind === "agent");
  const people = data.collaborators.filter((c) => c.kind === "person");

  return (
    <ul
      aria-label="Who is here"
      className={cn("flex min-w-0 items-center -space-x-1", className)}
    >
      {agents.map((agent) => (
        <li key={agent.id} className="flex">
          <AgentPresence agent={agent} />
        </li>
      ))}
      {people.map((person) => (
        <li key={person.id} className="flex">
          <Tip label={person.name}>
            <span className="flex rounded-full ring-2 ring-island">
              <Avatar collaborator={person} />
            </span>
          </Tip>
        </li>
      ))}
    </ul>
  );
}

function AgentPresence({ agent }: { agent: Collaborator }) {
  const { actions } = useEditor();
  const following = useEditorState((s) => s.following === agent.id);
  const model = describeModel(agent);
  const slot = agent.colorSlot ?? 1;
  const status = `${agent.name}, ${STATE_WORD[agent.state].toLowerCase()}`;

  return (
    <Menu>
      <MenuTrigger
        aria-label={model ? `${status}, ${model}` : status}
        className={cn(
          "flex rounded-lg outline-none ring-2 ring-island transition-transform duration-150 ease-delight hover:-translate-y-0.5 focus-visible:ring-ring",
          following && "ring-iris",
        )}
      >
        <Avatar collaborator={agent} />
      </MenuTrigger>
      <MenuContent align="end" className="w-64">
        <div className="flex items-start gap-2.5 px-2 pt-2 pb-2.5">
          <Avatar collaborator={agent} />
          <div className="min-w-0 flex-1">
            <p className="truncate font-medium text-sm">{agent.name}</p>
            {agent.client && agent.client !== agent.name ? (
              <p className="truncate text-muted-foreground text-xs">
                via {agent.client}
              </p>
            ) : null}
            {model ? (
              <p className="truncate font-mono text-2xs text-muted-foreground">
                {model}
              </p>
            ) : null}
            <p className="mt-1 flex items-center gap-1.5 text-xs">
              <span
                className={cn(
                  "font-medium",
                  isWorking(agent) ? AGENT_TEXT[slot] : "text-muted-foreground",
                )}
              >
                {STATE_WORD[agent.state]}
              </span>
              {agent.activity ? (
                <span className="truncate text-muted-foreground">
                  {agent.activity}
                </span>
              ) : null}
            </p>
          </div>
        </div>
        <MenuSeparator />
        <MenuItem onClick={() => actions.follow(following ? null : agent.id)}>
          <Icon icon={Crosshair} />
          {following ? "Stop following" : `Follow ${agent.name}`}
        </MenuItem>
        <MenuItem onClick={() => actions.showRight("activity")}>
          <Icon icon={ListTree} />
          Show activity
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}
