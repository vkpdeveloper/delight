// Inspector controls. Every control has a keyboard route and a visible focus
// ring. Typing and dragging stay local until the session ends (Enter,
// leaving the field, or releasing the pointer), so each session is one edit.

import type { NumberValue, Unit } from "@delight/protocol";
import {
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useRef,
  useState,
} from "react";
import { cn } from "@/lib/utils";
import {
  formatNumberValue,
  parseNumberInput,
  valuesEqual,
} from "../model/values";

export const fieldClass =
  "h-7 w-full min-w-0 rounded-md bg-field px-2 text-xs text-foreground tabular-nums outline-none transition-colors duration-100 placeholder:text-faint focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50";

export const labelClass = "truncate text-2xs text-muted-foreground";

/** A labelled control that fills its grid cell and never forces a scroll. */
export function Field({
  label,
  htmlFor,
  children,
  wide = false,
  aside,
}: {
  label: string;
  htmlFor?: string;
  children: ReactNode;
  wide?: boolean;
  aside?: ReactNode;
}) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-1", wide && "col-span-2")}>
      <div className="flex min-w-0 items-center justify-between gap-1">
        {htmlFor === undefined ? (
          <span className={labelClass}>{label}</span>
        ) : (
          <label htmlFor={htmlFor} className={labelClass}>
            {label}
          </label>
        )}
        {aside}
      </div>
      {children}
    </div>
  );
}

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
  start: NumberValue;
  moved: boolean;
}

export interface NumberFieldProps {
  id: string;
  /** The accessible name, such as `Width`. */
  label: string;
  /** The short visible prefix, such as `W`. Drag it to scrub. */
  prefix: string;
  value?: NumberValue;
  mixed?: boolean;
  placeholder?: string;
  disabled?: boolean;
  /** The unit a bare number gets. */
  unit: Unit;
  step?: number;
  min?: number;
  max?: number;
  onCommit: (value: NumberValue) => void;
}

/**
 * A number field with a prefix you can drag to scrub. Arrow keys step by
 * one (Shift for ten), Enter or leaving the field applies, Escape reverts.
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
  onCommit,
}: NumberFieldProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const scrub = useRef<Scrub | null>(null);
  const fallbackUnit = value?.unit ?? unit;
  const shown =
    draft ?? (value === undefined || mixed ? "" : formatNumberValue(value));

  const limit = (amount: number) => {
    const low = min === undefined ? amount : Math.max(min, amount);
    return max === undefined ? low : Math.min(max, low);
  };

  const stepFrom = (start: NumberValue, steps: number): NumberValue => ({
    ...start,
    value: limit(Number((start.value + steps * step).toFixed(4))),
  });

  const commit = (text: string | null) => {
    setDraft(null);
    if (text === null) return;
    const parsed = parseNumberInput(text, fallbackUnit);
    if (parsed === undefined) return;
    const next = { ...parsed, value: limit(parsed.value) };
    if (!mixed && valuesEqual(next, value)) return;
    onCommit(next);
  };

  const current = (): NumberValue =>
    parseNumberInput(shown, fallbackUnit) ?? { value: 0, unit: fallbackUnit };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      commit(draft);
    } else if (event.key === "Escape") {
      event.preventDefault();
      setDraft(null);
    } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      const direction = event.key === "ArrowUp" ? 1 : -1;
      const steps = direction * (event.shiftKey ? 10 : 1);
      setDraft(formatNumberValue(stepFrom(current(), steps)));
    }
  };

  const scrubTo = (event: PointerEvent<HTMLLabelElement>, active: Scrub) => {
    const pixels = Math.round(event.clientX - active.x);
    const steps = pixels * (event.shiftKey ? 10 : 1);
    return formatNumberValue(stepFrom(active.start, steps));
  };

  const onPointerDown = (event: PointerEvent<HTMLLabelElement>) => {
    if (disabled || event.button !== 0) return;
    event.preventDefault();
    scrub.current = { x: event.clientX, start: current(), moved: false };
    capture(event.currentTarget, event.pointerId);
  };

  const onPointerMove = (event: PointerEvent<HTMLLabelElement>) => {
    const active = scrub.current;
    if (active === null) return;
    if (!active.moved && Math.abs(event.clientX - active.x) < 2) return;
    active.moved = true;
    setDraft(scrubTo(event, active));
  };

  const onPointerUp = (event: PointerEvent<HTMLLabelElement>) => {
    const active = scrub.current;
    scrub.current = null;
    release(event.currentTarget, event.pointerId);
    if (active === null || !active.moved) return;
    commit(scrubTo(event, active));
  };

  const onPointerCancel = (event: PointerEvent<HTMLLabelElement>) => {
    scrub.current = null;
    release(event.currentTarget, event.pointerId);
    setDraft(null);
  };

  return (
    <div
      className={cn(
        "flex h-7 min-w-0 items-center rounded-md bg-field focus-within:ring-2 focus-within:ring-ring",
        disabled && "opacity-50",
      )}
    >
      <label
        htmlFor={id}
        title={`Drag to change ${label.toLowerCase()}`}
        data-scrub-handle=""
        className={cn(
          "flex h-full w-6 shrink-0 select-none items-center justify-center text-2xs text-muted-foreground",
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
        value={shown}
        placeholder={mixed ? "Mixed" : placeholder}
        disabled={disabled}
        className="h-full w-full min-w-0 bg-transparent pr-2 text-xs text-foreground tabular-nums outline-none placeholder:text-faint disabled:cursor-not-allowed"
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={onKeyDown}
        onBlur={() => commit(draft)}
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
    <select
      id={id}
      aria-label={label}
      value={selected}
      disabled={disabled}
      className={cn(fieldClass, "pr-6")}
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
  );
}

export interface SegmentedFieldProps {
  label: string;
  value?: string;
  options: readonly Choice[];
  disabled?: boolean;
  onChange: (value: string) => void;
}

/** A row of toggle buttons for a few choices; the chosen one is pressed. */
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
              "min-w-0 flex-1 truncate rounded-sm px-1 text-xs outline-none transition-colors duration-100 focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50",
              pressed
                ? "bg-island text-foreground shadow-raised"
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
      className="flex h-7 min-w-0 items-center gap-2 text-xs text-foreground"
    >
      <input
        id={id}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        className="size-3.5 rounded-sm accent-iris focus-visible:outline-2 focus-visible:outline-ring"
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
      className="h-5 shrink-0 rounded-sm px-1 text-2xs text-muted-foreground outline-none transition-colors duration-100 hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
      onClick={onClick}
    >
      {children}
    </button>
  );
}
