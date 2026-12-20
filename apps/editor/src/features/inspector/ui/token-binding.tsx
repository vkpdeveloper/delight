import type { Variable, VariableId } from "@delight/protocol";
import { motion, useReducedMotion } from "motion/react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  compatibleVariables,
  findVariable,
  formatLiteral,
  type Resolution,
  resolveVariable,
  valuesByMode,
} from "../model/tokens";
import { durations, easings, seconds } from "../motion-tokens";
import { useInspector } from "./context";
import { InlineButton } from "./controls";

function resolutionText(resolution: Resolution): string {
  if (resolution.value !== undefined) return formatLiteral(resolution.value);
  return resolution.problem === "cycle" ? "Alias loop" : "No value";
}

function Swatch({ color }: { color: string }) {
  return (
    <span
      aria-hidden="true"
      className="size-3.5 shrink-0 rounded-sm inset-ring inset-ring-border"
      style={{ background: color }}
    />
  );
}

/**
 * A bound token: its name, the chain it resolves through, and its value in
 * every mode of its collection, with the mode the artboard shows marked.
 */
export function TokenBinding({
  variableId,
  label,
  disabled = false,
  onUnbind,
}: {
  variableId: VariableId;
  label: string;
  disabled?: boolean;
  onUnbind: () => void;
}) {
  const { library, artboard } = useInspector();
  const variable = findVariable(library, variableId);
  if (variable === undefined) {
    return (
      <div className="flex min-w-0 items-center justify-between gap-2 rounded-md bg-field px-2 py-1.5 text-xs">
        <span className="truncate text-destructive">Missing token</span>
        <InlineButton
          label={`Unbind ${label}`}
          disabled={disabled}
          onClick={onUnbind}
        >
          Unbind
        </InlineButton>
      </div>
    );
  }
  const current = resolveVariable(library, variable.id, artboard);
  const chain = current.chain.map((entry) => entry.name);
  const modes = valuesByMode(library, variable, artboard);
  return (
    <div
      data-token={variable.name}
      className="flex min-w-0 flex-col gap-1 rounded-md bg-field px-2 py-1.5"
    >
      <div className="flex min-w-0 items-center gap-2">
        {current.value?.kind === "color" ? (
          <Swatch color={current.value.value} />
        ) : null}
        <span className="min-w-0 flex-1 truncate font-mono text-xs">
          {variable.name}
        </span>
        <InlineButton
          label={`Unbind ${label} from ${variable.name}`}
          disabled={disabled}
          onClick={onUnbind}
        >
          Unbind
        </InlineButton>
      </div>
      {chain.length > 1 ? (
        <p
          className="truncate font-mono text-2xs text-muted-foreground"
          title={chain.join(" → ")}
        >
          {chain.join(" → ")}
        </p>
      ) : null}
      <dl className="flex min-w-0 flex-col gap-0.5 text-2xs">
        {modes.map((entry) => (
          <div
            key={entry.mode.id}
            data-mode={entry.mode.name}
            className="flex min-w-0 items-center justify-between gap-2"
          >
            <dt
              className={
                entry.current ? "text-foreground" : "text-muted-foreground"
              }
            >
              {entry.mode.name}
              {entry.current ? <span className="sr-only"> (shown)</span> : null}
            </dt>
            <dd className="flex min-w-0 items-center gap-1 font-mono">
              {entry.resolution.value?.kind === "color" ? (
                <Swatch color={entry.resolution.value.value} />
              ) : null}
              <span className="truncate">
                {resolutionText(entry.resolution)}
              </span>
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/**
 * The searchable list of tokens a property accepts, semantic tokens first,
 * each with its value in the shown mode. Escape calls `onClose` when given.
 */
export function TokenList({
  base,
  label,
  onPick,
  onClose,
}: {
  base: string;
  label: string;
  onPick: (variable: Variable) => void;
  onClose?: () => void;
}) {
  const { library, artboard } = useInspector();
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => {
    search.current?.focus();
  }, []);
  const needle = query.trim().toLowerCase();
  const variables = compatibleVariables(library, base).filter((variable) =>
    variable.name.toLowerCase().includes(needle),
  );
  const closeOnEscape = (event: KeyboardEvent) => {
    if (onClose !== undefined && event.key === "Escape") {
      event.preventDefault();
      onClose();
    }
  };
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <input
        ref={search}
        type="search"
        aria-label={`Search tokens for ${label.toLowerCase()}`}
        placeholder="Search tokens"
        value={query}
        className="h-7 w-full min-w-0 rounded-md bg-field px-2 text-xs outline-none focus-visible:focus-ring"
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={closeOnEscape}
      />
      {variables.length === 0 ? (
        <p className="px-1 py-1 text-2xs text-muted-foreground">
          No tokens match
        </p>
      ) : (
        <ScrollArea className="max-h-48">
          <ul
            aria-label={`Tokens for ${label.toLowerCase()}`}
            className="flex min-w-0 flex-col"
          >
            {variables.map((variable) => {
              const resolution = resolveVariable(
                library,
                variable.id,
                artboard,
              );
              return (
                <li key={variable.id} className="min-w-0">
                  <button
                    type="button"
                    className="flex h-7 w-full min-w-0 items-center gap-2 rounded-md px-1.5 text-left text-xs outline-none hover:bg-accent focus-visible:focus-ring"
                    onClick={() => onPick(variable)}
                    onKeyDown={closeOnEscape}
                  >
                    {resolution.value?.kind === "color" ? (
                      <Swatch color={resolution.value.value} />
                    ) : null}
                    <span className="min-w-0 flex-1 truncate font-mono">
                      {variable.name}
                    </span>
                    <span className="shrink-0 font-mono text-2xs text-muted-foreground">
                      {resolutionText(resolution)}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </ScrollArea>
      )}
    </div>
  );
}

/** Picks a token for a property, below its field. Escape closes it. */
export function TokenPicker({
  base,
  label,
  onPick,
  onClose,
}: {
  base: string;
  label: string;
  onPick: (variable: Variable) => void;
  onClose: () => void;
}) {
  const reduce = useReducedMotion() === true;
  return (
    <motion.div
      initial={reduce ? false : { opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{
        duration: reduce ? durations.instant : seconds(durations.fast),
        ease: easings.standard,
      }}
      className="col-span-2 min-w-0 rounded-lg border border-border bg-popover p-1.5 shadow-popover"
    >
      <TokenList base={base} label={label} onPick={onPick} onClose={onClose} />
    </motion.div>
  );
}
