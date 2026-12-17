import type { ComponentDefinition, Library } from "@delight/protocol";
import { defaultVariants } from "./insert";
import type { SpecimenCell } from "./types";

/** The text a specimen cell shows for each content extreme. */
export const SPECIMEN_CONTENT = {
  short: "OK",
  long: "Save changes to every page in this project and notify the team",
} as const;

export interface SpecimenSection {
  title: string;
  cells: { cell: SpecimenCell; caption: string }[];
}

/**
 * The specimen grid for a definition: every option of each variant axis,
 * every example state, both content extremes and every mode of the first
 * collection that has more than one.
 */
export function specimenSections(
  definition: ComponentDefinition,
  library: Pick<Library, "collections">,
): SpecimenSection[] {
  const base = defaultVariants(definition);
  const sections: SpecimenSection[] = [];
  const cell = (key: string, patch: Partial<SpecimenCell>): SpecimenCell => ({
    key,
    variants: base,
    state: "rest",
    content: "short",
    ...patch,
  });

  for (const axis of definition.variants) {
    sections.push({
      title:
        axis.name === "size" ? "Sizes" : `${capitalize(axis.name)} options`,
      cells: axis.options.map((option) => ({
        caption: option.name,
        cell: cell(`axis:${axis.name}:${option.name}`, {
          variants: { ...base, [axis.name]: option.name },
        }),
      })),
    });
  }
  sections.push({
    title: "States",
    cells: ["rest", ...definition.states].map((state) => ({
      caption: state,
      cell: cell(`state:${state}`, { state }),
    })),
  });
  sections.push({
    title: "Content extremes",
    cells: [
      {
        caption: "Short content",
        cell: cell("content:short", { content: "short" }),
      },
      {
        caption: "Long content",
        cell: cell("content:long", { content: "long" }),
      },
    ],
  });
  const themed = library.collections.find(
    (collection) => collection.modes.length > 1,
  );
  if (themed) {
    sections.push({
      title: `${themed.name} modes`,
      cells: themed.modes.map((mode) => ({
        caption: mode.name,
        cell: cell(`mode:${mode.id}`, { modeId: mode.id }),
      })),
    });
  }
  return sections;
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * The stand-in drawing used until the artboard renderer is passed in: the
 * component's name, its chosen options and the cell's content.
 */
export function DefaultSpecimen({
  definition,
  cell,
}: {
  definition: ComponentDefinition;
  cell: SpecimenCell;
}) {
  const options = Object.values(cell.variants).join(" · ");
  return (
    <div
      data-state={cell.state}
      className="flex max-w-56 flex-col gap-0.5 rounded-md bg-card px-2 py-1.5 text-xs ring-1 ring-border data-[state=disabled]:opacity-50 data-[state=focus-visible]:outline-2 data-[state=focus-visible]:outline-ring data-[state=hover]:bg-accent"
    >
      <span className="font-medium text-foreground">{definition.name}</span>
      <span className="break-words text-muted-foreground">
        {SPECIMEN_CONTENT[cell.content]}
      </span>
      {options ? (
        <span className="font-mono text-2xs text-muted-foreground">
          {options}
        </span>
      ) : null}
    </div>
  );
}
