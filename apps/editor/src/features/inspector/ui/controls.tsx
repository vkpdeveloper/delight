// Inspector controls. Every control has a keyboard route and a visible focus
// ring. Typing and dragging stay local until the session ends (Enter,
// leaving the field, or releasing the pointer), so each session is one edit.

import type { NumberValue, Unit } from "@delight/protocol";
import { ChevronsUpDown } from "lucide-react";
import { type PointerEvent, type ReactNode, useRef, useState } from "react";
import { Icon } from "@/components/ui/icon";
import { useFieldDraft } from "@/components/ui/use-field-draft";
import { cn } from "@/lib/utils";
import {
  formatNumberValue,
  parseNumberInput,
  valuesEqual,
} from "../model/values";

export const fieldClass =
  "h-7 w-full min-w-0 rounded-md bg-field px-2 text-xs text-foreground tabular-nums outline-none transition-colors duration-100 placeholder:text-faint focus-visible:focus-ring disabled:cursor-not-allowed disabled:opacity-50";

export const labelClass = "truncate text-2xs text-muted-foreground";

/**
 * A labelled control that fills its grid cell and never forces a scroll.
 * The label row is always 20px tall, so a field with a button beside its
 * label lines up with the field next to it, and a checkbox with no label
 * still sits level with its neighbour. Quiet actions in `aside` can show
 * only while the field is hovered or focused (see `onFieldHover`).
 */
export function Field({
  label,
  htmlFor,
  children,
  wide = false,
  aside,
  hint,
}: {
  label: string;
  htmlFor?: string;
  children: ReactNode;
  wide?: boolean;
  aside?: ReactNode;
  /** Shown when the label is hovered, such as why a field is locked. */
  hint?: string;
}) {
  return (
    <div
      className={cn(
        "group/field flex min-w-0 flex-col gap-1",
        wide && "col-span-2",
      )}
    >
      <div className="flex h-5 min-w-0 items-center justify-between gap-1">
        {htmlFor === undefined ? (
          <span className={labelClass} title={hint}>
            {label}
          </span>
        ) : (
          <label htmlFor={htmlFor} className={labelClass} title={hint}>
            {label}
          </label>
        )}
        {aside}
      </div>
      {children}
    </div>
  );
}

/**
 * For an action beside a field's label that most people need rarely, such
 * as binding a token: hidden until the field is hovered or something in it
 * has focus, and always shown on touch screens, which can't hover.
 */
export const onFieldHover =
  "opacity-0 transition-opacity duration-100 group-hover/field:opacity-100 group-focus-within/field:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100 pointer-coarse:opacity-100";

function capture(target: Element, pointerId: number) {
  if (typeof target.setPointerCapture === "function") {
    target.setPointerCapture(pointerId);
  }
}

function release(target: Element, pointerId: number) {
  if (
    typeof target.hasPointerCapture === "function" &&
    target.hasPointerCapture(pointerId)
  ) {
    target.releasePointerCapture(pointerId);
  }
}

interface Scrub {
  x: number;
  /** Where the drag started, in what the field shows. */
  start: NumberValue;
  moved: boolean;
}

export interface NumberFieldProps {
  id: string;
  /** The accessible name, such as `Width`. */
  label: string;
  /** The short visible prefix, such as `W`, or an icon. Drag it to scrub. */
  prefix: ReactNode;
  value?: NumberValue;
  mixed?: boolean;
  placeholder?: string;
  disabled?: boolean;
  /** The unit a bare number gets. */
  unit: Unit;
  step?: number;
  min?: number;
  max?: number;
  /**
   * Shows a 0 to 1 amount as a percentage, as Figma shows opacity: 0.5 reads
   * `50%`, typing `75` stores 0.75. `step`, `min` and `max` count percent.
   */
  percent?: boolean;
  onCommit: (value: NumberValue) => void;
  /**
   * Moves every selected layer by the same amount when their values differ,
   * from the arrow keys or a scrub. Counts what the field shows.
   */
  onNudge?: (delta: number) => void;
}

/** What a percent field shows for a stored amount. */
function toPercent(value: NumberValue): NumberValue {
  return value.unit === "percent"
    ? value
    : { value: Number((value.value * 100).toFixed(4)), unit: "percent" };
}

/** The stored amount for a percentage, in the unit already stored. */
function fromPercent(shown: NumberValue, stored: NumberValue | undefined) {
  return stored?.unit === "percent"
    ? { value: shown.value, unit: "percent" as const }
    : { value: Number((shown.value / 100).toFixed(4)), unit: "none" as const };
}

/** How far one arrow press or one pixel of scrub moves. */
function stepSize(step: number, big: boolean, fine: boolean) {
  return step * (big ? 10 : fine ? 0.1 : 1);
}

/**
 * A number field with a prefix you can drag to scrub, as in Figma. Arrow
 * keys apply a step at once (Shift for ten, Alt for a tenth). Typing takes
 * sums like `12*2` or `100/3`, Enter or leaving the field applies, Escape
 * reverts. With several layers whose values differ, arrows and scrubbing
 * move each layer by the same amount.
 */
export function NumberField({
  id,
  label,
  prefix,
  value,
  mixed = false,
  placeholder,
  disabled = false,
  unit,
  step = 1,
  min,
  max,
  percent = false,
  onCommit,
  onNudge,
}: NumberFieldProps) {
  const scrub = useRef<Scrub | null>(null);
  const shownValue =
    value === undefined ? undefined : percent ? toPercent(value) : value;
  const fallbackUnit: Unit = percent ? "percent" : (value?.unit ?? unit);
  const relative = mixed && onNudge !== undefined;

  const limit = (amount: number) => {
    const low = min === undefined ? amount : Math.max(min, amount);
    return max === undefined ? low : Math.min(max, low);
  };

  /** Applies a value as the field shows it. */
  const apply = (shown: NumberValue) => {
    const limited: NumberValue = {
      unit: percent ? "percent" : shown.unit,
      value: limit(Number(shown.value.toFixed(4))),
    };
    const next = percent ? fromPercent(limited, value) : limited;
    if (!mixed && valuesEqual(next, value)) return;
    onCommit(next);
  };

  const read = (text: string | null) =>
    text === null ? undefined : parseNumberInput(text, fallbackUnit);

  /** Where a step starts: the typed draft, the value, or the empty look. */
  const startFrom = (draft: string | null): NumberValue =>
    read(draft) ??
    (mixed ? undefined : shownValue) ?? {
      value: percent ? 100 : 0,
      unit: fallbackUnit,
    };

  const field = useFieldDraft({
    display:
      shownValue === undefined || mixed ? "" : formatNumberValue(shownValue),
    commit: (text) => {
      const parsed = read(text);
      if (parsed !== undefined) apply(parsed);
    },
    step: ({ direction, big, fine }, draft) => {
      const amount = direction * stepSize(step, big, fine);
      if (relative && read(draft) === undefined) {
        onNudge?.(amount);
        return;
      }
      const start = startFrom(draft);
      const moved = limit(Number((start.value + amount).toFixed(4)));
      // At a limit the arrow moves nothing and an unset field stays unset,
      // but a value typed just before still applies.
      if (moved === start.value) {
        if (read(draft) !== undefined) apply(start);
        return;
      }
      apply({ ...start, value: moved });
    },
  });

  const scrubAmount = (event: PointerEvent<HTMLLabelElement>, x: number) =>
    Math.round(event.clientX - x) *
    stepSize(step, event.shiftKey, event.altKey);

  const scrubText = (event: PointerEvent<HTMLLabelElement>, active: Scrub) => {
    const amount = Number(scrubAmount(event, active.x).toFixed(4));
    if (relative) return amount < 0 ? `${amount}` : `+${amount}`;
    return formatNumberValue({
      ...active.start,
      value: limit(Number((active.start.value + amount).toFixed(4))),
    });
  };

  const onPointerDown = (event: PointerEvent<HTMLLabelElement>) => {
    if (disabled || event.button !== 0) return;
    event.preventDefault();
    scrub.current = {
      x: event.clientX,
      start: startFrom(field.draft),
      moved: false,
    };
    capture(event.currentTarget, event.pointerId);
  };

  const onPointerMove = (event: PointerEvent<HTMLLabelElement>) => {
    const active = scrub.current;
    if (active === null) return;
    if (!active.moved && Math.abs(event.clientX - active.x) < 2) return;
    active.moved = true;
    field.setDraft(scrubText(event, active));
  };

  const onPointerUp = (event: PointerEvent<HTMLLabelElement>) => {
    const active = scrub.current;
    scrub.current = null;
    release(event.currentTarget, event.pointerId);
    if (active === null || !active.moved) return;
    field.setDraft(null);
    if (relative) {
      const amount = Number(scrubAmount(event, active.x).toFixed(4));
      if (amount !== 0) onNudge?.(amount);
      return;
    }
    apply({
      ...active.start,
      value: active.start.value + scrubAmount(event, active.x),
    });
  };

  const onPointerCancel = (event: PointerEvent<HTMLLabelElement>) => {
    scrub.current = null;
    release(event.currentTarget, event.pointerId);
    field.setDraft(null);
  };

  return (
    <div
      className={cn(
        "flex h-7 min-w-0 items-center rounded-md bg-field has-focus-visible:focus-ring",
        disabled && "opacity-50",
      )}
    >
      <label
        htmlFor={id}
        title={`Drag to change ${label.toLowerCase()}`}
        data-scrub-handle=""
        className={cn(
          "flex h-full min-w-6 shrink-0 select-none items-center justify-center px-1 text-2xs text-muted-foreground",
          disabled ? "cursor-not-allowed" : "cursor-ew-resize",
        )}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
      >
        {prefix}
      </label>
      <input
        id={id}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        spellCheck={false}
        aria-label={label}
        placeholder={mixed ? "Mixed" : placeholder}
        disabled={disabled}
        className="h-full w-full min-w-0 bg-transparent pr-2 text-xs text-foreground tabular-nums outline-none placeholder:text-faint focus-visible:outline-none disabled:cursor-not-allowed"
        {...field.inputProps}
      />
    </div>
  );
}

export interface TextFieldProps {
  id: string;
  label: string;
  value?: string;
  mixed?: boolean;
  placeholder?: string;
  disabled?: boolean;
  mono?: boolean;
  /** Return a message to refuse the text; nothing is applied then. */
  validate?: (text: string) => string | undefined;
  onCommit: (text: string) => void;
}

/** A text field that applies on Enter or when you leave it; Escape reverts. */
export function TextField({
  id,
  label,
  value,
  mixed = false,
  placeholder,
  disabled = false,
  mono = false,
  validate,
  onCommit,
}: TextFieldProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | undefined>(undefined);
  const shown = draft ?? (mixed ? "" : (value ?? ""));

  const commit = () => {
    if (draft === null) return;
    const message = validate?.(draft);
    if (message !== undefined) {
      setError(message);
      return;
    }
    setError(undefined);
    setDraft(null);
    if (!mixed && draft === (value ?? "")) return;
    onCommit(draft);
  };

  return (
    <div className="flex min-w-0 flex-col gap-1">
      <input
        id={id}
        type="text"
        autoComplete="off"
        spellCheck={false}
        aria-label={label}
        aria-invalid={error !== undefined}
        aria-describedby={error === undefined ? undefined : `${id}-error`}
        value={shown}
        placeholder={mixed ? "Mixed" : placeholder}
        disabled={disabled}
        className={cn(fieldClass, mono && "font-mono")}
        onChange={(event) => {
          setDraft(event.target.value);
          setError(undefined);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commit();
          } else if (event.key === "Escape") {
            event.preventDefault();
            setDraft(null);
            setError(undefined);
          }
        }}
        onBlur={commit}
      />
      {error === undefined ? null : (
        <p id={`${id}-error`} className="text-2xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

export interface Choice {
  value: string;
  label: string;
}

export interface SelectFieldProps {
  id: string;
  label: string;
  value?: string;
  mixed?: boolean;
  options: readonly Choice[];
  disabled?: boolean;
  onChange: (value: string) => void;
}

/** A native select: one pick is one edit. */
export function SelectField({
  id,
  label,
  value,
  mixed = false,
  options,
  disabled = false,
  onChange,
}: SelectFieldProps) {
  const known = options.some((option) => option.value === value);
  const selected = mixed || value === undefined || !known ? "" : value;
  return (
    <div className="relative min-w-0">
      <select
        id={id}
        aria-label={label}
        value={selected}
        disabled={disabled}
        className={cn(fieldClass, "appearance-none truncate pr-6")}
        onChange={(event) => {
          if (event.target.value !== "") onChange(event.target.value);
        }}
      >
        {selected === "" ? (
          <option value="" disabled>
            {mixed ? "Mixed" : (value ?? "Not set")}
          </option>
        ) : null}
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <Icon
        icon={ChevronsUpDown}
        className="pointer-events-none absolute top-1/2 right-1.5 size-3.5 -translate-y-1/2 text-muted-foreground"
      />
    </div>
  );
}

export interface SegmentedFieldProps {
  label: string;
  value?: string;
  options: readonly Choice[];
  disabled?: boolean;
  onChange: (value: string) => void;
}

/**
 * A row of toggle buttons for a few choices; the chosen one is pressed.
 * Each segment starts at its label's width and the rest of the track is
 * shared out, so a longer label such as "Base" never truncates while a
 * shorter one beside it has room to spare.
 */
export function SegmentedField({
  label,
  value,
  options,
  disabled = false,
  onChange,
}: SegmentedFieldProps) {
  return (
    <fieldset className="flex h-7 min-w-0 gap-0.5 rounded-md bg-segment p-0.5">
      <legend className="sr-only">{label}</legend>
      {options.map((option) => {
        const pressed = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={pressed}
            disabled={disabled}
            className={cn(
              "min-w-0 flex-auto truncate whitespace-nowrap rounded-sm px-1.5 text-xs outline-none transition-colors duration-100 focus-visible:focus-ring disabled:cursor-not-allowed disabled:opacity-50",
              pressed
                ? "bg-raised text-foreground shadow-raised"
                : "text-muted-foreground hover:text-foreground",
            )}
            onClick={() => {
              if (!pressed) onChange(option.value);
            }}
          >
            {option.label}
          </button>
        );
      })}
    </fieldset>
  );
}

export interface CheckboxFieldProps {
  id: string;
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}

export function CheckboxField({
  id,
  label,
  checked,
  disabled = false,
  onChange,
}: CheckboxFieldProps) {
  return (
    <label
      htmlFor={id}
      className="-mx-1 flex h-7 min-w-0 items-center gap-2 rounded-md px-1 text-xs text-foreground has-focus-visible:focus-ring"
    >
      <input
        id={id}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        className="size-3.5 rounded-sm accent-iris focus-visible:outline-none"
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="truncate">{label}</span>
    </label>
  );
}

/** A small text button, such as Reset or Unbind. */
export function InlineButton({
  children,
  label,
  onClick,
  disabled = false,
}: {
  children: ReactNode;
  /** The accessible name when the visible text is not enough. */
  label?: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      className="h-5 shrink-0 rounded-sm px-1 text-2xs text-muted-foreground outline-none transition-colors duration-100 hover:bg-accent hover:text-foreground focus-visible:focus-ring disabled:opacity-50"
      onClick={onClick}
    >
      {children}
    </button>
  );
}
