// The width and modes a version is shown at. A comparison shows both sides
// with the same ones, so a difference on screen is a difference in the
// design, not in how it is shown.

import type { CollectionId, Library, ModeId } from "@delight/protocol";
import { Select } from "@/components/ui/select";
import { type ModeChoice, PREVIEW_WIDTHS } from "@/features/preview";

/** `saved` follows each artboard's own saved width. */
export type WidthChoice = "saved" | `${number}`;

export interface Conditions {
  width: WidthChoice;
  modes: ModeChoice;
}

export const DEFAULT_CONDITIONS: Conditions = { width: "saved", modes: {} };

export function widthFor(choice: WidthChoice, savedWidth: number): number {
  return choice === "saved" ? savedWidth : Number(choice);
}

const SAVED = "__saved__";

/** Collections that have more than one mode, from any of the libraries. */
function collectionsWithModes(libraries: readonly Library[]) {
  const seen = new Map<
    CollectionId,
    { id: CollectionId; name: string; modes: { id: ModeId; name: string }[] }
  >();
  for (const library of libraries) {
    for (const collection of library.collections) {
      if (collection.modes.length < 2 || seen.has(collection.id)) continue;
      seen.set(collection.id, {
        id: collection.id,
        name: collection.name,
        modes: collection.modes.map((m) => ({ id: m.id, name: m.name })),
      });
    }
  }
  return [...seen.values()];
}

export interface ConditionsBarProps {
  value: Conditions;
  onChange(next: Conditions): void;
  libraries: readonly Library[];
}

export function ConditionsBar({
  value,
  onChange,
  libraries,
}: ConditionsBarProps) {
  const collections = collectionsWithModes(libraries);
  const widthOptions = [
    { value: "saved" as WidthChoice, label: "Saved width" },
    ...PREVIEW_WIDTHS.map((w) => ({
      value: `${w}` as WidthChoice,
      label: `${w} px`,
    })),
  ];
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select
        label="Width"
        value={value.width}
        options={widthOptions}
        onValueChange={(width) => onChange({ ...value, width })}
        className="w-32"
      />
      {collections.map((collection) => (
        <Select
          key={collection.id}
          label={collection.name}
          value={value.modes[collection.id] ?? SAVED}
          options={[
            { value: SAVED, label: `${collection.name}: as saved` },
            ...collection.modes.map((mode) => ({
              value: mode.id as string,
              label: `${collection.name}: ${mode.name}`,
            })),
          ]}
          onValueChange={(mode) => {
            const modes = { ...value.modes };
            if (mode === SAVED) delete modes[collection.id];
            else modes[collection.id] = mode as ModeId;
            onChange({ ...value, modes });
          }}
          className="w-44"
        />
      ))}
    </div>
  );
}
