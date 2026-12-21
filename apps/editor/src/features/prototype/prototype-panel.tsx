// The Prototype tab: what each layer does when people use it, as plain
// sentences you can open and change, and where flows start. Every change
// leaves as a write, so agents and people edit the same prototype.

import type {
  Artboard,
  ArtboardId,
  Interaction,
  Library,
  Node,
  NodeId,
  Op,
  Page,
  PageId,
} from "@delight/protocol";
import { ArrowDown, ArrowUp, Plus, Trash2, Workflow } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Section } from "@/components/ui/section";
import { Field, TextField } from "@/features/inspector/ui/controls";
import { cn } from "@/lib/utils";
import {
  type ActionContext,
  flowOp,
  flowProblem,
  interactionsOp,
  moved,
  newFlowName,
  newInteraction,
  problemWith,
  removeFlowOp,
  type ScreenGroup,
  screenGroups,
} from "./edit";
import { InteractionEditor } from "./interaction-editor";
import {
  describeInteraction,
  type FlowEntry,
  flowsOf,
  type PrototypeNames,
} from "./model";

export interface PrototypePanelProps {
  /** Selected layer and artboard ids. */
  selection: readonly string[];
  pages: readonly Page[];
  /** Every artboard in the project. */
  artboards: readonly Artboard[];
  /** A screen's layers, or undefined while they are on their way. */
  nodesOf(artboardId: ArtboardId): readonly Node[] | undefined;
  library: Library;
  /** The page on the canvas; its flows are listed first. */
  currentPageId?: PageId;
  onWrite(ops: Op[], label: string): void;
  /** Selects a layer or an artboard and brings it into view. */
  onSelect?(id: string): void;
  /** Unique per place the panel shows, for field ids. */
  idPrefix?: string;
}

interface Index {
  artboards: ReadonlyMap<ArtboardId, Artboard>;
  nodes: ReadonlyMap<NodeId, Node>;
  names: PrototypeNames;
}

function buildIndex(
  artboards: readonly Artboard[],
  nodesOf: (artboardId: ArtboardId) => readonly Node[] | undefined,
): Index {
  const byArtboard = new Map(
    artboards.map((artboard) => [artboard.id, artboard]),
  );
  const nodes = new Map<NodeId, Node>();
  for (const artboard of artboards) {
    for (const node of nodesOf(artboard.id) ?? []) nodes.set(node.id, node);
  }
  return {
    artboards: byArtboard,
    nodes,
    names: {
      screen: (id) => byArtboard.get(id)?.name,
      layer: (id) => nodes.get(id)?.name,
    },
  };
}

export function PrototypePanel({
  selection,
  pages,
  artboards,
  nodesOf,
  library,
  currentPageId,
  onWrite,
  onSelect,
  idPrefix = "prototype",
}: PrototypePanelProps) {
  const index = useMemo(
    () => buildIndex(artboards, nodesOf),
    [artboards, nodesOf],
  );
  const groups = useMemo(
    () => screenGroups(pages, artboards),
    [pages, artboards],
  );
  const flows = useMemo(() => flowsOf(pages, artboards), [pages, artboards]);

  const first = selection[0];
  const artboard =
    first !== undefined ? index.artboards.get(first as ArtboardId) : undefined;
  const node =
    first !== undefined && !artboard
      ? index.nodes.get(first as NodeId)
      : undefined;

  let body: ReactNode;
  if (selection.length > 1) {
    body = (
      <Quiet>
        Select one layer to see what it does, or one artboard to start a flow
        there.
      </Quiet>
    );
  } else if (node) {
    const screen = index.artboards.get(node.artboardId);
    body = (
      <LayerInteractions
        key={node.id}
        node={node}
        screen={screen}
        layers={nodesOf(node.artboardId) ?? [node]}
        library={library}
        groups={groups}
        names={index.names}
        idPrefix={idPrefix}
        onWrite={onWrite}
        onSelect={onSelect}
      />
    );
  } else if (artboard) {
    body = (
      <>
        <FlowSection
          key={artboard.id}
          artboard={artboard}
          flows={flows}
          idPrefix={idPrefix}
          onWrite={onWrite}
        />
        <ScreenInteractions
          artboard={artboard}
          nodes={nodesOf(artboard.id)}
          names={index.names}
          onSelect={onSelect}
        />
      </>
    );
  } else if (first !== undefined) {
    body = <Quiet>Loading the selected layer…</Quiet>;
  } else {
    body = (
      <FlowList
        flows={flows}
        pages={pages}
        currentPageId={currentPageId}
        onSelect={onSelect}
      />
    );
  }

  return (
    <section
      aria-label="Prototype"
      className="flex h-full w-full min-w-0 max-w-full flex-col text-[13px]"
    >
      <ScrollArea
        className="min-h-0 flex-1"
        contentClassName="flex min-w-0 flex-col"
      >
        {body}
      </ScrollArea>
    </section>
  );
}

function Quiet({ children }: { children: ReactNode }) {
  return (
    <p className="px-4 py-6 text-center text-muted-foreground text-xs">
      {children}
    </p>
  );
}

// ---- one layer's interactions

function LayerInteractions({
  node,
  screen,
  layers,
  library,
  groups,
  names,
  idPrefix,
  onWrite,
  onSelect,
}: {
  node: Node;
  screen: Artboard | undefined;
  layers: readonly Node[];
  library: Library;
  groups: readonly ScreenGroup[];
  names: PrototypeNames;
  idPrefix: string;
  onWrite: (ops: Op[], label: string) => void;
  onSelect?: (id: string) => void;
}) {
  const list = node.interactions ?? [];
  const [open, setOpen] = useState<number | null>(null);
  const context: ActionContext = {
    node,
    screens: groups.flatMap((group) => group.screens),
    layers,
    library,
  };
  const save = (next: Interaction[], label: string) => {
    onWrite([interactionsOp(node.id, next)], label);
  };
  const candidate = newInteraction(list, context);

  return (
    <>
      <header className="flex min-w-0 flex-col gap-0.5 border-border border-b px-3 py-3">
        <h2 className="min-w-0 truncate font-medium text-sm" title={node.name}>
          {node.name}
        </h2>
        {screen ? (
          <button
            type="button"
            className="self-start truncate rounded-sm text-2xs text-muted-foreground outline-none hover:text-foreground focus-visible:focus-ring"
            onClick={() => onSelect?.(screen.id)}
          >
            On {screen.name}
          </button>
        ) : null}
      </header>
      <Section title="Interactions">
        {list.length === 0 ? (
          <p className="text-muted-foreground text-xs">
            Nothing happens when people use this layer in Preview yet.
          </p>
        ) : (
          <ol className="flex min-w-0 flex-col gap-1" aria-label="Interactions">
            {list.map((interaction, position) => {
              const expanded = open === position;
              const sentence = describeInteraction(
                interaction,
                node.name,
                names,
              );
              const editorId = `${idPrefix}-${node.id}-${position}`;
              return (
                <li
                  // The list has no ids; order is the identity people see.
                  // biome-ignore lint/suspicious/noArrayIndexKey: see above
                  key={position}
                  className="flex min-w-0 flex-col gap-1"
                >
                  <div className="group/row flex min-w-0 items-start gap-0.5">
                    <button
                      type="button"
                      aria-expanded={expanded}
                      aria-controls={expanded ? editorId : undefined}
                      className={cn(
                        "min-w-0 flex-1 rounded-md px-1.5 py-1 text-left text-xs leading-snug outline-none transition-colors hover:bg-accent focus-visible:focus-ring",
                        expanded && "bg-accent",
                      )}
                      onClick={() => setOpen(expanded ? null : position)}
                    >
                      {sentence}
                    </button>
                    <div className="flex shrink-0 items-center opacity-60 transition-opacity focus-within:opacity-100 group-hover/row:opacity-100">
                      <IconButton
                        label="Move up"
                        icon={ArrowUp}
                        className="size-6"
                        disabled={position === 0}
                        onClick={() => {
                          save(
                            moved(list, position, -1),
                            "Reorder interactions",
                          );
                          if (expanded) setOpen(position - 1);
                        }}
                      />
                      <IconButton
                        label="Move down"
                        icon={ArrowDown}
                        className="size-6"
                        disabled={position === list.length - 1}
                        onClick={() => {
                          save(
                            moved(list, position, 1),
                            "Reorder interactions",
                          );
                          if (expanded) setOpen(position + 1);
                        }}
                      />
                      <IconButton
                        label="Remove interaction"
                        icon={Trash2}
                        className="size-6"
                        onClick={() => {
                          save(
                            list.filter((_, at) => at !== position),
                            "Remove interaction",
                          );
                          setOpen(null);
                        }}
                      />
                    </div>
                  </div>
                  {expanded ? (
                    <div id={editorId}>
                      <InteractionEditor
                        interaction={interaction}
                        context={context}
                        groups={groups}
                        idPrefix={editorId}
                        onChange={(next) => {
                          // Only a complete interaction is saved.
                          if (problemWith(next) !== undefined) return;
                          save(
                            list.map((item, at) =>
                              at === position ? next : item,
                            ),
                            "Edit interaction",
                          );
                        }}
                      />
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ol>
        )}
        <Button
          variant="secondary"
          size="sm"
          className="self-start"
          disabled={!candidate}
          title={
            candidate
              ? undefined
              : "This layer already has every quick start. Open one to change it."
          }
          onClick={() => {
            if (!candidate) return;
            save([...list, candidate], "Add interaction");
            setOpen(list.length);
          }}
        >
          <Icon icon={Plus} />
          Add interaction
        </Button>
      </Section>
    </>
  );
}

// ---- an artboard: its flow and what its layers do

function FlowSection({
  artboard,
  flows,
  idPrefix,
  onWrite,
}: {
  artboard: Artboard;
  flows: readonly FlowEntry[];
  idPrefix: string;
  onWrite: (ops: Op[], label: string) => void;
}) {
  const flow = artboard.flow;
  const id = (part: string) => `${idPrefix}-flow-${artboard.id}-${part}`;
  return (
    <>
      <header className="flex min-w-0 flex-col gap-0.5 border-border border-b px-3 py-3">
        <h2
          className="min-w-0 truncate font-medium text-sm"
          title={artboard.name}
        >
          {artboard.name}
        </h2>
        <p className="text-2xs text-muted-foreground">Screen</p>
      </header>
      <Section title="Flow">
        {flow ? (
          <>
            <Field label="Name" htmlFor={id("name")}>
              <TextField
                id={id("name")}
                label="Flow name"
                value={flow.name}
                validate={(text) => flowProblem(text, flow.description)}
                onCommit={(text) =>
                  onWrite(
                    [flowOp(artboard.id, text, flow.description)],
                    "Rename flow",
                  )
                }
              />
            </Field>
            <Field label="What it shows" htmlFor={id("description")}>
              <TextField
                id={id("description")}
                label="What the flow shows"
                value={flow.description}
                placeholder="Such as: paying for an order"
                validate={(text) => flowProblem(flow.name, text)}
                onCommit={(text) =>
                  onWrite(
                    [flowOp(artboard.id, flow.name, text)],
                    "Describe flow",
                  )
                }
              />
            </Field>
            <Button
              variant="destructive"
              size="sm"
              className="self-start"
              onClick={() =>
                onWrite([removeFlowOp(artboard.id)], "Remove flow")
              }
            >
              Remove flow
            </Button>
          </>
        ) : (
          <>
            <p className="text-muted-foreground text-xs">
              A flow is a named way through the prototype. Preview and agents
              can start one here.
            </p>
            <Button
              variant="secondary"
              size="sm"
              className="self-start"
              onClick={() =>
                onWrite(
                  [
                    flowOp(
                      artboard.id,
                      newFlowName(flows.map((item) => item.name)),
                      "",
                    ),
                  ],
                  "Start flow",
                )
              }
            >
              <Icon icon={Workflow} />
              Start a flow here
            </Button>
          </>
        )}
      </Section>
    </>
  );
}

function ScreenInteractions({
  artboard,
  nodes,
  names,
  onSelect,
}: {
  artboard: Artboard;
  nodes: readonly Node[] | undefined;
  names: PrototypeNames;
  onSelect?: (id: string) => void;
}) {
  const withInteractions = (nodes ?? []).filter(
    (node) => (node.interactions ?? []).length > 0,
  );
  return (
    <Section title="On this screen">
      {nodes === undefined ? (
        <p className="text-muted-foreground text-xs">
          Loading {artboard.name}…
        </p>
      ) : withInteractions.length === 0 ? (
        <p className="text-muted-foreground text-xs">
          No layer on this screen does anything yet. Select a layer to add an
          interaction.
        </p>
      ) : (
        <ul className="flex min-w-0 flex-col gap-1">
          {withInteractions.map((node) => (
            <li key={node.id}>
              <button
                type="button"
                className="flex w-full min-w-0 flex-col gap-0.5 rounded-md px-1.5 py-1 text-left outline-none transition-colors hover:bg-accent focus-visible:focus-ring"
                onClick={() => onSelect?.(node.id)}
              >
                <span className="truncate font-medium text-xs">
                  {node.name}
                </span>
                {(node.interactions ?? []).map((interaction, position) => (
                  <span
                    // biome-ignore lint/suspicious/noArrayIndexKey: interactions have no ids
                    key={position}
                    className="text-2xs text-muted-foreground leading-snug"
                  >
                    {describeInteraction(interaction, node.name, names)}
                  </span>
                ))}
              </button>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

// ---- nothing selected: the flows

function FlowList({
  flows,
  pages,
  currentPageId,
  onSelect,
}: {
  flows: readonly FlowEntry[];
  pages: readonly Page[];
  currentPageId?: PageId;
  onSelect?: (id: string) => void;
}) {
  if (flows.length === 0) {
    return (
      <Quiet>
        No flows yet. Select an artboard and start a flow there, so Preview and
        agents know where the prototype begins.
      </Quiet>
    );
  }
  const here = flows.filter((flow) => flow.pageId === currentPageId);
  const elsewhere = flows.filter((flow) => flow.pageId !== currentPageId);
  const pageName = (id: PageId) =>
    pages.find((page) => page.id === id)?.name ?? "Another page";
  return (
    <>
      <Section title="Flows on this page">
        {here.length === 0 ? (
          <p className="text-muted-foreground text-xs">
            None on this page. Select an artboard to start one.
          </p>
        ) : (
          <FlowRows flows={here} onSelect={onSelect} />
        )}
      </Section>
      {elsewhere.length > 0 ? (
        <Section title="Other pages">
          <FlowRows flows={elsewhere} onSelect={onSelect} pageName={pageName} />
        </Section>
      ) : null}
    </>
  );
}

function FlowRows({
  flows,
  onSelect,
  pageName,
}: {
  flows: readonly FlowEntry[];
  onSelect?: (id: string) => void;
  pageName?: (id: PageId) => string;
}) {
  return (
    <ul className="flex min-w-0 flex-col gap-1">
      {flows.map((flow) => (
        <li key={flow.artboardId}>
          <button
            type="button"
            className="flex w-full min-w-0 flex-col gap-0.5 rounded-md px-1.5 py-1 text-left outline-none transition-colors hover:bg-accent focus-visible:focus-ring"
            onClick={() => onSelect?.(flow.artboardId)}
          >
            <span className="truncate font-medium text-xs">{flow.name}</span>
            <span className="truncate text-2xs text-muted-foreground">
              Starts on {flow.screenName}
              {pageName ? ` · ${pageName(flow.pageId)}` : ""}
            </span>
            {flow.description ? (
              <span className="text-2xs text-muted-foreground leading-snug">
                {flow.description}
              </span>
            ) : null}
          </button>
        </li>
      ))}
    </ul>
  );
}
