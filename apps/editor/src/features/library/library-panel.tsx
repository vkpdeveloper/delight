import type { ComponentDefinition } from "@delight/protocol";
import {
  AnimatePresence,
  LayoutGroup,
  MotionConfig,
  motion,
  useReducedMotion,
} from "motion/react";
import { type DragEvent, useId, useMemo, useState } from "react";
import { cn } from "@/lib/utils";
import { writeComponentDrag } from "./drag";
import { defaultVariants, instanceInsertOp } from "./insert";
import { listLayoutTransition, sectionMotion } from "./motion";
import type { LibraryPanelProps, SpecimenCell } from "./types";
import { Badge, Button, plural, SearchField } from "./ui";

/** Whether a component matches a search, by name, description or option. */
export function componentMatches(
  component: ComponentDefinition,
  query: string,
): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return true;
  }
  const haystack = [
    component.name,
    component.description,
    component.source.registryItem ?? "",
    ...component.variants.flatMap((axis) => [
      axis.name,
      ...axis.options.map((option) => option.name),
    ]),
  ]
    .join(" ")
    .toLowerCase();
  return needle.split(/\s+/).every((word) => haystack.includes(word));
}

/**
 * The left panel's component list: search, variants, drag onto an artboard,
 * keyboard insert at the current target, and locate or edit a definition.
 */
export function LibraryPanel(props: LibraryPanelProps) {
  return (
    <MotionConfig reducedMotion="user">
      <LibraryPanelInner {...props} />
    </MotionConfig>
  );
}

function LibraryPanelInner({
  library,
  insertTarget,
  onInsert,
  onLocateDefinition,
  onEditComponent,
  onOpenTokens,
  renderPreview,
}: LibraryPanelProps) {
  const reduced = useReducedMotion() ?? false;
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [announcement, setAnnouncement] = useState("");

  const components = useMemo(
    () =>
      library.components
        .filter((component) => componentMatches(component, query))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [library.components, query],
  );

  const insert = (
    component: ComponentDefinition,
    variants?: Record<string, string>,
  ) => {
    if (!insertTarget) {
      return;
    }
    onInsert(instanceInsertOp(component, insertTarget, { variants }));
    const chosen = Object.values(defaultVariants(component, variants)).join(
      ", ",
    );
    setAnnouncement(
      chosen
        ? `Inserted ${component.name} (${chosen}).`
        : `Inserted ${component.name}.`,
    );
  };

  const toggle = (id: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });

  return (
    <section
      aria-label="Components"
      className="flex min-h-0 flex-col gap-2 p-2"
    >
      <SearchField
        label="Search components"
        value={query}
        onChange={setQuery}
      />
      <p className="px-1 text-2xs text-muted-foreground">
        {query
          ? `${plural(components.length, "component")} match`
          : plural(components.length, "component")}
        {insertTarget
          ? null
          : ". Select an artboard to insert with the keyboard."}
      </p>
      <LayoutGroup>
        <ul aria-label="Component list" className="flex flex-col gap-0.5">
          <AnimatePresence initial={false}>
            {components.map((component) => (
              <motion.li
                key={component.id}
                layout="position"
                transition={listLayoutTransition(reduced)}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
              >
                <ComponentRow
                  component={component}
                  open={expanded.has(component.id)}
                  onToggle={() => toggle(component.id)}
                  canInsert={insertTarget !== undefined}
                  onInsert={(variants) => insert(component, variants)}
                  onLocate={() => onLocateDefinition(component)}
                  onEdit={
                    onEditComponent
                      ? () => onEditComponent(component.id)
                      : undefined
                  }
                  renderPreview={renderPreview}
                  reduced={reduced}
                />
              </motion.li>
            ))}
          </AnimatePresence>
        </ul>
      </LayoutGroup>
      {components.length === 0 ? (
        <p className="px-1 text-xs text-muted-foreground">
          No components match “{query.trim()}”.
        </p>
      ) : null}
      {onOpenTokens ? (
        <Button variant="ghost" className="self-start" onClick={onOpenTokens}>
          Open tokens
        </Button>
      ) : null}
      <output className="sr-only">{announcement}</output>
    </section>
  );
}

function ComponentRow({
  component,
  open,
  onToggle,
  canInsert,
  onInsert,
  onLocate,
  onEdit,
  renderPreview,
  reduced,
}: {
  component: ComponentDefinition;
  open: boolean;
  onToggle: () => void;
  canInsert: boolean;
  onInsert: (variants?: Record<string, string>) => void;
  onLocate: () => void;
  onEdit?: () => void;
  renderPreview?: LibraryPanelProps["renderPreview"];
  reduced: boolean;
}) {
  const bodyId = useId();
  const startDrag = (event: DragEvent, variants?: Record<string, string>) => {
    writeComponentDrag(event.dataTransfer, {
      componentId: component.id,
      variants: defaultVariants(component, variants),
    });
  };
  const previewCell: SpecimenCell = {
    key: "thumbnail",
    variants: defaultVariants(component),
    state: "rest",
    content: "short",
  };

  return (
    <div
      data-component-id={component.id}
      className="flex flex-col rounded-md hover:bg-accent/60"
    >
      <div className="flex items-center gap-1 pr-1">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={bodyId}
          draggable
          onDragStart={(event) => startDrag(event)}
          onClick={onToggle}
          className="flex h-7 min-w-0 flex-1 cursor-grab items-center gap-1.5 rounded-md px-1.5 text-left text-sm focus-visible:outline-2 focus-visible:outline-ring active:cursor-grabbing"
        >
          <motion.span
            aria-hidden="true"
            className="inline-block text-muted-foreground"
            animate={{ rotate: open ? 90 : 0 }}
            transition={reduced ? { duration: 0 } : { duration: 0.12 }}
          >
            ›
          </motion.span>
          <span className="truncate font-medium">{component.name}</span>
          {component.variants.length > 0 ? (
            <span className="text-2xs text-muted-foreground">
              {plural(component.variants.length, "variant")}
            </span>
          ) : null}
          {component.protected ? <Badge>Protected</Badge> : null}
        </button>
        <Button
          size="xs"
          variant="ghost"
          disabled={!canInsert}
          aria-label={`Insert ${component.name}`}
          onClick={() => onInsert()}
        >
          Insert
        </Button>
        <Button
          size="xs"
          variant="ghost"
          aria-label={`Locate definition of ${component.name}`}
          onClick={onLocate}
        >
          Locate
        </Button>
        {onEdit ? (
          <Button
            size="xs"
            variant="ghost"
            aria-label={`Edit ${component.name}`}
            onClick={onEdit}
          >
            Edit
          </Button>
        ) : null}
      </div>
      <AnimatePresence initial={false}>
        {open ? (
          <motion.div
            id={bodyId}
            key="variants"
            className="overflow-hidden"
            {...sectionMotion(reduced)}
          >
            <div className="flex flex-col gap-2 px-6 pt-1 pb-2">
              {component.description ? (
                <p className="text-xs text-muted-foreground">
                  {component.description}
                </p>
              ) : null}
              {renderPreview ? (
                <div className="rounded-md bg-muted p-2">
                  {renderPreview(component, previewCell)}
                </div>
              ) : null}
              {component.variants.length === 0 ? (
                <p className="text-xs text-muted-foreground">No variants.</p>
              ) : (
                component.variants.map((axis) => (
                  <div key={axis.name} className="flex flex-col gap-1">
                    <span className="text-2xs font-medium text-muted-foreground">
                      {axis.name}
                    </span>
                    <ul
                      aria-label={`${component.name} ${axis.name} options`}
                      className="flex flex-wrap gap-1"
                    >
                      {axis.options.map((option) => (
                        <li key={option.name}>
                          <button
                            type="button"
                            draggable
                            aria-disabled={!canInsert}
                            aria-label={`Insert ${component.name} with ${axis.name} ${option.name}`}
                            onDragStart={(event) =>
                              startDrag(event, { [axis.name]: option.name })
                            }
                            onClick={() =>
                              onInsert({ [axis.name]: option.name })
                            }
                            className={cn(
                              "h-6 cursor-grab rounded-md bg-muted px-2 font-mono text-2xs text-foreground active:cursor-grabbing",
                              "hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring",
                            )}
                          >
                            {option.name}
                            {option.name === axis.defaultOption ? (
                              <span className="ml-1 text-muted-foreground">
                                default
                              </span>
                            ) : null}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))
              )}
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
