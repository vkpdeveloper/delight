// One registered property as a field: the right control for its value kind,
// token binding where the property accepts tokens, the breakpoint it is set
// at, and Reset for an instance's local change.

import {
  type Library,
  type Node,
  type PropKey,
  type PropValue,
  propertySpec,
  type Shadow,
} from "@delight/protocol";
import { Link2 } from "lucide-react";
import { type ReactNode, useId, useRef, useState } from "react";
import { ColorField } from "@/components/ui/color-picker";
import { Icon } from "@/components/ui/icon";
import { Tip } from "@/components/ui/tooltip";
import { colorAlpha, readColor, withAlpha } from "@/lib/color";
import { cn } from "@/lib/utils";
import {
  componentOf,
  type OverrideBlock,
  overrideBlock,
} from "../model/instance";
import { editLabel, patchOps, setInstanceOp, unbindOps } from "../model/ops";
import { keyAt, readField, readNodeProp } from "../model/props";
import { defaultUnit, optionLabel, propertyLabel } from "../model/values";
import { useInspector } from "./context";
import {
  CheckboxField,
  type Choice,
  Field,
  InlineButton,
  NumberField,
  onFieldHover,
  SegmentedField,
  SelectField,
  TextField,
} from "./controls";
import { TokenBinding, TokenList, TokenPicker } from "./token-binding";

/** Why some selected instance may not set this key locally. */
function instanceBlock(
  nodes: readonly Node[],
  library: Library,
  key: PropKey,
): OverrideBlock | undefined {
  for (const node of nodes) {
    if (node.kind !== "instance") continue;
    const definition = componentOf(library, node);
    if (definition === undefined) continue;
    const block = overrideBlock(definition, key);
    if (block !== undefined) return block;
  }
  return undefined;
}

const BLOCK_HINTS: Record<OverrideBlock, string> = {
  reserved: "Set by the variant",
  notAllowed: "Fixed by the component",
};

export interface PropFieldProps {
  base: string;
  /**
   * The field's name inside its section when the property's own name would
   * repeat the section title, such as "Content" in the Text section.
   */
  label?: string;
  /** Short prefix inside number fields, such as `W`, or an icon. */
  prefix?: ReactNode;
  /** How a string with allowed values is shown. */
  control?: "select" | "segmented";
  /** Choices for a free string, such as the allowed tags. */
  options?: readonly Choice[];
  wide?: boolean;
  step?: number;
  min?: number;
  max?: number;
  /** Shows a 0 to 1 number as a percentage; `min` and `max` count percent. */
  percent?: boolean;
  placeholder?: string;
}

export function PropField({
  base,
  label: labelOverride,
  prefix,
  control = "select",
  options,
  wide = false,
  step,
  min,
  max,
  percent = false,
  placeholder,
}: PropFieldProps) {
  const inspector = useInspector();
  const { nodes, library, breakpoint, emit } = inspector;
  const id = useId();
  const [picking, setPicking] = useState(false);
  const bindButton = useRef<HTMLButtonElement>(null);
  const spec = propertySpec(base);
  if (spec === undefined) return null;

  const label = labelOverride ?? propertyLabel(base);
  const key = keyAt(base, breakpoint);
  const field = readField(nodes, base, breakpoint);
  const mixed = field.state === "mixed";
  const value = field.value;
  const block = instanceBlock(nodes, library, key);
  const locked = nodes.some((node) => node.locked);
  const disabled = block !== undefined || locked;
  const overridden = nodes.filter(
    (node) => node.kind === "instance" && node.props[key] !== undefined,
  );
  const count = nodes.length;

  const set = (next: PropValue) =>
    emit(patchOps(nodes, { [key]: next }), editLabel("Set", base, count));
  const clearHere = () =>
    emit(
      patchOps(nodes, {}, [key]),
      `${editLabel("Clear", base, count)} at ${breakpoint}`,
    );
  const reset = () =>
    emit(
      overridden.map((node) => setInstanceOp(node.id, { reset: [key] })),
      editLabel("Reset", base, overridden.length),
    );
  /**
   * One edit that changes each layer from its own value, for layers whose
   * values differ. `change` returns nothing to leave a layer alone.
   */
  const setEach = (
    change: (current: PropValue | undefined) => PropValue | undefined,
  ) => {
    const ops = nodes.flatMap((node) => {
      const next = change(readNodeProp(node, base, breakpoint).value);
      return next === undefined ? [] : patchOps([node], { [key]: next });
    });
    if (ops.length > 0) emit(ops, editLabel("Set", base, count));
  };
  const nudge = (delta: number) =>
    setEach((current) => {
      if (current !== undefined && current.kind !== "number") return undefined;
      const start = current ?? {
        kind: "number" as const,
        value: percent ? 1 : 0,
        unit: percent ? ("none" as const) : defaultUnit(base),
      };
      const scale = percent && start.unit !== "percent" ? 100 : 1;
      let shown = start.value * scale + delta;
      if (min !== undefined) shown = Math.max(min, shown);
      if (max !== undefined) shown = Math.min(max, shown);
      return { ...start, value: Number((shown / scale).toFixed(4)) };
    });
  const unbind = () =>
    emit(unbindOps(nodes, [key]), editLabel("Unbind", base, count));
  const closePicker = () => {
    setPicking(false);
    bindButton.current?.focus();
  };

  const bound = !mixed && value?.kind === "token";
  // Color fields offer tokens inside their swatch's popover, so they get no
  // second way in beside the label.
  const canBind =
    spec.tokens.length > 0 && !disabled && !bound && spec.value !== "color";
  const setHereOnly = field.setHere && breakpoint !== "base" && key !== base;
  const inherited =
    field.inheritedFrom !== undefined && breakpoint !== "base"
      ? breakpointName(field.inheritedFrom)
      : undefined;

  const aside = (
    <span className="flex shrink-0 items-center gap-0.5">
      {inherited === undefined ? null : (
        <BreakpointMark tone="inherited" text={`From ${inherited}`} />
      )}
      {setHereOnly ? (
        <>
          <BreakpointMark
            tone="here"
            text={`Set at ${breakpointName(breakpoint)}`}
          />
          <span className={onFieldHover}>
            <InlineButton
              label={`Clear ${label.toLowerCase()} at ${breakpointName(breakpoint)}`}
              disabled={locked}
              onClick={clearHere}
            >
              Clear
            </InlineButton>
          </span>
        </>
      ) : null}
      {overridden.length > 0 ? (
        <InlineButton
          label={`Reset ${label.toLowerCase()} to the component`}
          disabled={locked}
          onClick={reset}
        >
          Reset
        </InlineButton>
      ) : null}
      {canBind ? (
        <Tip label="Use a token" side="left">
          <button
            ref={bindButton}
            type="button"
            aria-label={`Bind ${label.toLowerCase()} to a token`}
            aria-expanded={picking}
            className={cn(
              "flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:focus-ring aria-expanded:bg-accent aria-expanded:text-foreground",
              onFieldHover,
            )}
            onClick={() => setPicking((open) => !open)}
          >
            <Icon icon={Link2} className="size-3.5" />
          </button>
        </Tip>
      ) : null}
    </span>
  );

  let input: ReactNode;
  if (bound && value?.kind === "token") {
    input = (
      <TokenBinding
        variableId={value.variableId}
        label={label}
        disabled={disabled}
        onUnbind={unbind}
      />
    );
  } else if (spec.value === "number") {
    input = (
      <NumberField
        id={id}
        label={label}
        prefix={prefix ?? label.charAt(0)}
        value={value?.kind === "number" ? value : undefined}
        mixed={mixed}
        placeholder={placeholder}
        disabled={disabled}
        unit={defaultUnit(base)}
        step={step}
        min={min}
        max={max}
        percent={percent}
        onCommit={(next) => set({ kind: "number", ...next })}
        onNudge={nudge}
      />
    );
  } else if (spec.value === "color") {
    input = (
      <ColorField
        id={id}
        label={label}
        value={value?.kind === "color" ? value.value : undefined}
        mixed={mixed}
        placeholder="Not set"
        disabled={disabled}
        onCommit={(color) => set({ kind: "color", value: color })}
        onMixedColor={(typed) =>
          setEach((current) => ({
            kind: "color",
            value:
              current?.kind === "color"
                ? withAlpha(typed, colorAlpha(current.value))
                : typed.value,
          }))
        }
        onMixedAlpha={(alpha) =>
          setEach((current) => {
            if (current?.kind !== "color") return undefined;
            const parsed = readColor(current.value);
            if (parsed === undefined || colorAlpha(current.value) === alpha) {
              return undefined;
            }
            return { kind: "color", value: withAlpha(parsed, alpha) };
          })
        }
        tokens={
          spec.tokens.length > 0 && !disabled
            ? (close) => (
                <TokenList
                  base={base}
                  label={label}
                  onPick={(variable) => {
                    close();
                    set({ kind: "token", variableId: variable.id });
                  }}
                />
              )
            : undefined
        }
      />
    );
  } else if (spec.value === "bool") {
    input = (
      <CheckboxField
        id={id}
        label={label}
        checked={value?.kind === "bool" && value.value}
        disabled={disabled}
        onChange={(checked) => set({ kind: "bool", value: checked })}
      />
    );
  } else if (spec.value === "string") {
    const choices =
      options ??
      spec.allowed.map((entry) => ({
        value: entry,
        label: optionLabel(base, entry),
      }));
    const current = value?.kind === "string" ? value.value : undefined;
    if (choices.length > 0 && control === "segmented") {
      input = (
        <SegmentedField
          label={label}
          value={mixed ? undefined : current}
          options={choices}
          disabled={disabled}
          onChange={(next) => set({ kind: "string", value: next })}
        />
      );
    } else if (choices.length > 0) {
      input = (
        <SelectField
          id={id}
          label={label}
          value={current}
          mixed={mixed}
          options={choices}
          disabled={disabled}
          onChange={(next) => set({ kind: "string", value: next })}
        />
      );
    } else {
      input = (
        <TextField
          id={id}
          label={label}
          value={current}
          mixed={mixed}
          placeholder={placeholder}
          disabled={disabled}
          onCommit={(text) => set({ kind: "string", value: text })}
        />
      );
    }
  } else if (spec.value === "shadows") {
    input = (
      <ShadowEditor
        id={id}
        shadows={value?.kind === "shadows" ? value.value : []}
        mixed={mixed}
        disabled={disabled}
        onChange={(shadows) => set({ kind: "shadows", value: shadows })}
      />
    );
  } else {
    input = (
      <p className="flex h-7 items-center text-xs text-muted-foreground">
        {mixed ? "Mixed" : "None"}
      </p>
    );
  }

  const labelTarget =
    spec.value === "number" ||
    spec.value === "color" ||
    (spec.value === "string" && control !== "segmented")
      ? id
      : undefined;

  return (
    <Field
      label={spec.value === "bool" ? "" : label}
      htmlFor={bound ? undefined : labelTarget}
      wide={wide || picking || bound}
      aside={aside}
      hint={block === undefined ? undefined : BLOCK_HINTS[block]}
    >
      {input}
      {picking ? (
        <TokenPicker
          base={base}
          label={label}
          onClose={closePicker}
          onPick={(variable) => {
            setPicking(false);
            set({ kind: "token", variableId: variable.id });
          }}
        />
      ) : null}
    </Field>
  );
}

/** "Base" for the base breakpoint; Tailwind's own names for the rest. */
function breakpointName(name: string): string {
  return name === "base" ? "Base" : name;
}

/**
 * A small dot beside a field's label at a breakpoint other than Base: iris
 * when the value is set at this breakpoint, muted when it comes from a
 * smaller one. The words are for screen readers and the tooltip.
 */
function BreakpointMark({
  tone,
  text,
}: {
  tone: "here" | "inherited";
  text: string;
}) {
  return (
    <span title={text} className="flex size-5 items-center justify-center">
      <span
        aria-hidden="true"
        className={cn(
          "size-1.5 rounded-full",
          tone === "here" ? "bg-iris" : "bg-muted-foreground/50",
        )}
      />
      <span className="sr-only">{text}</span>
    </span>
  );
}

const NEW_SHADOW: Shadow = {
  x: 0,
  y: 1,
  blur: 2,
  spread: 0,
  color: "#0000001a",
  inset: false,
};

/** Edits a list of box shadows; each field change is one edit. */
function ShadowEditor({
  id,
  shadows,
  mixed,
  disabled,
  onChange,
}: {
  id: string;
  shadows: readonly Shadow[];
  mixed: boolean;
  disabled: boolean;
  onChange: (shadows: Shadow[]) => void;
}) {
  const update = (index: number, change: Partial<Shadow>) =>
    onChange(
      shadows.map((shadow, at) =>
        at === index ? { ...shadow, ...change } : shadow,
      ),
    );
  const fields = [
    ["x", "X", "Shadow x offset"],
    ["y", "Y", "Shadow y offset"],
    ["blur", "B", "Shadow blur"],
    ["spread", "S", "Shadow spread"],
  ] as const;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {mixed ? <p className="text-xs text-muted-foreground">Mixed</p> : null}
      {shadows.map((shadow, index) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: shadows have no IDs; their place in the list is their identity
          key={index}
          className="grid min-w-0 grid-cols-2 gap-1.5 rounded-md border border-border p-1.5"
        >
          {fields.map(([field, prefix, name]) => (
            <NumberField
              key={field}
              id={`${id}-${index}-${field}`}
              label={`${name} ${index + 1}`}
              prefix={prefix}
              value={{ value: shadow[field], unit: "px" }}
              disabled={disabled}
              unit="px"
              min={field === "blur" ? 0 : undefined}
              onCommit={(next) => {
                const change: Partial<Shadow> = {};
                change[field] = next.value;
                update(index, change);
              }}
            />
          ))}
          <div className="col-span-2 flex min-w-0 items-center gap-1.5">
            <ColorField
              id={`${id}-${index}-color`}
              label={`Shadow color ${index + 1}`}
              value={shadow.color}
              disabled={disabled}
              className="flex-1"
              onCommit={(color) => update(index, { color })}
            />
            <InlineButton
              label={`Remove shadow ${index + 1}`}
              disabled={disabled}
              onClick={() => onChange(shadows.filter((_, at) => at !== index))}
            >
              Remove
            </InlineButton>
          </div>
        </div>
      ))}
      <InlineButton
        disabled={disabled}
        onClick={() => onChange([...shadows, NEW_SHADOW])}
      >
        Add shadow
      </InlineButton>
    </div>
  );
}
