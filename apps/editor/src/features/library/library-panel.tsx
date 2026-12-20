import type { ComponentDefinition } from "@delight/protocol";
import { ChevronRight } from "lucide-react";
import {
  AnimatePresence,
  LayoutGroup,
  MotionConfig,
  motion,
  useReducedMotion,
} from "motion/react";
import {
  type DragEvent,
  type ReactNode,
  useId,
  useMemo,
  useState,
} from "react";
import { Icon } from "@/components/ui/icon";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";
import { humanizeName, optionWords } from "@/lib/words";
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
  renderThumbnail,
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
    <ScrollArea className="h-full">
      <section
        aria-label="Components"
        className="flex min-w-0 flex-col gap-2 p-2"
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
                    renderThumbnail={renderThumbnail}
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
    </ScrollArea>
  );
}

/**
 * The name with a break chance between its words, so a long name such as
 * `DropdownMenuCheckboxItem` wraps at `Menu` and `Checkbox` instead of being
 * cut off.
 */
function BreakableName({ name }: { name: string }) {
  const parts: ReactNode[] = [];
  let offset = 0;
  for (const word of name.split(/(?<=[a-z0-9])(?=[A-Z])/)) {
    if (offset > 0) parts.push(<wbr key={`break-${offset}`} />);
    parts.push(word);
    offset += word.length;
  }
  return <>{parts}</>;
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
  renderThumbnail,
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
  renderThumbnail?: LibraryPanelProps["renderThumbnail"];
  reduced: boolean;
}) {
  const bodyId = useId();
  const metaId = `${bodyId}-meta`;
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
  const meta = [
    component.variants.length > 0
      ? plural(component.variants.length, "variant")
      : "",
    component.protected ? "Protected" : "",
  ]
    .filter(Boolean)
    .join(", ");

  return (
    <div
      data-component-id={component.id}
      className="flex flex-col rounded-md hover:bg-accent/60"
    >
      <div className="relative flex items-start gap-2 p-1">
        {renderThumbnail ? (
          <span
            aria-hidden="true"
            data-thumbnail-frame=""
            className="block h-11 w-16 shrink-0 overflow-hidden rounded-sm border border-border bg-background"
          >
            {renderThumbnail(component, defaultVariants(component))}
          </span>
        ) : null}
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <button
            type="button"
            aria-expanded={open}
            aria-controls={bodyId}
            aria-describedby={meta ? metaId : undefined}
            draggable
            onDragStart={(event) => startDrag(event)}
            onClick={onToggle}
            className={cn(
              "flex min-h-6 min-w-0 cursor-grab items-start gap-1.5 rounded-md px-0.5 text-left text-sm leading-5 active:cursor-grabbing",
              // The whole row opens the component and drags it.
              "after:absolute after:inset-0 after:rounded-md",
              "focus-visible:focus-ring",
            )}
          >
            <motion.span
              aria-hidden="true"
              className="mt-0.5 flex text-muted-foreground"
              animate={{ rotate: open ? 90 : 0 }}
              transition={reduced ? { duration: 0 } : { duration: 0.12 }}
            >
              <Icon icon={ChevronRight} />
            </motion.span>
            <span
              data-component-name=""
              className="min-w-0 font-medium break-words"
            >
              <BreakableName name={component.name} />
            </span>
          </button>
          <div className="flex flex-wrap items-center gap-x-1 gap-y-0.5 pl-3.5">
            {meta ? (
              <>
                <span id={metaId} className="sr-only">
                  {meta}
                </span>
                <span
                  aria-hidden="true"
                  className="flex items-center gap-1 text-2xs text-muted-foreground"
                >
                  {component.variants.length > 0
                    ? plural(component.variants.length, "variant")
                    : null}
                  {component.protected ? <Badge>Protected</Badge> : null}
                </span>
              </>
            ) : null}
            <span className="relative z-10 ml-auto flex items-center gap-0.5">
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
            </span>
          </div>
        </div>
      </div>
      <AnimatePresence initial={false}>
        {open ? (
          <motion.div
            id={bodyId}
            key="variants"
            className="overflow-hidden"
            {...sectionMotion(reduced)}
          >
            <div className="flex flex-col gap-2 px-2 pt-1 pb-2">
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
                      {humanizeName(axis.name)}
                    </span>
                    <ul
                      aria-label={`${component.name} ${axis.name} options`}
                      className={
                        renderThumbnail
                          ? "grid grid-cols-2 gap-1"
                          : "flex flex-wrap gap-1"
                      }
                    >
                      {axis.options.map((option) => (
                        <li key={option.name} className="min-w-0">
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
                              "cursor-grab rounded-md bg-muted text-foreground text-xs active:cursor-grabbing",
                              "hover:bg-accent focus-visible:focus-ring",
                              renderThumbnail
                                ? "flex w-full flex-col items-stretch gap-1 p-1 text-left"
                                : "h-6 px-2",
                            )}
                          >
                            {renderThumbnail ? (
                              <span
                                aria-hidden="true"
                                data-thumbnail-frame=""
                                className="block h-12 w-full overflow-hidden rounded-sm bg-background"
                              >
                                {renderThumbnail(
                                  component,
                                  defaultVariants(component, {
                                    [axis.name]: option.name,
                                  }),
                                )}
                              </span>
                            ) : null}
                            <span className="min-w-0 break-words">
                              {optionWords(option.name)}
                              {/* An option already called "default" needs
                                  no second "default" beside it. */}
                              {option.name === axis.defaultOption &&
                              option.name.toLowerCase() !== "default" ? (
                                <span className="ml-1 text-muted-foreground">
                                  default
                                </span>
                              ) : null}
                            </span>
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
