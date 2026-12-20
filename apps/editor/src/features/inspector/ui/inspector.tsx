// The inspector: the properties of the selection, grouped in sections, at
// the active breakpoint. It fills the width its island gives it and never
// scrolls sideways; long values truncate and wide fields wrap to a full row.

import { BREAKPOINTS, type Node, type Op } from "@delight/protocol";
import { useState } from "react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { componentOf } from "../model/instance";
import { BREAKPOINT_ORDER } from "../model/props";
import { clampLabel } from "../model/values";
import { standInTailwind } from "../tailwind/stand-in";
import type { ActiveBreakpoint, InspectorProps } from "../types";
import { InspectorContext, type InspectorContextValue } from "./context";
import { SegmentedField } from "./controls";
import { InstanceSection } from "./instance-section";
import { LastEditedBy } from "./last-edited-by";
import {
  AccessibilitySection,
  AppearanceSection,
  AutoLayoutSection,
  ImageSection,
  LayoutSection,
  ShapeSection,
  TextSection,
} from "./sections";
import { TailwindSection } from "./tailwind-section";

const KIND_LABELS: Record<Node["kind"], string> = {
  frame: "Frame",
  group: "Group",
  text: "Text",
  shape: "Shape",
  image: "Image",
  instance: "Instance",
};

const BREAKPOINT_CHOICES = BREAKPOINT_ORDER.map((name) => ({
  value: name,
  label: name === "base" ? "Base" : name,
}));

function breakpointHint(breakpoint: ActiveBreakpoint): string {
  if (breakpoint === "base") return "Edits apply at every width";
  const width = BREAKPOINTS.find(([name]) => name === breakpoint)?.[1];
  return `Edits apply from ${width} px up`;
}

function isBreakpoint(value: string): value is ActiveBreakpoint {
  return BREAKPOINT_ORDER.some((name) => name === value);
}

/**
 * The kind shown beside the title, unless the name already says it: a
 * layer called "Frame" or "Frame 3" shows no second "Frame" next to it.
 */
function kindNote(node: Node): string | undefined {
  const kind = KIND_LABELS[node.kind];
  const name = node.name.trim().toLowerCase();
  const word = kind.toLowerCase();
  if (name === word || name.startsWith(`${word} `)) return undefined;
  return kind;
}

function every(nodes: readonly Node[], kind: Node["kind"]): boolean {
  return nodes.every((node) => node.kind === kind);
}

export function Inspector({
  nodes,
  artboard,
  library,
  getActor,
  getChildren,
  onEdit,
  renderActor,
  tailwind = standInTailwind,
  breakpoint: controlled,
  onBreakpointChange,
  onLocateDefinition,
  onSelectNode,
}: InspectorProps) {
  const [own, setOwn] = useState<ActiveBreakpoint>("base");
  const breakpoint = controlled ?? own;
  const changeBreakpoint = (next: string) => {
    if (!isBreakpoint(next)) return;
    if (controlled === undefined) setOwn(next);
    onBreakpointChange?.(next);
  };

  if (nodes.length === 0) {
    return (
      <section
        aria-label="Inspector"
        className="flex w-full min-w-0 max-w-full items-center justify-center px-3 py-6 text-xs text-muted-foreground"
      >
        <p>Select a layer to inspect it</p>
      </section>
    );
  }

  const emit = (ops: Op[], label: string) => {
    if (ops.length === 0) return;
    onEdit({ ops, label: clampLabel(label) });
  };
  const value: InspectorContextValue = {
    nodes,
    artboard,
    library,
    breakpoint,
    tailwind,
    getActor,
    getChildren,
    renderActor,
    onLocateDefinition,
    onSelectNode,
    emit,
  };

  const single = nodes.length === 1 ? nodes[0] : undefined;
  const groups = every(nodes, "group");
  const title = single?.name ?? `${nodes.length} layers`;
  const subtitle =
    single === undefined ? "Multiple selection" : kindNote(single);
  const selectionKey = nodes.map((node) => node.id).join(",");

  return (
    <InspectorContext.Provider value={value}>
      <section
        aria-label="Inspector"
        className="flex h-full w-full min-w-0 max-w-full flex-col text-[13px]"
      >
        <ScrollArea
          className="min-h-0 flex-1"
          contentClassName="flex min-w-0 flex-col"
        >
          <header className="flex min-w-0 flex-col gap-2 border-border border-b px-3 py-3">
            <div className="flex min-w-0 items-baseline justify-between gap-2">
              <h2
                className="min-w-0 truncate font-medium text-sm"
                title={title}
              >
                {title}
              </h2>
              {subtitle === undefined ? null : (
                <span className="shrink-0 text-2xs text-muted-foreground">
                  {subtitle}
                </span>
              )}
            </div>
            <div className="flex min-w-0 flex-col gap-1">
              <SegmentedField
                label="Breakpoint"
                value={breakpoint}
                options={BREAKPOINT_CHOICES}
                onChange={changeBreakpoint}
              />
              <p className="truncate text-2xs text-muted-foreground">
                {breakpointHint(breakpoint)}
              </p>
            </div>
          </header>
          <div key={selectionKey} className="flex min-w-0 flex-col">
            {single?.kind === "instance" ? (
              <InstanceSection
                node={single}
                definition={componentOf(library, single)}
              />
            ) : null}
            <LayoutSection />
            {every(nodes, "frame") ? <AutoLayoutSection /> : null}
            {groups ? null : (
              <AppearanceSection
                textOnly={nodes.some((node) => node.kind === "text")}
              />
            )}
            {every(nodes, "text") ? <TextSection /> : null}
            {every(nodes, "image") ? <ImageSection /> : null}
            {every(nodes, "shape") ? <ShapeSection /> : null}
            {groups ? null : (
              <AccessibilitySection image={every(nodes, "image")} />
            )}
            {single === undefined ? null : <TailwindSection node={single} />}
          </div>
          <LastEditedBy />
        </ScrollArea>
      </section>
    </InspectorContext.Provider>
  );
}
