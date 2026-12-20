// The two looks back: one version read-only, and two versions side by side.
// Both sit over the canvas while the live design carries on underneath, so
// others keep editing and the way back is always one press away. They come
// and go on the motion tokens, as opacity and a short rise only.

import type { ArtboardId, Checkpoint, VersionRef } from "@delight/protocol";
import { motion } from "motion/react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select } from "@/components/ui/select";
import { ActorBadge } from "@/features/presence";
import { cn } from "@/lib/utils";
import { durations, tweenTransition, useReducedMotion } from "@/motion";
import { formatTime } from "@/panels/time";
import { ArtboardView, MissingArtboard } from "./artboard-view";
import {
  type Conditions,
  ConditionsBar,
  DEFAULT_CONDITIONS,
  widthFor,
} from "./conditions";
import type { HistoryController, HistoryState } from "./store";
import type { HistoryHost } from "./types";
import { useCurrentDesign } from "./use-history";
import {
  CHANGE_WORDS,
  changedDefinitions,
  findArtboard,
  fromCheckpoint,
  orderedArtboards,
  type VersionSource,
  versionSource,
} from "./versions";

/** The overlay's enter and exit, from the motion tokens. */
function useViewMotion() {
  const reduced = useReducedMotion();
  return useMemo(
    () =>
      reduced
        ? {
            initial: { opacity: 0 },
            animate: { opacity: 1, transition: { duration: 0 } },
            exit: { opacity: 0, transition: { duration: 0 } },
          }
        : {
            initial: { opacity: 0, y: 8 },
            animate: {
              opacity: 1,
              y: 0,
              transition: tweenTransition(durations.slow, "emphasized"),
            },
            exit: {
              opacity: 0,
              y: 8,
              transition: tweenTransition(durations.base, "exit"),
            },
          },
    [reduced],
  );
}

function ViewFrame({
  label,
  kind,
  header,
  children,
}: {
  label: string;
  kind: "checkpoint" | "compare";
  header: ReactNode;
  children: ReactNode;
}) {
  const preset = useViewMotion();
  return (
    <motion.section
      aria-label={label}
      data-history-view={kind}
      className="fixed inset-0 z-30 flex flex-col bg-background"
      {...preset}
    >
      <header className="flex shrink-0 flex-wrap items-center gap-2 border-b bg-island px-4 py-2.5">
        {header}
      </header>
      <ScrollArea horizontal className="min-h-0 flex-1" contentClassName="p-4">
        {children}
      </ScrollArea>
    </motion.section>
  );
}

function RestoredElsewhere({
  state,
  controller,
}: {
  state: HistoryState;
  controller: HistoryController;
}) {
  if (!state.restoredElsewhere) return null;
  return (
    <p
      role="status"
      className="flex w-full items-center gap-2 rounded-md bg-iris-soft px-2.5 py-1.5 text-xs"
    >
      Someone restored a version while you were looking. Back to current shows
      it.
      <Button
        variant="link"
        size="xs"
        className="ml-auto"
        onClick={controller.dismissRestoredNotice}
      >
        Dismiss
      </Button>
    </p>
  );
}

function Author({ checkpoint }: { checkpoint: Checkpoint | undefined }) {
  if (!checkpoint) return null;
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground text-xs">
      <ActorBadge actor={checkpoint.author} size="compact" />
      <time dateTime={checkpoint.createdAt} className="tabular-nums">
        {formatTime(checkpoint.createdAt)}
      </time>
    </span>
  );
}

function ArtboardPicker({
  artboards,
  value,
  onChange,
  marks,
}: {
  artboards: { id: ArtboardId; name: string }[];
  value: ArtboardId | undefined;
  onChange(id: ArtboardId): void;
  marks?: ReadonlyMap<ArtboardId, string>;
}) {
  if (artboards.length === 0 || !value) return null;
  return (
    <Select
      label="Artboard"
      value={value}
      options={artboards.map((a) => ({
        value: a.id,
        label: marks?.get(a.id) ? `${a.name} · ${marks.get(a.id)}` : a.name,
      }))}
      onValueChange={(id) => onChange(id as ArtboardId)}
      className="w-56"
    />
  );
}

function Side({
  source,
  artboardId,
  conditions,
  host,
  absentMessage,
}: {
  source: VersionSource;
  artboardId: ArtboardId | undefined;
  conditions: Conditions;
  host: HistoryHost;
  absentMessage: string;
}) {
  if (source.status === "loading") {
    return <MissingArtboard message={`Loading ${source.label}…`} />;
  }
  if (source.status === "failed") {
    return (
      <MissingArtboard
        message={source.message ?? "Couldn't load this version."}
      />
    );
  }
  const found = findArtboard(source, artboardId);
  if (!found || !source.library)
    return <MissingArtboard message={absentMessage} />;
  if (!found.nodes)
    return <MissingArtboard message={`Loading ${found.artboard.name}…`} />;
  return (
    <ArtboardView
      label={`${found.artboard.name} in ${source.label}`}
      artboard={found.artboard}
      nodes={found.nodes}
      library={source.library}
      width={widthFor(conditions.width, found.artboard.width)}
      modes={conditions.modes}
      assetUrl={
        host.assetUrl
          ? (assetId) => host.assetUrl?.(assetId, source.checkpointId)
          : undefined
      }
    />
  );
}

// ---- one version, read-only

export function HistoricalView({
  host,
  controller,
  state,
}: {
  host: HistoryHost;
  controller: HistoryController;
  state: HistoryState;
}) {
  const view = state.view;
  const checkpointId =
    view.kind === "checkpoint" ? view.checkpointId : undefined;
  const checkpoint = state.checkpoints.find((c) => c.id === checkpointId);
  const name = checkpoint?.name ?? "Saved version";
  const source = fromCheckpoint(
    checkpointId ? state.contents.get(checkpointId) : undefined,
    name,
    checkpointId,
  );
  const artboards = orderedArtboards(source);
  const [artboardId, setArtboardId] = useState<ArtboardId | undefined>();
  const [conditions, setConditions] = useState<Conditions>(DEFAULT_CONDITIONS);
  const shown = artboardId ?? artboards[0]?.artboard.id;

  if (!checkpointId) return null;
  return (
    <ViewFrame
      kind="checkpoint"
      label={`${name}, read-only`}
      header={
        <>
          <h2 className="font-medium text-sm">{name}</h2>
          <Badge tone="iris">Read-only</Badge>
          <Author checkpoint={checkpoint} />
          <div className="ml-auto flex items-center gap-1.5">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => controller.compare(checkpointId)}
            >
              Compare with current
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => controller.startRestore(checkpointId)}
            >
              Restore…
            </Button>
            <Button size="sm" onClick={controller.back} autoFocus>
              Back to current
            </Button>
          </div>
          <RestoredElsewhere state={state} controller={controller} />
          <div className="flex w-full flex-wrap items-center gap-2">
            <ArtboardPicker
              artboards={artboards.map((a) => ({
                id: a.artboard.id,
                name: a.artboard.name,
              }))}
              value={shown}
              onChange={setArtboardId}
            />
            <ConditionsBar
              value={conditions}
              onChange={setConditions}
              libraries={source.library ? [source.library] : []}
            />
            {shown ? (
              <Button
                variant="ghost"
                size="sm"
                className="ml-auto"
                onClick={() => controller.startRecover(checkpointId, shown)}
              >
                Bring back this artboard…
              </Button>
            ) : null}
          </div>
        </>
      }
    >
      <p className="mb-3 text-muted-foreground text-xs">
        This is how the design looked when {name} was saved. Others can keep
        editing the current design while you look.
      </p>
      <div className="mx-auto max-w-[1600px]">
        <Side
          source={source}
          artboardId={shown}
          conditions={conditions}
          host={host}
          absentMessage="This version has no artboards."
        />
      </div>
    </ViewFrame>
  );
}

// ---- two versions side by side

function versionName(ref: VersionRef, state: HistoryState): string {
  if (ref.kind === "current") return "Current";
  return (
    state.checkpoints.find((c) => c.id === ref.checkpointId)?.name ??
    "Saved version"
  );
}

export function CompareView({
  host,
  controller,
  state,
}: {
  host: HistoryHost;
  controller: HistoryController;
  state: HistoryState;
}) {
  const current = useCurrentDesign(host);
  const view = state.view;
  const from: VersionRef | undefined =
    view.kind === "compare"
      ? { kind: "checkpoint", checkpointId: view.checkpointId }
      : undefined;
  const to: VersionRef | undefined =
    view.kind === "compare" ? view.against : undefined;
  const nameOf = (id: string) =>
    state.checkpoints.find((c) => c.id === id)?.name ?? "Saved version";

  const left = from
    ? versionSource(from, current, state.contents, nameOf)
    : undefined;
  const right = to
    ? versionSource(to, current, state.contents, nameOf)
    : undefined;
  const comparison =
    state.comparison?.status === "ready" ? state.comparison.value : undefined;

  // Every artboard on either side, changed ones first, so the picker opens
  // on something that differs.
  const marks = new Map<ArtboardId, string>(
    (comparison?.artboards ?? []).map((a) => [
      a.artboardId,
      CHANGE_WORDS[a.change],
    ]),
  );
  const all = new Map<ArtboardId, string>();
  for (const source of [left, right]) {
    for (const a of source ? orderedArtboards(source) : []) {
      if (!all.has(a.artboard.id)) all.set(a.artboard.id, a.artboard.name);
    }
  }
  for (const a of comparison?.artboards ?? []) {
    if (!all.has(a.artboardId)) all.set(a.artboardId, a.name);
  }
  const choices = [...all.entries()]
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => Number(marks.has(b.id)) - Number(marks.has(a.id)));

  const [artboardId, setArtboardId] = useState<ArtboardId | undefined>();
  const [conditions, setConditions] = useState<Conditions>(DEFAULT_CONDITIONS);
  const shown = artboardId && all.has(artboardId) ? artboardId : choices[0]?.id;

  // A comparison against the live design needs that artboard's nodes.
  useEffect(() => {
    if (shown && to?.kind === "current") host.watchArtboards?.([shown]);
  }, [host, shown, to?.kind]);

  if (!from || !to || !left || !right) return null;
  const leftName = versionName(from, state);
  const rightName = versionName(to, state);
  const definitions = comparison
    ? changedDefinitions(comparison, [right.library, left.library])
    : { components: [], variables: [] };
  const checkpointId =
    from.kind === "checkpoint" ? from.checkpointId : undefined;
  const checkpoint = state.checkpoints.find((c) => c.id === checkpointId);

  // Both sides at one width: the left artboard's saved width unless a width
  // is chosen, so a resized artboard still lines up.
  const leftBoard = findArtboard(left, shown);
  const rightBoard = findArtboard(right, shown);
  const savedWidth = (leftBoard ?? rightBoard)?.artboard.width ?? 1440;
  const matched: Conditions =
    conditions.width === "saved"
      ? { ...conditions, width: `${savedWidth}` }
      : conditions;

  return (
    <ViewFrame
      kind="compare"
      label={`Comparing ${leftName} with ${rightName}`}
      header={
        <>
          <h2 className="font-medium text-sm">
            {leftName} <span className="text-muted-foreground">and</span>{" "}
            {rightName}
          </h2>
          <Author checkpoint={checkpoint} />
          <div className="ml-auto flex items-center gap-1.5">
            {checkpointId ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => controller.startRestore(checkpointId)}
              >
                Restore {leftName}…
              </Button>
            ) : null}
            <Button size="sm" onClick={controller.back} autoFocus>
              Back to current
            </Button>
          </div>
          <RestoredElsewhere state={state} controller={controller} />
          <div className="flex w-full flex-wrap items-center gap-2">
            <ArtboardPicker
              artboards={choices}
              value={shown}
              onChange={setArtboardId}
              marks={marks}
            />
            <ConditionsBar
              value={conditions}
              onChange={setConditions}
              libraries={[right.library, left.library].filter(
                (l) => l !== undefined,
              )}
            />
          </div>
        </>
      }
    >
      <ChangeSummary
        state={state}
        components={definitions.components}
        variables={definitions.variables}
      />
      <div
        className="grid grid-cols-1 gap-4 lg:grid-cols-2"
        data-compare-sides=""
      >
        {[
          { source: left, name: leftName, board: leftBoard, side: "from" },
          { source: right, name: rightName, board: rightBoard, side: "to" },
        ].map(({ source, name, board, side }) => (
          <div
            key={side}
            className="flex min-w-0 flex-col gap-2"
            data-compare-side={side}
          >
            <h3 className="flex items-center gap-2 font-medium text-xs">
              {name}
              {shown && marks.get(shown) ? (
                <span className="text-muted-foreground">
                  {board ? marks.get(shown) : null}
                </span>
              ) : null}
            </h3>
            <Side
              source={source}
              artboardId={shown}
              conditions={matched}
              host={host}
              absentMessage={`Not in ${name}.`}
            />
          </div>
        ))}
      </div>
    </ViewFrame>
  );
}

function ChangeSummary({
  state,
  components,
  variables,
}: {
  state: HistoryState;
  components: string[];
  variables: string[];
}) {
  const entry = state.comparison;
  if (!entry || entry.status === "loading") {
    return (
      <p className="mb-3 text-muted-foreground text-xs">
        Finding what changed…
      </p>
    );
  }
  if (entry.status === "failed") {
    return (
      <p role="alert" className="mb-3 text-destructive text-xs">
        {entry.message}
      </p>
    );
  }
  const artboards = entry.value?.artboards ?? [];
  if (
    artboards.length === 0 &&
    components.length === 0 &&
    variables.length === 0
  ) {
    return (
      <p className="mb-3 text-muted-foreground text-xs">
        These versions are the same.
      </p>
    );
  }
  return (
    <dl
      className="mb-4 grid gap-x-4 gap-y-1 text-xs sm:grid-cols-[auto_1fr]"
      aria-label="What changed"
    >
      {artboards.length ? (
        <>
          <dt className="text-muted-foreground">Artboards</dt>
          <dd className="flex flex-wrap gap-1">
            {artboards.map((a) => (
              <span
                key={a.artboardId}
                className={cn("rounded bg-muted px-1.5 py-0.5")}
                data-change={a.change}
              >
                {a.name}: {CHANGE_WORDS[a.change].toLowerCase()}
              </span>
            ))}
          </dd>
        </>
      ) : null}
      {components.length ? (
        <>
          <dt className="text-muted-foreground">Components</dt>
          <dd>{components.join(", ")}</dd>
        </>
      ) : null}
      {variables.length ? (
        <>
          <dt className="text-muted-foreground">Tokens</dt>
          <dd>{variables.join(", ")}</dd>
        </>
      ) : null}
    </dl>
  );
}
