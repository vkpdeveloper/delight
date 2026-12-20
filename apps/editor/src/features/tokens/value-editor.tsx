// Typed editors for one variable value in one mode: a literal of the
// variable's type, or an alias picked from tokens of the same type.

import type {
  ModeId,
  PropValue,
  Shadow,
  Unit,
  Variable,
  VariableValue,
} from "@delight/protocol";
import { useId, useMemo, useState } from "react";
import { ColorPopover } from "@/components/ui/color-picker";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Badge,
  SearchField,
  SelectField,
  TextField,
} from "@/features/library/ui";
import { cn } from "@/lib/utils";
import {
  aliasCandidates,
  DIMENSION_UNIT_OPTIONS,
  defaultValueFor,
  FONT_WEIGHTS,
  formatPropValue,
  formatValue,
  isDimensionUnit,
  type LibraryIndex,
  matchesQuery,
  type Parsed,
  parseColor,
  parseDimension,
  parseNumber,
  resolve,
  shadowFallbackColor,
  TYPOGRAPHY_FIELDS,
  tierLabel,
  variablesOfTypes,
} from "./model";

function parseColorOrUndefined(text: string): string | undefined {
  const read = parseColor(text);
  return read.ok ? read.value : undefined;
}

export interface ValueEditorProps {
  index: LibraryIndex;
  variable: Variable;
  modeId: ModeId;
  /** The value the editor starts from. */
  initial: VariableValue;
  onChange: (next: Parsed<VariableValue>) => void;
}

/** Chooses between a literal value and an alias, then edits it. */
export function ValueEditor({
  index,
  variable,
  modeId,
  initial,
  onChange,
}: ValueEditorProps) {
  const [mode, setMode] = useState<"literal" | "alias">(
    initial.kind === "alias" ? "alias" : "literal",
  );
  const [literal, setLiteral] = useState<VariableValue>(() => {
    if (initial.kind !== "alias") {
      return initial;
    }
    const resolved = resolve(index, variable.id, modeId);
    return resolved.ok ? resolved.value : defaultValueFor(variable.type);
  });
  const [aliasId, setAliasId] = useState(
    initial.kind === "alias" ? initial.variableId : undefined,
  );
  const name = useId();

  const choose = (next: "literal" | "alias") => {
    setMode(next);
    if (next === "literal") {
      onChange({ ok: true, value: literal });
    } else if (aliasId) {
      onChange({ ok: true, value: { kind: "alias", variableId: aliasId } });
    } else {
      onChange({ ok: false, error: "Pick a token to alias." });
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <fieldset className="flex gap-1 rounded-md bg-muted p-0.5">
        <legend className="sr-only">Value or alias</legend>
        {(["literal", "alias"] as const).map((option) => (
          <label
            key={option}
            className={cn(
              "flex h-6 flex-1 cursor-pointer items-center justify-center rounded-sm text-xs font-medium has-focus-visible:focus-ring",
              mode === option
                ? "bg-card text-foreground shadow-raised"
                : "text-muted-foreground",
            )}
          >
            <input
              type="radio"
              name={name}
              value={option}
              checked={mode === option}
              onChange={() => choose(option)}
              className="sr-only"
            />
            {option === "literal" ? "Value" : "Alias"}
          </label>
        ))}
      </fieldset>
      {mode === "alias" ? (
        <AliasPicker
          index={index}
          variable={variable}
          modeId={modeId}
          selected={aliasId}
          onSelect={(id) => {
            setAliasId(id);
            onChange({ ok: true, value: { kind: "alias", variableId: id } });
          }}
        />
      ) : (
        <LiteralEditor
          index={index}
          variable={variable}
          initial={literal}
          onChange={(next) => {
            if (next.ok) {
              setLiteral(next.value);
            }
            onChange(next);
          }}
        />
      )}
    </div>
  );
}

/** A searchable list of tokens of the same type that won't make a loop. */
export function AliasPicker({
  index,
  variable,
  modeId,
  selected,
  onSelect,
  label = "Alias to",
}: {
  index: LibraryIndex;
  variable: Pick<Variable, "id" | "type">;
  modeId?: ModeId;
  selected: string | undefined;
  onSelect: (variableId: string) => void;
  label?: string;
}) {
  const [query, setQuery] = useState("");
  const name = useId();
  const candidates = useMemo(
    () =>
      aliasCandidates(index, variable)
        .filter((candidate) => matchesQuery(candidate, query))
        .slice(0, 60),
    [index, variable, query],
  );
  return (
    <fieldset className="flex min-w-0 flex-col gap-2">
      <legend className="mb-1 text-xs text-muted-foreground">{label}</legend>
      <SearchField label="Search tokens" value={query} onChange={setQuery} />
      {candidates.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          No tokens of this type can be used here.
        </p>
      ) : (
        <ScrollArea className="max-h-56">
          <ul className="flex flex-col gap-0.5">
            {candidates.map((candidate) => {
              const resolved = resolve(
                index,
                candidate.id,
                modeId ?? Object.keys(candidate.values)[0] ?? "",
              );
              return (
                <li key={candidate.id}>
                  <label className="flex h-7 cursor-pointer items-center gap-2 rounded-md px-1.5 text-xs hover:bg-accent has-[:checked]:bg-accent has-focus-visible:focus-ring">
                    <input
                      type="radio"
                      name={name}
                      value={candidate.id}
                      checked={selected === candidate.id}
                      onChange={() => onSelect(candidate.id)}
                      className="sr-only"
                    />
                    {resolved.ok ? <Swatch value={resolved.value} /> : null}
                    <span className="min-w-0 flex-1 truncate font-mono">
                      {candidate.name}
                    </span>
                    <Badge>{tierLabel(candidate.tier)}</Badge>
                  </label>
                </li>
              );
            })}
          </ul>
        </ScrollArea>
      )}
    </fieldset>
  );
}

/** A small color chip for color values; nothing for other types. */
export function Swatch({ value }: { value: VariableValue }) {
  if (value.kind !== "color") {
    return null;
  }
  return (
    <span
      aria-hidden="true"
      className="size-3.5 shrink-0 rounded-sm inset-ring inset-ring-border"
      style={{ backgroundColor: value.value }}
    />
  );
}

function LiteralEditor({
  index,
  variable,
  initial,
  onChange,
}: {
  index: LibraryIndex;
  variable: Variable;
  initial: VariableValue;
  onChange: (next: Parsed<VariableValue>) => void;
}) {
  const value =
    initial.kind === variable.type ? initial : defaultValueFor(variable.type);
  switch (value.kind) {
    case "color":
      return <ColorEditor initial={value.value} onChange={onChange} />;
    case "dimension":
      return (
        <DimensionEditor
          initial={value}
          onChange={(next) =>
            onChange(
              next.ok
                ? { ok: true, value: { kind: "dimension", ...next.value } }
                : next,
            )
          }
        />
      );
    case "number":
      return (
        <NumberEditor
          label="Number"
          initial={value.value}
          onChange={(next) =>
            onChange(
              next.ok
                ? {
                    ok: true,
                    value: { kind: "number", value: next.value, unit: "none" },
                  }
                : next,
            )
          }
        />
      );
    case "string":
    case "fontFamily": {
      const kind = value.kind;
      return (
        <TextField
          label={kind === "string" ? "Text" : "Font family"}
          defaultValue={value.value}
          onChange={(event) => {
            const text = event.target.value;
            onChange({
              ok: true,
              value:
                kind === "string"
                  ? { kind: "string", value: text }
                  : { kind: "fontFamily", value: text },
            });
          }}
        />
      );
    }
    case "boolean":
      return (
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            defaultChecked={value.value}
            onChange={(event) =>
              onChange({
                ok: true,
                value: { kind: "boolean", value: event.target.checked },
              })
            }
            className="size-4 rounded-sm accent-primary"
          />
          True
        </label>
      );
    case "fontWeight":
      return (
        <SelectField
          label="Weight"
          defaultValue={String(value.value)}
          options={FONT_WEIGHTS.map((w) => ({
            value: String(w),
            label: String(w),
          }))}
          onChange={(event) =>
            onChange({
              ok: true,
              value: {
                kind: "fontWeight",
                value: Number(event.target.value),
                unit: "none",
              },
            })
          }
        />
      );
    case "typography":
      return (
        <TypographyEditor
          index={index}
          initial={value}
          onChange={(next) => onChange({ ok: true, value: next })}
        />
      );
    case "shadow":
      return (
        <ShadowEditor
          index={index}
          initial={value.value}
          onChange={(next) =>
            onChange(
              next.ok
                ? { ok: true, value: { kind: "shadow", value: next.value } }
                : next,
            )
          }
        />
      );
    case "alias":
      return null;
  }
}

function ColorEditor({
  initial,
  onChange,
}: {
  initial: string;
  onChange: (next: Parsed<VariableValue>) => void;
}) {
  const [text, setText] = useState(initial);
  const parsed = parseColor(text);
  const report = (next: string) => {
    setText(next);
    const read = parseColor(next);
    onChange(
      read.ok
        ? { ok: true, value: { kind: "color", value: read.value } }
        : read,
    );
  };
  return (
    <div className="flex items-end gap-2">
      <ColorPopover
        label="Color"
        value={parsed.ok ? parsed.value : undefined}
        side="bottom"
        className="mb-1"
        onChange={(next, final) => {
          // The picker shows a drag itself; the draft changes on release.
          if (final) report(next);
        }}
      />
      <TextField
        label="Color"
        mono
        className="flex-1"
        value={text}
        error={parsed.ok ? undefined : parsed.error}
        onChange={(event) => report(event.target.value)}
        onBlur={() => {
          // Show the tidy form of whatever was pasted, such as `##ffda61`.
          if (parsed.ok && parsed.value !== text) setText(parsed.value);
        }}
      />
    </div>
  );
}

function NumberEditor({
  label,
  initial,
  onChange,
}: {
  label: string;
  initial: number;
  onChange: (next: Parsed<number>) => void;
}) {
  const [text, setText] = useState(String(initial));
  const parsed = parseNumber(text);
  return (
    <TextField
      label={label}
      inputMode="decimal"
      value={text}
      error={parsed.ok ? undefined : parsed.error}
      onChange={(event) => {
        setText(event.target.value);
        onChange(parseNumber(event.target.value));
      }}
    />
  );
}

function DimensionEditor({
  initial,
  onChange,
}: {
  initial: { value: number; unit: Unit };
  onChange: (next: Parsed<{ value: number; unit: Unit }>) => void;
}) {
  const [text, setText] = useState(String(initial.value));
  const [unit, setUnit] = useState<Unit>(initial.unit);
  const parsed = parseDimension(text, unit);
  const emit = (nextText: string, nextUnit: Unit) => {
    const next = parseDimension(nextText, nextUnit);
    if (next.ok && next.value.unit !== nextUnit) {
      setUnit(next.value.unit);
      setText(String(next.value.value));
    }
    onChange(next);
  };
  return (
    <div className="flex items-start gap-2">
      <TextField
        label="Size"
        inputMode="decimal"
        className="flex-1"
        value={text}
        error={parsed.ok ? undefined : parsed.error}
        onChange={(event) => {
          setText(event.target.value);
          emit(event.target.value, unit);
        }}
      />
      <SelectField
        label="Unit"
        className="w-20"
        value={unit}
        options={DIMENSION_UNIT_OPTIONS}
        onChange={(event) => {
          const next = event.target.value;
          if (isDimensionUnit(next)) {
            setUnit(next);
            emit(text, next);
          }
        }}
      />
    </div>
  );
}

type TypographyValue = Extract<VariableValue, { kind: "typography" }>;

/** Each type-style field is a literal or a binding to a token. */
function TypographyEditor({
  index,
  initial,
  onChange,
}: {
  index: LibraryIndex;
  initial: TypographyValue;
  onChange: (next: TypographyValue) => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <div className="flex flex-col gap-2">
      {TYPOGRAPHY_FIELDS.map((field) => (
        <PropValueField
          key={field.key}
          index={index}
          label={field.label}
          accepts={field.accepts}
          value={value[field.key]}
          onChange={(next) => {
            const updated = { ...value, [field.key]: next };
            setValue(updated);
            onChange(updated);
          }}
        />
      ))}
    </div>
  );
}

const LITERAL = "__literal__";

/** A literal value or a token, chosen from tokens of the accepted types. */
function PropValueField({
  index,
  label,
  accepts,
  value,
  onChange,
}: {
  index: LibraryIndex;
  label: string;
  accepts: readonly Variable["type"][];
  value: PropValue;
  onChange: (next: PropValue) => void;
}) {
  const tokens = variablesOfTypes(index, accepts);
  const [literalText, setLiteralText] = useState(
    value.kind === "token" ? "" : formatPropValue(index, value),
  );
  const isText = accepts.includes("fontFamily");
  const literalFrom = (text: string): PropValue | undefined => {
    if (isText) {
      return { kind: "string", value: text };
    }
    const parsed = parseDimension(
      text,
      accepts.includes("number") || !accepts.includes("dimension")
        ? "none"
        : "px",
    );
    return parsed.ok
      ? { kind: "number", value: parsed.value.value, unit: parsed.value.unit }
      : undefined;
  };
  const literalError =
    value.kind !== "token" && !isText && literalFrom(literalText) === undefined
      ? "Enter a number such as 14 or 14px."
      : undefined;
  return (
    <div className="grid grid-cols-[5.5rem_1fr] items-end gap-2">
      {/* The value beside it carries the visible name, so this one's
          "source" label is for screen readers only. */}
      <SelectField
        label={`${label} source`}
        hideLabel
        value={value.kind === "token" ? value.variableId : LITERAL}
        options={[
          { value: LITERAL, label: "Value" },
          ...tokens.map((t) => ({ value: t.id, label: t.name })),
        ]}
        onChange={(event) => {
          const next = event.target.value;
          if (next === LITERAL) {
            onChange(
              literalFrom(literalText) ?? {
                kind: "number",
                value: 0,
                unit: "none",
              },
            );
          } else {
            onChange({ kind: "token", variableId: next });
          }
        }}
      />
      {value.kind === "token" ? (
        <p className="self-end pb-1.5 text-xs text-muted-foreground">
          {label} uses{" "}
          <span className="font-mono text-foreground">
            {formatPropValue(index, value)}
          </span>
        </p>
      ) : (
        <TextField
          label={label}
          value={literalText}
          error={literalError}
          onChange={(event) => {
            setLiteralText(event.target.value);
            const next = literalFrom(event.target.value);
            if (next) {
              onChange(next);
            }
          }}
        />
      )}
    </div>
  );
}

interface ShadowDraft {
  key: string;
  x: string;
  y: string;
  blur: string;
  spread: string;
  color: string;
  /** The bound color token, or empty for a literal color. */
  colorToken: string;
  inset: boolean;
}

let shadowKey = 0;
const toDraft = (shadow: Shadow): ShadowDraft => {
  shadowKey += 1;
  return {
    key: `shadow-${shadowKey}`,
    x: String(shadow.x),
    y: String(shadow.y),
    blur: String(shadow.blur),
    spread: String(shadow.spread),
    color: shadow.color,
    colorToken: shadow.colorToken?.variableId ?? "",
    inset: shadow.inset,
  };
};

function fromDrafts(
  index: LibraryIndex,
  drafts: readonly ShadowDraft[],
): Parsed<Shadow[]> {
  const shadows: Shadow[] = [];
  for (const draft of drafts) {
    const numbers = [draft.x, draft.y, draft.blur, draft.spread].map(
      parseNumber,
    );
    const [x, y, blur, spread] = numbers;
    if (!(x?.ok && y?.ok && blur?.ok && spread?.ok)) {
      return {
        ok: false,
        error: "Each shadow needs numbers for x, y, blur and spread.",
      };
    }
    const base = {
      x: x.value,
      y: y.value,
      blur: blur.value,
      spread: spread.value,
      inset: draft.inset,
    };
    if (draft.colorToken) {
      const fallback = shadowFallbackColor(index, draft.colorToken);
      if (fallback === undefined) {
        return {
          ok: false,
          error: "The shadow's color token has no color value.",
        };
      }
      shadows.push({
        ...base,
        color: fallback,
        colorToken: { variableId: draft.colorToken },
      });
      continue;
    }
    const color = parseColor(draft.color);
    if (!color.ok) {
      return color;
    }
    shadows.push({ ...base, color: color.value });
  }
  return { ok: true, value: shadows };
}

/** Structured fields for each shadow layer. */
function ShadowEditor({
  index,
  initial,
  onChange,
}: {
  index: LibraryIndex;
  initial: Shadow[];
  onChange: (next: Parsed<Shadow[]>) => void;
}) {
  const [drafts, setDrafts] = useState(() => initial.map(toDraft));
  const colorTokens = useMemo(
    () => variablesOfTypes(index, ["color"]),
    [index],
  );
  const update = (next: ShadowDraft[]) => {
    setDrafts(next);
    onChange(fromDrafts(index, next));
  };
  const parsed = fromDrafts(index, drafts);
  return (
    <div className="flex flex-col gap-3">
      {drafts.map((draft, position) => (
        <fieldset key={draft.key} className="grid grid-cols-4 gap-2">
          <legend className="mb-1 text-xs font-medium">
            Shadow {position + 1}
          </legend>
          {(["x", "y", "blur", "spread"] as const).map((field) => (
            <TextField
              key={field}
              label={
                field === "x" || field === "y"
                  ? field.toUpperCase()
                  : field === "blur"
                    ? "Blur"
                    : "Spread"
              }
              inputMode="decimal"
              value={draft[field]}
              onChange={(event) =>
                update(
                  drafts.map((d) =>
                    d.key === draft.key
                      ? { ...d, [field]: event.target.value }
                      : d,
                  ),
                )
              }
            />
          ))}
          <SelectField
            label="Color source"
            className="col-span-2"
            value={draft.colorToken}
            options={[
              { value: "", label: "Value" },
              ...colorTokens.map((token) => ({
                value: token.id,
                label: token.name,
              })),
            ]}
            onChange={(event) => {
              const colorToken = event.target.value;
              update(
                drafts.map((d) =>
                  d.key === draft.key
                    ? {
                        ...d,
                        colorToken,
                        color: colorToken
                          ? (shadowFallbackColor(index, colorToken) ?? d.color)
                          : d.color,
                      }
                    : d,
                ),
              );
            }}
          />
          {draft.colorToken ? (
            <p className="col-span-2 self-end pb-1.5 font-mono text-xs text-muted-foreground">
              Falls back to{" "}
              {shadowFallbackColor(index, draft.colorToken) ?? draft.color}
            </p>
          ) : (
            <div className="col-span-2 flex min-w-0 items-end gap-2">
              <ColorPopover
                label={`Shadow ${position + 1} color`}
                value={parseColorOrUndefined(draft.color)}
                side="bottom"
                className="mb-1"
                onChange={(color, final) => {
                  if (!final) return;
                  update(
                    drafts.map((d) =>
                      d.key === draft.key ? { ...d, color } : d,
                    ),
                  );
                }}
              />
              <TextField
                label="Color"
                mono
                className="min-w-0 flex-1"
                value={draft.color}
                onChange={(event) =>
                  update(
                    drafts.map((d) =>
                      d.key === draft.key
                        ? { ...d, color: event.target.value }
                        : d,
                    ),
                  )
                }
              />
            </div>
          )}
          <label className="col-span-1 flex items-center gap-1.5 self-end pb-1.5 text-xs">
            <input
              type="checkbox"
              checked={draft.inset}
              onChange={(event) =>
                update(
                  drafts.map((d) =>
                    d.key === draft.key
                      ? { ...d, inset: event.target.checked }
                      : d,
                  ),
                )
              }
            />
            Inset
          </label>
          <button
            type="button"
            onClick={() => update(drafts.filter((d) => d.key !== draft.key))}
            className="self-end rounded-md pb-1.5 text-xs text-destructive hover:underline focus-visible:focus-ring"
          >
            Remove
          </button>
        </fieldset>
      ))}
      <button
        type="button"
        onClick={() =>
          update([
            ...drafts,
            toDraft({
              x: 0,
              y: 2,
              blur: 8,
              spread: 0,
              color: "#00000014",
              inset: false,
            }),
          ])
        }
        className="self-start rounded-md text-xs font-medium text-primary hover:underline focus-visible:focus-ring"
      >
        Add shadow
      </button>
      {parsed.ok ? null : (
        <p className="text-xs text-destructive">{parsed.error}</p>
      )}
    </div>
  );
}

/** A value as compact text with a swatch, for table cells. */
export function ValuePreview({
  index,
  variable,
  modeId,
}: {
  index: LibraryIndex;
  variable: Variable;
  modeId: ModeId;
}) {
  const value = variable.values[modeId];
  if (!value) {
    return <span className="text-destructive">No value</span>;
  }
  const resolved = resolve(index, variable.id, modeId);
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      {resolved.ok ? <Swatch value={resolved.value} /> : null}
      <span
        className={cn(
          "truncate font-mono",
          value.kind === "alias" ? "text-primary" : "text-foreground",
          !resolved.ok && "text-destructive",
        )}
      >
        {formatValue(index, value)}
      </span>
    </span>
  );
}
