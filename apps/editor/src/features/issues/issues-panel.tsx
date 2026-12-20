// The issue list: findings from Delight's rules, shadcn lint and rendered
// checks, filtered by where they are, their rule, severity, status and the
// agent whose change produced them. Each finding shows who made that change,
// reveals its element under the conditions it was found in, and offers a
// fix preview, a reference to send to an agent and an exception.

import type { IssueStatus, Severity } from "@delight/protocol";
import { AnimatePresence, motion } from "motion/react";
import { useId, useMemo, useState } from "react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ActorBadge } from "@/features/presence";
import { cn } from "@/lib/utils";
import { IssueRow } from "./issue-row";
import {
  checkLines,
  filterIssues,
  filterOptions,
  groupIssues,
  matchesFilters,
  statusCounts,
} from "./model";
import { listMotion, useIssuesMotion } from "./motion";
import type {
  FilterOption,
  IssueFilters,
  IssuesPanelProps,
  RenderActor,
} from "./types";

const STATUS_TABS: { value: IssueStatus | "unresolved"; label: string }[] = [
  { value: "unresolved", label: "To fix" },
  { value: "excepted", label: "Excepted" },
  { value: "resolved", label: "Resolved" },
];

const defaultRenderActor: RenderActor = (actor) => (
  <ActorBadge actor={actor} size="compact" />
);

function FilterSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string | undefined;
  options: FilterOption[];
  onChange: (value: string | undefined) => void;
}) {
  const id = useId();
  if (options.length < 2 && value === undefined) return null;
  return (
    <span className="inline-flex min-w-0 items-center gap-1">
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <select
        id={id}
        value={value ?? ""}
        onChange={(event) =>
          onChange(event.target.value === "" ? undefined : event.target.value)
        }
        className="h-7 min-w-0 max-w-40 truncate rounded-md bg-secondary px-2 text-xs inset-ring inset-ring-border outline-none focus-visible:focus-ring"
      >
        <option value="">{`Any ${label.toLowerCase()}`}</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {`${option.label} (${option.count})`}
          </option>
        ))}
      </select>
    </span>
  );
}

export function IssuesPanel({
  issues,
  actor,
  places,
  checks,
  canEdit = true,
  onReveal,
  onApplyFix,
  onRecordException,
  onSendToAgent,
  origin,
  renderActor = defaultRenderActor,
}: IssuesPanelProps) {
  const [filters, setFilters] = useState<IssueFilters>({});
  const { reduced } = useIssuesMotion();
  const status = filters.status ?? "unresolved";
  const counts = useMemo(() => statusCounts(issues), [issues]);
  const inStatus = useMemo(
    () => issues.filter((issue) => matchesFilters(issue, { status })),
    [issues, status],
  );
  const menus = useMemo(
    () => filterOptions(inStatus, places, actor),
    [inStatus, places, actor],
  );
  const shown = useMemo(() => filterIssues(issues, filters), [issues, filters]);
  const groups = useMemo(() => groupIssues(shown), [shown]);
  const lines = useMemo(() => checkLines(checks, issues), [checks, issues]);
  const set = (patch: Partial<IssueFilters>) =>
    setFilters((current) => ({ ...current, ...patch }));
  const filtered = Object.entries(filters).some(
    ([key, value]) => key !== "status" && value !== undefined,
  );

  return (
    <section
      aria-label="Issues"
      className="flex h-full min-h-0 flex-col"
      data-issues-panel=""
    >
      <div className="flex flex-col gap-2 border-border border-b px-3 py-2">
        <fieldset aria-label="Status" className="flex min-w-0 flex-wrap gap-1">
          {STATUS_TABS.map((tab) => (
            <button
              key={tab.value}
              type="button"
              aria-pressed={status === tab.value}
              onClick={() => set({ status: tab.value })}
              className="h-7 shrink-0 whitespace-nowrap rounded-md px-2 text-xs outline-none transition-colors hover:bg-accent focus-visible:focus-ring aria-pressed:bg-iris-soft aria-pressed:text-iris"
            >
              {tab.label}{" "}
              <span className="text-muted-foreground tabular-nums">
                {counts[tab.value]}
              </span>
            </button>
          ))}
        </fieldset>
        <div className="flex flex-wrap gap-1">
          <FilterSelect
            label="Page"
            value={filters.pageId}
            options={menus.pages}
            onChange={(pageId) => set({ pageId })}
          />
          <FilterSelect
            label="Artboard"
            value={filters.artboardId}
            options={menus.artboards}
            onChange={(artboardId) => set({ artboardId })}
          />
          <FilterSelect
            label="Component"
            value={filters.componentId}
            options={menus.components}
            onChange={(componentId) => set({ componentId })}
          />
          <FilterSelect
            label="Rule"
            value={filters.rule}
            options={menus.rules}
            onChange={(rule) => set({ rule })}
          />
          <FilterSelect
            label="Severity"
            value={filters.severity}
            options={menus.severities}
            onChange={(severity) =>
              set({ severity: severity as Severity | undefined })
            }
          />
        </div>
        {menus.authors.length > 0 ? (
          <fieldset
            aria-label="Changed by"
            className="flex min-w-0 flex-wrap items-center gap-1"
          >
            {menus.authors.map((option) => {
              const who = actor(option.value);
              if (who === undefined) return null;
              const pressed = filters.actorId === option.value;
              return (
                <span
                  key={option.value}
                  className="inline-flex items-center gap-0.5"
                  data-author-filter={option.value}
                >
                  <ActorBadge
                    actor={who}
                    size="compact"
                    pressed={pressed}
                    actionLabel={`Show findings on ${who.displayName}'s changes`}
                    onClick={() =>
                      set({ actorId: pressed ? undefined : option.value })
                    }
                  />
                  <span className="text-muted-foreground text-xs tabular-nums">
                    {option.count}
                  </span>
                </span>
              );
            })}
          </fieldset>
        ) : null}
        {filtered ? (
          <button
            type="button"
            onClick={() => setFilters({ status: filters.status })}
            className="self-start text-iris text-xs underline-offset-4 hover:underline"
          >
            Clear filters
          </button>
        ) : null}
      </div>

      {lines.length > 0 ? (
        <ul aria-label="Checks" className="flex flex-col gap-0.5 px-5 py-2">
          {lines.map((line) => (
            <li
              key={line.family}
              data-check={line.family}
              data-tone={line.tone}
              className={cn(
                "text-xs",
                line.tone === "failed" && "text-destructive",
                line.tone === "ok" && "text-muted-foreground",
                (line.tone === "pending" || line.tone === "unavailable") &&
                  "text-agent-2",
              )}
            >
              {line.text}
            </li>
          ))}
        </ul>
      ) : null}

      {groups.length === 0 ? (
        <p className="px-4 py-6 text-center text-muted-foreground text-xs">
          {issues.length === 0
            ? "No issues. Findings from lint and rendered checks show here."
            : "Nothing matches these filters."}
        </p>
      ) : (
        <ScrollArea className="min-h-0 flex-1">
          <ul className="flex flex-col gap-1 px-3 py-2">
            <AnimatePresence initial={false}>
              {groups.map((group) => (
                <motion.li
                  key={group.key}
                  layout="position"
                  {...listMotion(reduced)}
                  data-issue-id={group.lead.id}
                  data-rule={group.lead.rule}
                  data-status={group.lead.status}
                >
                  <IssueRow
                    group={group}
                    actor={actor}
                    places={places}
                    canEdit={canEdit}
                    origin={origin}
                    renderActor={renderActor}
                    onReveal={onReveal}
                    onApplyFix={onApplyFix}
                    onRecordException={onRecordException}
                    onSendToAgent={onSendToAgent}
                  />
                </motion.li>
              ))}
            </AnimatePresence>
          </ul>
        </ScrollArea>
      )}
    </section>
  );
}
