// One row of the issue list: a finding, or every finding that shares one
// root cause, with who made the change and what can be done about it.

import type { Issue, Severity, SuggestedFix } from "@delight/protocol";
import { CircleAlert, CircleX, Info, LocateFixed } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { readableError } from "@/lib/readable-error";
import { cn } from "@/lib/utils";
import {
  agentReference,
  conditionChips,
  describeOp,
  exceptionOp,
  exceptionReaches,
  fixLabel,
  isUnresolved,
  locationText,
  REACH_WORD,
  ruleName,
  SEVERITY_WORD,
  STATUS_WORD,
  safeFix,
} from "./model";
import { drawerMotion, useIssuesMotion } from "./motion";
import type {
  ExceptionReach,
  IssueGroup,
  IssuesPanelProps,
  RenderActor,
} from "./types";

const SEVERITY_ICON = {
  blocking: { icon: CircleX, className: "text-destructive" },
  warning: { icon: CircleAlert, className: "text-agent-2" },
  suggestion: { icon: Info, className: "text-muted-foreground" },
} satisfies Record<Severity, unknown>;

type Open = "none" | "fix" | "exception";

type RowProp =
  | "actor"
  | "places"
  | "origin"
  | "onReveal"
  | "onApplyFix"
  | "onRecordException"
  | "onSendToAgent";

export interface IssueRowProps extends Pick<IssuesPanelProps, RowProp> {
  group: IssueGroup;
  canEdit: boolean;
  renderActor: RenderActor;
}

function message(error: unknown): string {
  return readableError(error, "That didn't go through. Try again.");
}

export function IssueRow({
  group,
  actor,
  places,
  canEdit,
  origin,
  renderActor,
  onReveal,
  onApplyFix,
  onRecordException,
  onSendToAgent,
}: IssueRowProps) {
  const issue = group.lead;
  const { reduced } = useIssuesMotion();
  const [open, setOpen] = useState<Open>("none");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [sent, setSent] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const severity = SEVERITY_ICON[issue.severity];
  const author =
    issue.changeAuthor === undefined ? undefined : actor(issue.changeAuthor);
  const where = locationText(issue, places);
  const chips = conditionChips(issue, places);
  const fix = safeFix(issue);
  const actionable = canEdit && isUnresolved(issue);
  const others = group.issues.slice(1);

  const reveal = (target: Issue) =>
    onReveal({
      issue: target,
      pageId: target.pageId,
      artboardId: target.artboardId,
      nodeId: target.nodeId,
      conditions: target.conditions,
    });

  const run = async (work: () => Promise<void> | void) => {
    setBusy(true);
    setError(undefined);
    try {
      await work();
      setOpen("none");
    } catch (failure) {
      setError(message(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <article
      aria-label={`${SEVERITY_WORD[issue.severity]}: ${issue.message}`}
      className="flex flex-col gap-1.5 rounded-lg p-2 hover:bg-accent/50"
    >
      <div className="flex items-start gap-2">
        <Icon
          icon={severity.icon}
          className={cn("mt-0.5 shrink-0", severity.className)}
        />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <button
            type="button"
            onClick={() => reveal(issue)}
            aria-label={`Show ${where === "" ? "this finding" : where}`}
            data-reveal=""
            className="group/reveal flex min-w-0 items-start gap-1 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="min-w-0 flex-1">{issue.message}</span>
            <Icon
              icon={LocateFixed}
              className="mt-0.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/reveal:opacity-100"
            />
          </button>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground text-xs">
            <span data-rule-name="">{ruleName(issue.rule)}</span>
            {issue.status !== "open" ? (
              <span data-status-word="">{STATUS_WORD[issue.status]}</span>
            ) : null}
            {where === "" ? null : <span className="truncate">{where}</span>}
          </div>
          {chips.length > 0 ? (
            <ul
              aria-label="Found under"
              className="flex flex-wrap gap-1"
              data-conditions=""
            >
              {chips.map((chip) => (
                <li
                  key={chip}
                  className="rounded-sm bg-secondary px-1.5 py-0.5 text-xs ring-1 ring-border"
                >
                  {chip}
                </li>
              ))}
            </ul>
          ) : null}
          {author === undefined ? null : (
            <div
              className="flex items-center gap-1 text-muted-foreground text-xs"
              data-change-author={author.id}
            >
              <span>Changed by</span>
              {renderActor(author)}
            </div>
          )}
          {others.length > 0 ? (
            <div className="flex flex-col gap-0.5 text-xs">
              <button
                type="button"
                aria-expanded={showAll}
                onClick={() => setShowAll((value) => !value)}
                className="self-start text-iris underline-offset-4 hover:underline"
              >
                {`Same cause on ${others.length} more ${others.length === 1 ? "element" : "elements"}`}
              </button>
              {showAll ? (
                <ul className="flex flex-col gap-0.5 pl-2">
                  {others.map((other) => (
                    <li key={other.id}>
                      <button
                        type="button"
                        onClick={() => reveal(other)}
                        className="text-left underline-offset-4 hover:underline"
                      >
                        {locationText(other, places) || other.message}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
          {actionable ? (
            <div className="flex flex-wrap gap-1" data-actions="">
              {fix === undefined ? null : (
                <Button
                  variant="secondary"
                  size="xs"
                  aria-expanded={open === "fix"}
                  onClick={() => setOpen(open === "fix" ? "none" : "fix")}
                >
                  Preview fix
                </Button>
              )}
              <Button
                variant="ghost"
                size="xs"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    await onSendToAgent(issue, agentReference(issue, origin));
                    setSent(true);
                  })
                }
              >
                {sent ? "Reference copied" : "Send to agent"}
              </Button>
              <Button
                variant="ghost"
                size="xs"
                aria-expanded={open === "exception"}
                onClick={() =>
                  setOpen(open === "exception" ? "none" : "exception")
                }
              >
                Record exception
              </Button>
            </div>
          ) : null}
          <AnimatePresence initial={false}>
            {open === "fix" && fix !== undefined ? (
              <motion.div key="fix" {...drawerMotion(reduced)}>
                <FixPreview
                  issue={issue}
                  fix={fix}
                  places={places}
                  busy={busy}
                  onApply={() => run(() => onApplyFix(issue, fix))}
                  onCancel={() => setOpen("none")}
                />
              </motion.div>
            ) : null}
            {open === "exception" ? (
              <motion.div key="exception" {...drawerMotion(reduced)}>
                <ExceptionForm
                  issue={issue}
                  busy={busy}
                  onSave={(op) => run(() => onRecordException(issue, op))}
                  onCancel={() => setOpen("none")}
                />
              </motion.div>
            ) : null}
          </AnimatePresence>
          {error === undefined ? null : (
            <p role="alert" className="text-destructive text-xs">
              {error}
            </p>
          )}
        </div>
      </div>
    </article>
  );
}

function FixPreview({
  issue,
  fix,
  places,
  busy,
  onApply,
  onCancel,
}: {
  issue: Issue;
  fix: SuggestedFix;
  places: IssueRowProps["places"];
  busy: boolean;
  onApply: () => void;
  onCancel: () => void;
}) {
  return (
    <fieldset
      aria-label={`Fix for ${ruleName(issue.rule).toLowerCase()}`}
      data-fix-preview=""
      className="flex min-w-0 flex-col gap-1.5 rounded-md bg-secondary p-2 text-xs ring-1 ring-border"
    >
      <p className="font-medium">{fixLabel(fix)}</p>
      <ul className="flex list-disc flex-col gap-0.5 pl-4 text-muted-foreground">
        {fix.ops.map((op, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: ops have no IDs and never reorder within one fix
          <li key={index}>{describeOp(op, places)}</li>
        ))}
      </ul>
      <div className="flex gap-1">
        <Button size="xs" disabled={busy} onClick={onApply}>
          Apply fix
        </Button>
        <Button variant="ghost" size="xs" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </fieldset>
  );
}

function ExceptionForm({
  issue,
  busy,
  onSave,
  onCancel,
}: {
  issue: Issue;
  busy: boolean;
  onSave: (op: NonNullable<ReturnType<typeof exceptionOp>>) => void;
  onCancel: () => void;
}) {
  const reaches = exceptionReaches(issue);
  const [reach, setReach] = useState<ExceptionReach>(reaches[0] ?? "layer");
  const [reason, setReason] = useState("");
  const reasonId = useId();
  const op = exceptionOp(issue, reach, reason);
  return (
    <form
      aria-label={`Exception for ${ruleName(issue.rule).toLowerCase()}`}
      data-exception-form=""
      className="flex flex-col gap-1.5 rounded-md bg-secondary p-2 text-xs ring-1 ring-border"
      onSubmit={(event) => {
        event.preventDefault();
        if (op !== undefined) onSave(op);
      }}
    >
      <fieldset className="flex flex-wrap gap-2">
        <legend className="sr-only">Applies to</legend>
        {reaches.map((value) => (
          <label key={value} className="inline-flex items-center gap-1">
            <input
              type="radio"
              name={`reach-${issue.id}`}
              value={value}
              checked={reach === value}
              onChange={() => setReach(value)}
            />
            {REACH_WORD[value]}
          </label>
        ))}
      </fieldset>
      <label htmlFor={reasonId} className="text-muted-foreground">
        Why this is fine here
      </label>
      <textarea
        id={reasonId}
        value={reason}
        onChange={(event) => setReason(event.target.value)}
        rows={2}
        required
        className="rounded-md bg-background p-1.5 text-xs ring-1 ring-border outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
      <p className="text-muted-foreground">
        It opens again if this element changes.
      </p>
      <div className="flex gap-1">
        <Button type="submit" size="xs" disabled={busy || op === undefined}>
          Save exception
        </Button>
        <Button variant="ghost" size="xs" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
