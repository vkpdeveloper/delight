// A linked instance: its component, variants, declared properties, slots,
// swaps and local changes. Every change is one `setInstance` op.

import {
  type ComponentDefinition,
  type ComponentProperty,
  type Node,
  propKeyBase,
  type ScalarValue,
  type VariantAxis,
} from "@delight/protocol";
import { useId } from "react";
import { humanizeName, optionWords } from "@/lib/words";
import {
  compatibleComponents,
  isPropertyChanged,
  isVariantChanged,
  overrideKeys,
  propertyValue,
  slotFills,
  variantValue,
} from "../model/instance";
import { setInstanceOp } from "../model/ops";
import { breakpointOf } from "../model/props";
import { clampLabel, formatPropValue, propertyLabel } from "../model/values";
import { useInspector } from "./context";
import {
  CheckboxField,
  Field,
  InlineButton,
  NumberField,
  SegmentedField,
  SelectField,
  TextField,
} from "./controls";
import { Section } from "./section";

function ResetButton({
  what,
  disabled,
  onClick,
}: {
  what: string;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <InlineButton
      label={`Reset ${what} to the component`}
      disabled={disabled}
      onClick={onClick}
    >
      Reset
    </InlineButton>
  );
}

function VariantField({ node, axis }: { node: Node; axis: VariantAxis }) {
  const { emit } = useInspector();
  const id = useId();
  const value = variantValue(node, axis);
  const name = humanizeName(axis.name);
  const choices = axis.options.map((option) => ({
    value: option.name,
    label: optionWords(option.name),
  }));
  // A few short choices read best side by side; longer names get a menu
  // rather than being cut short in a segment.
  const segmented =
    choices.length <= 3 &&
    choices.reduce((sum, choice) => sum + choice.label.length, 0) <= 24;
  const change = (next: string) =>
    emit(
      [setInstanceOp(node.id, { variants: { [axis.name]: next } })],
      clampLabel(`Set ${name.toLowerCase()} to ${optionWords(next)}`),
    );
  const changed = isVariantChanged(node, axis);
  const aside = changed ? (
    <ResetButton
      what={name.toLowerCase()}
      disabled={node.locked}
      onClick={() => change(axis.defaultOption)}
    />
  ) : null;
  return (
    <Field label={name} htmlFor={segmented ? undefined : id} wide aside={aside}>
      {!segmented ? (
        <SelectField
          id={id}
          label={name}
          value={value}
          options={choices}
          disabled={node.locked}
          onChange={change}
        />
      ) : (
        <SegmentedField
          label={name}
          value={value}
          options={choices}
          disabled={node.locked}
          onChange={change}
        />
      )}
    </Field>
  );
}

function DeclaredPropertyField({
  node,
  property,
}: {
  node: Node;
  property: ComponentProperty;
}) {
  const { emit } = useInspector();
  const id = useId();
  const value = propertyValue(node, property);
  const name = humanizeName(property.name);
  const set = (next: ScalarValue) =>
    emit(
      [setInstanceOp(node.id, { props: { [property.name]: next } })],
      clampLabel(`Set ${name.toLowerCase()}`),
    );
  const changed = isPropertyChanged(node, property);
  const aside =
    changed && property.defaultValue !== undefined ? (
      <ResetButton
        what={name.toLowerCase()}
        disabled={node.locked}
        onClick={() => {
          if (property.defaultValue !== undefined) set(property.defaultValue);
        }}
      />
    ) : null;
  const label = property.required ? `${name} (required)` : name;

  if (property.type === "boolean") {
    return (
      <Field label="" wide aside={aside}>
        <CheckboxField
          id={id}
          label={name}
          checked={value === true}
          disabled={node.locked}
          onChange={set}
        />
      </Field>
    );
  }
  if (property.type === "enum") {
    return (
      <Field label={label} htmlFor={id} wide aside={aside}>
        <SelectField
          id={id}
          label={name}
          value={typeof value === "string" ? value : undefined}
          options={property.options.map((option) => ({
            value: option,
            label: optionWords(option),
          }))}
          disabled={node.locked}
          onChange={set}
        />
      </Field>
    );
  }
  if (property.type === "number") {
    return (
      <Field label={label} htmlFor={id} wide aside={aside}>
        <NumberField
          id={id}
          label={name}
          prefix="#"
          value={
            typeof value === "number" ? { value, unit: "none" } : undefined
          }
          disabled={node.locked}
          unit="none"
          onCommit={(next) => set(next.value)}
        />
      </Field>
    );
  }
  return (
    <Field label={label} htmlFor={id} wide aside={aside}>
      <TextField
        id={id}
        label={name}
        value={value === undefined ? undefined : String(value)}
        disabled={node.locked}
        onCommit={set}
      />
    </Field>
  );
}

function Slots({
  definition,
  node,
}: {
  definition: ComponentDefinition;
  node: Node;
}) {
  const { getChildren, onSelectNode } = useInspector();
  const children = getChildren?.(node.id) ?? [];
  const fills = slotFills(definition, children);
  if (fills.length === 0) return null;
  return (
    <div className="col-span-2 flex min-w-0 flex-col gap-1">
      <h4 className="text-2xs text-muted-foreground">Slots</h4>
      <ul className="flex min-w-0 flex-col gap-1">
        {fills.map(({ slot, nodes }) => (
          <li
            key={slot.name}
            className="flex min-w-0 items-center justify-between gap-2 rounded-md bg-field px-2 py-1 text-xs"
          >
            <span className="min-w-0 truncate">
              {humanizeName(slot.name)}
              {slot.required ? (
                <span className="text-muted-foreground"> (required)</span>
              ) : null}
            </span>
            <span className="flex min-w-0 shrink items-center gap-1">
              {nodes.length === 0 ? (
                <span className="text-muted-foreground">Empty</span>
              ) : (
                nodes.map((child) =>
                  onSelectNode === undefined ? (
                    <span key={child.id} className="truncate">
                      {child.name}
                    </span>
                  ) : (
                    <InlineButton
                      key={child.id}
                      label={`Select ${child.name} in ${humanizeName(slot.name).toLowerCase()}`}
                      onClick={() => onSelectNode(child.id)}
                    >
                      {child.name}
                    </InlineButton>
                  ),
                )
              )}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Swap({
  definition,
  node,
}: {
  definition: ComponentDefinition;
  node: Node;
}) {
  const { library, getChildren, emit } = useInspector();
  const id = useId();
  const filled = (getChildren?.(node.id) ?? []).map(
    (child) => child.slot ?? "children",
  );
  const targets = compatibleComponents(library, definition, filled);
  if (targets.length === 0) return null;
  const choices = [
    { value: definition.id, label: definition.name },
    ...targets.map((target) => ({ value: target.id, label: target.name })),
  ];
  return (
    <Field label="Swap component" htmlFor={id} wide>
      <SelectField
        id={id}
        label="Swap component"
        value={definition.id}
        options={choices}
        disabled={node.locked}
        onChange={(next) => {
          const target = targets.find((entry) => entry.id === next);
          if (target === undefined) return;
          emit(
            [setInstanceOp(node.id, { componentId: target.id })],
            clampLabel(`Swap to ${target.name}`),
          );
        }}
      />
    </Field>
  );
}

function LocalChanges({ node }: { node: Node }) {
  const { emit, library } = useInspector();
  const keys = overrideKeys(node);
  if (keys.length === 0) return null;
  return (
    <div className="col-span-2 flex min-w-0 flex-col gap-1">
      <div className="flex min-w-0 items-center justify-between gap-2">
        <h4 className="text-2xs text-muted-foreground">Local changes</h4>
        <InlineButton
          label="Reset all local changes"
          disabled={node.locked}
          onClick={() =>
            emit(
              [setInstanceOp(node.id, { resetAll: true })],
              "Reset all local changes",
            )
          }
        >
          Reset all
        </InlineButton>
      </div>
      <ul className="flex min-w-0 flex-col gap-1">
        {keys.map((key) => {
          const where = breakpointOf(key);
          const value = node.props[key];
          const name = `${propertyLabel(propKeyBase(key))}${
            where === "base" ? "" : ` at ${where}`
          }`;
          return (
            <li
              key={key}
              data-override={key}
              className="flex min-w-0 items-center justify-between gap-2 rounded-md bg-field px-2 py-1 text-xs"
            >
              <span className="min-w-0 truncate">
                {name}
                {value === undefined ? null : (
                  <span className="text-muted-foreground tabular-nums">
                    {" "}
                    {value.kind === "token"
                      ? (library.variables.find(
                          (variable) => variable.id === value.variableId,
                        )?.name ?? "Missing token")
                      : formatPropValue(value)}
                  </span>
                )}
              </span>
              <InlineButton
                label={`Reset local change to ${name.toLowerCase()}`}
                disabled={node.locked}
                onClick={() =>
                  emit(
                    [setInstanceOp(node.id, { reset: [key] })],
                    clampLabel(`Reset ${name.toLowerCase()}`),
                  )
                }
              >
                Reset
              </InlineButton>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** The Component section for a single selected instance. */
export function InstanceSection({
  node,
  definition,
}: {
  node: Node;
  definition: ComponentDefinition | undefined;
}) {
  const { onLocateDefinition } = useInspector();
  if (definition === undefined) {
    return (
      <Section title="Component">
        <p className="col-span-2 text-xs text-destructive">
          This instance's component is missing from the library.
        </p>
      </Section>
    );
  }
  const actions =
    onLocateDefinition === undefined ? null : (
      <InlineButton
        label={`Go to the ${definition.name} component`}
        onClick={() => onLocateDefinition(definition.id)}
      >
        Go to component
      </InlineButton>
    );
  return (
    <Section title={definition.name} actions={actions}>
      {definition.variants.map((axis) => (
        <VariantField key={axis.name} node={node} axis={axis} />
      ))}
      {definition.properties.map((property) => (
        <DeclaredPropertyField
          key={property.name}
          node={node}
          property={property}
        />
      ))}
      <Slots definition={definition} node={node} />
      <Swap definition={definition} node={node} />
      <LocalChanges node={node} />
    </Section>
  );
}
