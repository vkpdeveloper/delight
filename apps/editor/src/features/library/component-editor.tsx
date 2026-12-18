import type {
  ComponentDefinition,
  ComponentId,
  ComponentProperty,
  ComponentPropType,
  DryRunReport,
  Library,
  Op,
} from "@delight/protocol";
import { MotionConfig } from "motion/react";
import { useMemo, useState } from "react";
import {
  type BreakingChange,
  breakingChanges,
  buildMigration,
  changeKey,
  describeChange,
  emptyMigrationInputs,
  type MigrationInputs,
  needsAnswer,
  parsePropertyValue,
  problemPlace,
  unansweredChanges,
  validateDefinition,
} from "./breaking";
import { findComponent } from "./insert";
import { DefaultSpecimen, specimenSections } from "./specimen";
import type { ArtboardSummary, LibraryWrite, RenderSpecimen } from "./types";
import {
  Badge,
  Button,
  Collapsible,
  ErrorNotice,
  Notice,
  plural,
  SelectField,
  TextField,
} from "./ui";
import { useWrite } from "./write";

export interface ComponentEditorProps {
  library: Library;
  componentId: ComponentId;
  write: LibraryWrite;
  /** Names the artboards a dry run reports. */
  artboards?: readonly ArtboardSummary[];
  /** Draws a specimen cell; a plain stand-in is used when absent. */
  renderSpecimen?: RenderSpecimen;
  /** Called after a definition is published. */
  onPublished?: (definition: ComponentDefinition) => void;
  onClose?: () => void;
}

/**
 * Edits one component definition in isolation, next to its specimen grid.
 * Publishing is two steps: preview the affected instances from a dry run,
 * then publish once. Breaking changes need a migration first.
 */
export function ComponentEditor(props: ComponentEditorProps) {
  const definition = findComponent(props.library, props.componentId);
  return (
    <MotionConfig reducedMotion="user">
      {definition ? (
        <ComponentEditorInner
          key={definition.id}
          {...props}
          definition={definition}
        />
      ) : (
        <Notice
          tone="error"
          title="This component is no longer in the library."
        />
      )}
    </MotionConfig>
  );
}

const PROP_TYPES: { value: ComponentPropType; label: string }[] = [
  { value: "string", label: "Text" },
  { value: "number", label: "Number" },
  { value: "boolean", label: "True or false" },
  { value: "enum", label: "Choice" },
];

type Section = "details" | "properties" | "variants" | "slots";

function ComponentEditorInner({
  library,
  definition,
  write,
  artboards = [],
  renderSpecimen,
  onPublished,
  onClose,
}: ComponentEditorProps & { definition: ComponentDefinition }) {
  const [published, setPublished] = useState(definition);
  const [draft, setDraft] = useState(definition);
  const [inputs, setInputs] = useState<MigrationInputs>(emptyMigrationInputs);
  const [report, setReport] = useState<DryRunReport | undefined>(undefined);
  const [open, setOpen] = useState<ReadonlySet<Section>>(
    new Set<Section>(["details", "properties", "variants"]),
  );
  const [publishedNote, setPublishedNote] = useState("");
  const runner = useWrite(write);
  const { clearError } = runner;

  const changed = JSON.stringify(draft) !== JSON.stringify(published);
  const problems = useMemo(() => validateDefinition(draft), [draft]);
  const changes = useMemo(
    () => breakingChanges(published, draft),
    [published, draft],
  );
  const missing = unansweredChanges(changes, inputs);
  const migration = buildMigration(changes, inputs);
  const ready = changed && problems.length === 0 && missing.length === 0;

  // Any edit makes an earlier preview stale.
  const stale = () => {
    setReport(undefined);
    clearError();
    setPublishedNote("");
  };
  const updateInputs = (
    update: (current: MigrationInputs) => MigrationInputs,
  ) => {
    stale();
    setInputs(update);
  };

  const edit = (change: (next: ComponentDefinition) => void) => {
    stale();
    setDraft((current) => {
      const next = structuredClone(current);
      change(next);
      return next;
    });
  };

  const ops: Op[] = [
    migration
      ? { op: "updateComponent", definition: draft, migration }
      : { op: "updateComponent", definition: draft },
  ];
  const label = `Publish ${draft.name}`;

  const preview = async () => {
    const result = await runner.run({ ops, dryRun: true, label });
    if (result) {
      setReport(
        result.dryRun ?? {
          affectedDefinitions: [draft.id],
          affectedVariables: [],
          affectedArtboards: [],
          affectedInstances: 0,
          likelyConflicts: [],
        },
      );
    }
  };
  const publish = async () => {
    const result = await runner.run({ ops, dryRun: false, label });
    if (result) {
      setPublished(draft);
      setReport(undefined);
      setInputs(emptyMigrationInputs());
      setPublishedNote(`Published ${draft.name}.`);
      onPublished?.(draft);
    }
  };

  const toggle = (section: Section) => (next: boolean) =>
    setOpen((current) => {
      const copy = new Set(current);
      if (next) {
        copy.add(section);
      } else {
        copy.delete(section);
      }
      return copy;
    });

  const sections = specimenSections(draft, library);
  const render: RenderSpecimen =
    renderSpecimen ??
    ((component, cell) => (
      <DefaultSpecimen definition={component} cell={cell} />
    ));

  return (
    <section
      aria-label={`Edit ${published.name}`}
      className="flex h-full min-h-0 flex-col bg-background text-foreground"
    >
      <header className="flex items-center gap-2 border-b border-border px-3 py-2">
        <h2 className="text-sm font-medium">{published.name}</h2>
        {published.source.registryItem ? (
          <Badge>{published.source.registryItem}</Badge>
        ) : null}
        {changed ? <Badge tone="warning">Unpublished changes</Badge> : null}
        <div className="ml-auto flex gap-1">
          <Button
            variant="ghost"
            disabled={!changed || runner.pending}
            onClick={() => {
              stale();
              setDraft(published);
              setInputs(emptyMigrationInputs());
            }}
          >
            Discard changes
          </Button>
          {onClose ? (
            <Button variant="ghost" onClick={onClose}>
              Close
            </Button>
          ) : null}
        </div>
      </header>
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(18rem,22rem)_1fr]">
        <form
          aria-label="Definition"
          className="flex min-h-0 flex-col gap-2 overflow-y-auto border-r border-border p-3"
          onSubmit={(event) => event.preventDefault()}
        >
          <Collapsible
            title="Details"
            open={open.has("details")}
            onOpenChange={toggle("details")}
          >
            <DetailsFields draft={draft} edit={edit} />
          </Collapsible>
          <Collapsible
            title={`Properties (${draft.properties.length})`}
            open={open.has("properties")}
            onOpenChange={toggle("properties")}
          >
            <PropertyFields draft={draft} edit={edit} />
          </Collapsible>
          <Collapsible
            title={`Variants (${draft.variants.length})`}
            open={open.has("variants")}
            onOpenChange={toggle("variants")}
          >
            <VariantFields draft={draft} edit={edit} />
          </Collapsible>
          <Collapsible
            title="Slots and states"
            open={open.has("slots")}
            onOpenChange={toggle("slots")}
          >
            <SlotFields draft={draft} edit={edit} />
          </Collapsible>
        </form>
        <div className="flex min-h-0 flex-col gap-3 overflow-y-auto p-3">
          <section aria-label="Specimen" className="flex flex-col gap-3">
            {sections.map((section) => (
              <div key={section.title} className="flex flex-col gap-1.5">
                <h3 className="text-xs font-medium text-muted-foreground">
                  {section.title}
                </h3>
                <div className="flex flex-wrap items-start gap-3">
                  {section.cells.map(({ cell, caption }) => (
                    <figure key={cell.key} className="flex flex-col gap-1">
                      {render(draft, cell)}
                      <figcaption className="font-mono text-2xs text-muted-foreground">
                        {caption}
                      </figcaption>
                    </figure>
                  ))}
                </div>
              </div>
            ))}
          </section>
        </div>
      </div>
      <footer className="flex flex-col gap-2 border-t border-border p-3">
        {problems.length > 0 && changed ? (
          <Notice tone="error" title="Fix these before publishing.">
            <ul className="flex flex-col gap-0.5">
              {problems.map((problem) => (
                <li key={`${problem.path}:${problem.message}`}>
                  <span className="font-medium">
                    {problemPlace(problem.path)}:
                  </span>{" "}
                  {problem.message}
                </li>
              ))}
            </ul>
          </Notice>
        ) : null}
        {changes.length > 0 ? (
          <MigrationFields
            changes={changes}
            inputs={inputs}
            setInputs={updateInputs}
            missing={missing}
          />
        ) : null}
        <ErrorNotice error={runner.error} />
        {report ? (
          <AffectedInstances
            report={report}
            artboards={artboards}
            name={draft.name}
          />
        ) : null}
        <div className="flex items-center justify-end gap-2">
          <output className="block mr-auto text-xs text-muted-foreground">
            {publishedNote}
          </output>
          {report ? (
            <Button
              variant="default"
              disabled={!ready || runner.pending}
              onClick={publish}
            >
              Publish
            </Button>
          ) : (
            <Button
              variant="default"
              disabled={!ready || runner.pending}
              onClick={preview}
            >
              Preview changes
            </Button>
          )}
        </div>
      </footer>
    </section>
  );
}

/**
 * Rows edited in place keep their position as their key, so a row keeps
 * focus while its name is typed, even when two rows briefly share a name.
 */
function withKeys<T>(items: readonly T[], prefix: string) {
  return items.map((item, index) => ({
    item,
    index,
    key: `${prefix}-${index}`,
  }));
}

type Edit = (change: (next: ComponentDefinition) => void) => void;

function DetailsFields({
  draft,
  edit,
}: {
  draft: ComponentDefinition;
  edit: Edit;
}) {
  return (
    <div className="flex flex-col gap-2 px-1.5 pb-2">
      <TextField
        label="JSX name"
        mono
        value={draft.name}
        onChange={(event) => {
          const value = event.target.value;
          edit((next) => {
            next.name = value;
          });
        }}
      />
      <TextField
        label="Description"
        value={draft.description}
        onChange={(event) => {
          const value = event.target.value;
          edit((next) => {
            next.description = value;
          });
        }}
      />
      <TextField
        label="Base classes"
        mono
        value={draft.baseClasses}
        onChange={(event) => {
          const value = event.target.value;
          edit((next) => {
            next.baseClasses = value;
          });
        }}
      />
    </div>
  );
}

/** A comma-separated list that keeps what the person typed while they type. */
function ListField({
  label,
  values,
  onChange,
  hideLabel,
}: {
  label: string;
  values: readonly string[];
  onChange: (values: string[]) => void;
  hideLabel?: boolean;
}) {
  const [text, setText] = useState(values.join(", "));
  return (
    <TextField
      label={label}
      hideLabel={hideLabel}
      mono
      value={text}
      hint="Separate with commas."
      onChange={(event) => {
        setText(event.target.value);
        onChange(
          event.target.value
            .split(",")
            .map((item) => item.trim())
            .filter((item) => item !== ""),
        );
      }}
    />
  );
}

function defaultText(property: ComponentProperty): string {
  return property.defaultValue === undefined
    ? ""
    : String(property.defaultValue);
}

function PropertyFields({
  draft,
  edit,
}: {
  draft: ComponentDefinition;
  edit: Edit;
}) {
  return (
    <div className="flex flex-col gap-2 px-1.5 pb-2">
      {withKeys(draft.properties, "property").map(
        ({ item: property, index, key }) => {
          const label = property.name || `property ${index + 1}`;
          return (
            <fieldset
              key={key}
              className="flex flex-col gap-1.5 rounded-md p-2 ring-1 ring-border"
            >
              <legend className="sr-only">{`Property ${label}`}</legend>
              <div className="grid grid-cols-2 gap-1.5">
                <TextField
                  label={`Name of ${label}`}
                  mono
                  value={property.name}
                  onChange={(event) => {
                    const value = event.target.value;
                    edit((next) => {
                      const target = next.properties[index];
                      if (target) {
                        target.name = value;
                      }
                    });
                  }}
                />
                <SelectField
                  label={`Type of ${label}`}
                  value={property.type}
                  options={PROP_TYPES}
                  onChange={(event) => {
                    const value = event.target.value as ComponentPropType;
                    edit((next) => {
                      const target = next.properties[index];
                      if (target) {
                        target.type = value;
                        target.defaultValue = undefined;
                      }
                    });
                  }}
                />
              </div>
              {property.type === "enum" ? (
                <ListField
                  label={`Options of ${label}`}
                  values={property.options}
                  onChange={(values) =>
                    edit((next) => {
                      const target = next.properties[index];
                      if (target) {
                        target.options = values;
                      }
                    })
                  }
                />
              ) : null}
              <DefaultField
                key={`${property.type}:${property.options.join(",")}`}
                label={`Default of ${label}`}
                property={property}
                onChange={(value) =>
                  edit((next) => {
                    const target = next.properties[index];
                    if (target) {
                      target.defaultValue = value;
                    }
                  })
                }
              />
              <div className="flex items-center gap-2">
                <label className="flex items-center gap-1.5 text-xs">
                  <input
                    type="checkbox"
                    className="size-3.5 accent-primary focus-visible:outline-2 focus-visible:outline-ring"
                    checked={property.required}
                    onChange={(event) => {
                      const value = event.target.checked;
                      edit((next) => {
                        const target = next.properties[index];
                        if (target) {
                          target.required = value;
                        }
                      });
                    }}
                  />
                  Required
                </label>
                <Button
                  size="xs"
                  variant="destructive"
                  className="ml-auto"
                  aria-label={`Remove property ${label}`}
                  onClick={() =>
                    edit((next) => {
                      next.properties.splice(index, 1);
                    })
                  }
                >
                  Remove
                </Button>
              </div>
            </fieldset>
          );
        },
      )}
      <Button
        className="self-start"
        onClick={() =>
          edit((next) => {
            next.properties.push({
              name: "",
              type: "string",
              required: false,
              options: [],
              description: "",
            });
          })
        }
      >
        Add property
      </Button>
    </div>
  );
}

function DefaultField({
  label,
  property,
  onChange,
}: {
  label: string;
  property: ComponentProperty;
  onChange: (value: ComponentProperty["defaultValue"]) => void;
}) {
  const [text, setText] = useState(defaultText(property));
  if (property.type === "boolean" || property.type === "enum") {
    const choices =
      property.type === "boolean" ? ["true", "false"] : property.options;
    return (
      <SelectField
        label={label}
        value={defaultText(property)}
        options={[
          { value: "", label: "No default" },
          ...choices.map((choice) => ({ value: choice, label: choice })),
        ]}
        onChange={(event) =>
          onChange(parsePropertyValue(property, event.target.value))
        }
      />
    );
  }
  const parsed = parsePropertyValue(property, text);
  const invalid = text.trim() !== "" && parsed === undefined;
  return (
    <TextField
      label={label}
      value={text}
      error={invalid ? "Enter a number." : undefined}
      onChange={(event) => {
        setText(event.target.value);
        const value = parsePropertyValue(property, event.target.value);
        if (value !== undefined || event.target.value.trim() === "") {
          onChange(value);
        }
      }}
    />
  );
}

function VariantFields({
  draft,
  edit,
}: {
  draft: ComponentDefinition;
  edit: Edit;
}) {
  return (
    <div className="flex flex-col gap-2 px-1.5 pb-2">
      {withKeys(draft.variants, "variant").map(
        ({ item: axis, index: axisIndex, key }) => {
          const axisLabel = axis.name || `variant ${axisIndex + 1}`;
          return (
            <fieldset
              key={key}
              className="flex flex-col gap-1.5 rounded-md p-2 ring-1 ring-border"
            >
              <legend className="sr-only">{`Variant ${axisLabel}`}</legend>
              <div className="flex items-end gap-1.5">
                <TextField
                  className="flex-1"
                  label={`Name of variant ${axisLabel}`}
                  mono
                  value={axis.name}
                  onChange={(event) => {
                    const value = event.target.value;
                    edit((next) => {
                      const target = next.variants[axisIndex];
                      if (target) {
                        target.name = value;
                      }
                    });
                  }}
                />
                <Button
                  size="xs"
                  variant="destructive"
                  aria-label={`Remove variant ${axisLabel}`}
                  onClick={() =>
                    edit((next) => {
                      next.variants.splice(axisIndex, 1);
                    })
                  }
                >
                  Remove
                </Button>
              </div>
              <ul
                aria-label={`Options of ${axisLabel}`}
                className="flex flex-col gap-1"
              >
                {withKeys(axis.options, "option").map(
                  ({ item: option, index: optionIndex, key: optionKey }) => {
                    const optionLabel =
                      option.name || `option ${optionIndex + 1}`;
                    return (
                      <li
                        key={optionKey}
                        className="grid grid-cols-[1fr_2fr_auto_auto] items-center gap-1"
                      >
                        <TextField
                          label={`Name of ${axisLabel} option ${optionLabel}`}
                          hideLabel
                          mono
                          value={option.name}
                          onChange={(event) => {
                            const value = event.target.value;
                            edit((next) => {
                              const target = next.variants[axisIndex];
                              const item = target?.options[optionIndex];
                              if (target && item) {
                                if (target.defaultOption === item.name) {
                                  target.defaultOption = value;
                                }
                                item.name = value;
                              }
                            });
                          }}
                        />
                        <TextField
                          label={`Classes of ${axisLabel} option ${optionLabel}`}
                          hideLabel
                          mono
                          value={option.classes}
                          onChange={(event) => {
                            const value = event.target.value;
                            edit((next) => {
                              const item =
                                next.variants[axisIndex]?.options[optionIndex];
                              if (item) {
                                item.classes = value;
                              }
                            });
                          }}
                        />
                        <label className="flex items-center gap-1 text-2xs text-muted-foreground">
                          <input
                            type="radio"
                            name={`default-${axisIndex}`}
                            aria-label={`Make ${optionLabel} the default ${axisLabel}`}
                            className="accent-primary focus-visible:outline-2 focus-visible:outline-ring"
                            checked={axis.defaultOption === option.name}
                            onChange={() =>
                              edit((next) => {
                                const target = next.variants[axisIndex];
                                if (target) {
                                  target.defaultOption = option.name;
                                }
                              })
                            }
                          />
                          Default
                        </label>
                        <Button
                          size="xs"
                          variant="destructive"
                          aria-label={`Remove ${axisLabel} option ${optionLabel}`}
                          onClick={() =>
                            edit((next) => {
                              const target = next.variants[axisIndex];
                              if (!target) {
                                return;
                              }
                              target.options.splice(optionIndex, 1);
                              if (
                                !target.options.some(
                                  (item) => item.name === target.defaultOption,
                                )
                              ) {
                                target.defaultOption =
                                  target.options[0]?.name ?? "";
                              }
                            })
                          }
                        >
                          Remove
                        </Button>
                      </li>
                    );
                  },
                )}
              </ul>
              <Button
                size="xs"
                className="self-start"
                aria-label={`Add option to ${axisLabel}`}
                onClick={() =>
                  edit((next) => {
                    next.variants[axisIndex]?.options.push({
                      name: "",
                      classes: "",
                    });
                  })
                }
              >
                Add option
              </Button>
            </fieldset>
          );
        },
      )}
      <Button
        className="self-start"
        onClick={() =>
          edit((next) => {
            next.variants.push({
              name: "",
              defaultOption: "default",
              options: [{ name: "default", classes: "" }],
            });
          })
        }
      >
        Add variant
      </Button>
    </div>
  );
}

function SlotFields({
  draft,
  edit,
}: {
  draft: ComponentDefinition;
  edit: Edit;
}) {
  return (
    <div className="flex flex-col gap-2 px-1.5 pb-2">
      <ul aria-label="Slots" className="flex flex-col gap-1">
        {withKeys(draft.slots, "slot").map(({ item: slot, index, key }) => {
          const label = slot.name || `slot ${index + 1}`;
          return (
            <li key={key} className="flex items-center gap-1.5">
              <TextField
                className="flex-1"
                label={`Name of slot ${label}`}
                hideLabel
                mono
                value={slot.name}
                onChange={(event) => {
                  const value = event.target.value;
                  edit((next) => {
                    const target = next.slots[index];
                    if (target) {
                      target.name = value;
                    }
                  });
                }}
              />
              <label className="flex items-center gap-1 text-2xs">
                <input
                  type="checkbox"
                  className="accent-primary focus-visible:outline-2 focus-visible:outline-ring"
                  checked={slot.required}
                  onChange={(event) => {
                    const value = event.target.checked;
                    edit((next) => {
                      const target = next.slots[index];
                      if (target) {
                        target.required = value;
                      }
                    });
                  }}
                />
                Required
              </label>
              <Button
                size="xs"
                variant="destructive"
                aria-label={`Remove slot ${label}`}
                onClick={() =>
                  edit((next) => {
                    next.slots.splice(index, 1);
                  })
                }
              >
                Remove
              </Button>
            </li>
          );
        })}
      </ul>
      <Button
        size="xs"
        className="self-start"
        onClick={() =>
          edit((next) => {
            next.slots.push({
              name: "",
              required: false,
              allowedComponents: [],
            });
          })
        }
      >
        Add slot
      </Button>
      <ListField
        label="Example states"
        values={draft.states}
        onChange={(values) =>
          edit((next) => {
            next.states = values;
          })
        }
      />
    </div>
  );
}

function MigrationFields({
  changes,
  inputs,
  setInputs,
  missing,
}: {
  changes: readonly BreakingChange[];
  inputs: MigrationInputs;
  setInputs: (update: (current: MigrationInputs) => MigrationInputs) => void;
  missing: readonly string[];
}) {
  const answerable = changes.some(needsAnswer);
  return (
    <Notice
      tone="warning"
      title={
        answerable
          ? "This change needs a migration for existing instances."
          : "This change affects existing instances."
      }
    >
      <ul className="flex flex-col gap-2">
        {changes.map((change) => (
          <li key={changeKey(change)} className="flex flex-col gap-1">
            <span>{describeChange(change)}</span>
            {change.kind === "variantOptionRemoved" ? (
              <SelectField
                label={`Move ${change.option} instances to`}
                value={
                  inputs.variantOptions[change.axis]?.[change.option] ?? ""
                }
                options={[
                  { value: "", label: "Choose an option" },
                  ...change.remaining.map((name) => ({
                    value: name,
                    label: name,
                  })),
                ]}
                onChange={(event) => {
                  const value = event.target.value;
                  setInputs((current) => ({
                    ...current,
                    variantOptions: {
                      ...current.variantOptions,
                      [change.axis]: {
                        ...current.variantOptions[change.axis],
                        [change.option]: value,
                      },
                    },
                  }));
                }}
              />
            ) : null}
            {change.kind === "requiredPropertyAdded" ||
            change.kind === "requiredPropertyChanged" ? (
              <TextField
                label={`Value of ${change.property.name} for existing instances`}
                value={inputs.propertyValues[change.property.name] ?? ""}
                error={
                  missing.includes(changeKey(change)) &&
                  (inputs.propertyValues[change.property.name] ?? "") !== ""
                    ? valueHint(change.property)
                    : undefined
                }
                onChange={(event) => {
                  const value = event.target.value;
                  setInputs((current) => ({
                    ...current,
                    propertyValues: {
                      ...current.propertyValues,
                      [change.property.name]: value,
                    },
                  }));
                }}
              />
            ) : null}
          </li>
        ))}
      </ul>
    </Notice>
  );
}

function valueHint(property: ComponentProperty): string {
  switch (property.type) {
    case "boolean":
      return "Enter true or false.";
    case "number":
      return "Enter a number.";
    case "enum":
      return `Enter one of ${property.options.join(", ")}.`;
    case "string":
      return "Enter some text.";
  }
}

function AffectedInstances({
  report,
  artboards,
  name,
}: {
  report: DryRunReport;
  artboards: readonly ArtboardSummary[];
  name: string;
}) {
  // Artboards this editor hasn't loaded have no name here; they are
  // counted above rather than listed by id.
  const named = report.affectedArtboards.flatMap((id) => {
    const artboard = artboards.find((candidate) => candidate.id === id);
    return artboard === undefined ? [] : [artboard];
  });
  return (
    <section
      aria-label="Affected instances"
      className="flex flex-col gap-1.5 rounded-md bg-muted p-2.5 text-xs"
    >
      <p className="font-medium">
        Publishing {name} updates{" "}
        {plural(report.affectedInstances, "linked instance")} on{" "}
        {plural(report.affectedArtboards.length, "artboard")}.
      </p>
      {named.length > 0 ? (
        <ul aria-label="Affected artboards" className="flex flex-wrap gap-1">
          {named.map((artboard) => (
            <li key={artboard.id}>
              <Badge>{artboard.name}</Badge>
            </li>
          ))}
        </ul>
      ) : null}
      {report.likelyConflicts.length > 0 ? (
        <ul className="flex flex-col gap-0.5 text-destructive">
          {report.likelyConflicts.map((conflict) => (
            <li
              key={`${conflict.nodeId ?? ""}:${conflict.property ?? ""}:${conflict.reason}`}
            >
              {conflict.reason}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
