import { CircleAlert, CircleX, Info, LocateFixed } from "lucide-react";
import { Icon } from "@/components/ui/icon";
import { ScrollArea } from "@/components/ui/scroll-area";
import type { Issue, IssueSeverity } from "@/data/model";
import { ruleName } from "@/features/issues";
import { cn } from "@/lib/utils";
import { Avatar } from "@/shell/agent-identity";
import { useEditor } from "@/shell/context";

const SEVERITY = {
  error: { icon: CircleX, className: "text-destructive", word: "Error" },
  warning: { icon: CircleAlert, className: "text-agent-2", word: "Warning" },
  info: { icon: Info, className: "text-muted-foreground", word: "Note" },
} satisfies Record<IssueSeverity, unknown>;

const ORDER: Record<IssueSeverity, number> = { error: 0, warning: 1, info: 2 };

/** Lint and accessibility findings; each one can focus its layer. */
export function IssuesPanel() {
  const { data } = useEditor();
  const issues = [...data.issues].sort(
    (a, b) => ORDER[a.severity] - ORDER[b.severity],
  );

  if (issues.length === 0) {
    return (
      <p className="px-4 py-6 text-center text-muted-foreground text-xs">
        No issues. Findings from lint and accessibility checks show here.
      </p>
    );
  }

  return (
    <ScrollArea className="h-full">
      <ul className="flex flex-col gap-1 p-2">
        {issues.map((issue) => (
          <IssueRow key={issue.id} issue={issue} />
        ))}
      </ul>
    </ScrollArea>
  );
}

function IssueRow({ issue }: { issue: Issue }) {
  const { data, actions } = useEditor();
  const severity = SEVERITY[issue.severity];
  const actor = issue.actorId
    ? data.collaborators.find((c) => c.id === issue.actorId)
    : undefined;
  const conditions = [
    issue.width ? `${issue.width} px` : null,
    issue.mode ? (issue.mode === "dark" ? "Dark" : "Light") : null,
  ].filter(Boolean);

  return (
    <li>
      <button
        type="button"
        onClick={() => actions.focusNode(issue.nodeId)}
        className="group/issue flex w-full items-start gap-2 rounded-lg p-2 text-left outline-none transition-colors hover:bg-accent focus-visible:focus-ring"
      >
        <Icon
          icon={severity.icon}
          className={cn("mt-0.5", severity.className)}
        />
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="text-sm">
            <span className="sr-only">{severity.word}: </span>
            {issue.message}
          </span>
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-2xs text-muted-foreground">
            <span>{ruleName(issue.rule)}</span>
            {conditions.length > 0 ? (
              <span>{conditions.join(" · ")}</span>
            ) : null}
            {actor ? (
              <span className="flex items-center gap-1">
                <Avatar
                  collaborator={actor}
                  size="sm"
                  className="size-4 text-[9px]"
                />
                {actor.name}
              </span>
            ) : null}
          </span>
          {issue.suggestion ? (
            <span className="font-mono text-2xs text-foreground/80">
              {issue.suggestion}
            </span>
          ) : null}
        </span>
        <Icon
          icon={LocateFixed}
          className="mt-0.5 text-muted-foreground opacity-0 transition-opacity group-hover/issue:opacity-100 group-focus-visible/issue:opacity-100"
        />
      </button>
    </li>
  );
}
