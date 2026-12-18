// The color picker: a saturation and brightness area, hue and alpha
// sliders, an eyedropper where the browser has one, and the same hex and
// alpha fields the inspector shows. It is built the shadcn way, from Base UI
// primitives (Popover, Slider, Tabs) styled with Delight's tokens, so it
// looks like the rest of the editor and adds no dependency.
//
// Dragging reports each step with `final` false, so a field can show the
// color as it moves, and reports once more with `final` true on release,
// so one drag is one edit.

import { Slider } from "@base-ui/react/slider";
import { Pipette } from "lucide-react";
import {
  type ClipboardEvent,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { Icon } from "@/components/ui/icon";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  SegmentedList,
  SegmentedTab,
  Tabs,
  TabsPanel,
} from "@/components/ui/tabs";
import { useFieldDraft } from "@/components/ui/use-field-draft";
import { evaluateArithmetic } from "@/lib/arithmetic";
import {
  alphaPercent,
  applyTypedColor,
  colorAlpha,
  type Hsva,
  hsvToRgb,
  hsvToValue,
  opaqueText,
  type ParsedColor,
  readColor,
  rgbToHsv,
  swatchCss,
  withAlpha,
} from "@/lib/color";
import { cn } from "@/lib/utils";

/**
 * The look of a 28px field box, matching the inspector's fields. The ring
 * follows the text field inside, not the swatch button, which has its own.
 */
export const colorFieldBox =
  "flex h-7 min-w-0 items-center rounded-md bg-field has-[input:focus-visible]:ring-2 has-[input:focus-visible]:ring-ring";

const inputClass =
  "h-full w-full min-w-0 bg-transparent text-xs text-foreground tabular-nums outline-none placeholder:text-faint disabled:cursor-not-allowed focus-visible:outline-none";

// ---- swatch

/** A color chip with a checkerboard showing through see-through colors. */
export function ColorSwatch({
  value,
  mixed = false,
  className,
}: {
  value: string | undefined;
  mixed?: boolean;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "relative block size-4 shrink-0 overflow-hidden rounded-sm bg-checker ring-1 ring-border ring-inset",
        className,
      )}
    >
      {mixed ? (
        <span className="absolute inset-0 flex items-center justify-center bg-field text-2xs text-muted-foreground">
          ?
        </span>
      ) : (
        <span
          className="absolute inset-0"
          style={{ background: swatchCss(value) }}
        />
      )}
    </span>
  );
}

// ---- hex and alpha fields

/**
 * Bare hex digits too few to be a color on their own, pasted to edit part
 * of the code. Anything with its own `#`, or six or more digits, is a whole
 * color.
 */
const FRAGMENT = /^[0-9a-f]{1,5}$/i;

export interface ColorCodeInputProps {
  id?: string;
  label: string;
  /** The stored color, or undefined when unset or mixed. */
  value: string | undefined;
  mixed?: boolean;
  disabled?: boolean;
  placeholder?: string;
  className?: string;
  /** The value to store, and the color as typed. */
  onCommit: (value: string, typed: ParsedColor) => void;
}

/**
 * The hex field. It reads whatever a person types or pastes (see
 * `readColor`), keeps the alpha beside it unless the text names one, and
 * puts the old value back when the text isn't a color. Pasting a whole
 * color replaces the field and applies it, so a pasted `#` never lands
 * next to the field's own.
 */
export function ColorCodeInput({
  id,
  label,
  value,
  mixed = false,
  disabled = false,
  placeholder = "000000",
  className,
  onCommit,
}: ColorCodeInputProps) {
  const parsed = value === undefined ? undefined : readColor(value);
  const display =
    mixed || value === undefined
      ? ""
      : parsed === undefined
        ? value
        : opaqueText(parsed);
  const currentAlpha =
    mixed || value === undefined ? undefined : colorAlpha(value);

  const apply = (text: string) => {
    const typed = readColor(text);
    if (typed === undefined) return;
    const next = applyTypedColor(typed, currentAlpha);
    if (!mixed && next === value) return;
    onCommit(next, typed);
  };

  const field = useFieldDraft({ display, commit: apply });

  const onPaste = (event: ClipboardEvent<HTMLInputElement>) => {
    const text = event.clipboardData.getData("text");
    const typed = readColor(text);
    if (typed === undefined) return;
    const input = event.currentTarget;
    const whole =
      input.value.trim() === "" ||
      (input.selectionStart === 0 && input.selectionEnd === input.value.length);
    if (!whole && FRAGMENT.test(text.trim())) return;
    event.preventDefault();
    field.setDraft(null);
    apply(text);
    field.selectSoon();
  };

  return (
    <input
      id={id}
      type="text"
      autoComplete="off"
      autoCapitalize="off"
      spellCheck={false}
      aria-label={label}
      placeholder={mixed ? "Mixed" : placeholder}
      disabled={disabled}
      className={cn(inputClass, "font-mono", className)}
      {...field.inputProps}
      onPaste={onPaste}
    />
  );
}

export interface AlphaInputProps {
  id?: string;
  label: string;
  /** From 0 to 1, or undefined when unset or mixed. */
  value: number | undefined;
  mixed?: boolean;
  disabled?: boolean;
  className?: string;
  onCommit: (alpha: number) => void;
}

/** Alpha as a percentage: `50`, `50%` and `100/2` all read 50%. */
export function AlphaInput({
  id,
  label,
  value,
  mixed = false,
  disabled = false,
  className,
  onCommit,
}: AlphaInputProps) {
  const display = mixed || value === undefined ? "" : `${alphaPercent(value)}%`;
  const commitPercent = (percent: number) => {
    const next = Math.min(100, Math.max(0, Math.round(percent))) / 100;
    if (!mixed && value !== undefined && alphaPercent(value) === next * 100) {
      return;
    }
    onCommit(next);
  };
  const field = useFieldDraft({
    display,
    commit: (text) => {
      const result = evaluateArithmetic(text, ["%"]);
      if (result !== undefined) commitPercent(result.value);
    },
    step: ({ direction, big }, draft) => {
      const typed =
        draft === null ? undefined : evaluateArithmetic(draft, ["%"])?.value;
      const start = typed ?? (value === undefined ? 100 : alphaPercent(value));
      commitPercent(start + direction * (big ? 10 : 1));
    },
  });
  return (
    <input
      id={id}
      type="text"
      inputMode="decimal"
      autoComplete="off"
      spellCheck={false}
      aria-label={label}
      placeholder={mixed ? "Mixed" : "100%"}
      disabled={disabled}
      className={cn(inputClass, "px-2 text-right", className)}
      {...field.inputProps}
    />
  );
}

// ---- the picker

declare global {
  interface Window {
    EyeDropper?: new () => { open: () => Promise<{ sRGBHex: string }> };
  }
}

const hueCss = (hue: number) => `hsl(${hue} 100% 50%)`;

const HUE_GRADIENT =
  "linear-gradient(to right, #f00 0%, #ff0 16.67%, #0f0 33.33%, #0ff 50%, #00f 66.67%, #f0f 83.33%, #f00 100%)";

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

function sameColor(a: Hsva, b: Hsva) {
  return a.h === b.h && a.s === b.s && a.v === b.v && a.a === b.a;
}

export interface ColorPickerProps {
  /** The stored color, or undefined when unset or mixed. */
  value: string | undefined;
  /** The color's name, such as `Fill`, for labels. */
  label: string;
  disabled?: boolean;
  /** Each change; `final` is false while a drag is still moving. */
  onChange: (value: string, final: boolean) => void;
  /** A drag was called off by the browser; nothing it showed applies. */
  onCancel?: () => void;
}

export function ColorPicker({
  value,
  label,
  disabled = false,
  onChange,
  onCancel,
}: ColorPickerProps) {
  const parsed = value === undefined ? undefined : readColor(value);
  const space = parsed?.space ?? "srgb";
  const [hsva, setHsva] = useState<Hsva>(() =>
    parsed ? rgbToHsv(parsed.rgba) : { h: 0, s: 0, v: 1, a: 1 },
  );
  const latest = useRef(hsva);
  const emitted = useRef<string | undefined>(value);

  // Follow the value when something else changes it (typing, undo, an
  // agent), keeping the hue of greys so the hue slider doesn't jump.
  const follow = (next: string | undefined) => {
    emitted.current = next;
    const read = next === undefined ? undefined : readColor(next);
    if (read === undefined) return;
    const hsv = rgbToHsv(read.rgba, {
      hue: latest.current.h,
      saturation: latest.current.s,
    });
    latest.current = hsv;
    setHsva(hsv);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: follows the value only
  useEffect(() => {
    if (value !== emitted.current) follow(value);
  }, [value]);

  /** Changes only the opacity, keeping the color's own channels exactly. */
  const emitAlpha = (alpha: number, final: boolean) => {
    const base = value === undefined ? undefined : readColor(value);
    if (base === undefined || disabled) {
      emit({ ...latest.current, a: alpha }, final);
      return;
    }
    const next = { ...latest.current, a: alpha };
    const changed = !sameColor(next, latest.current);
    latest.current = next;
    setHsva(next);
    if (!changed && !final) return;
    const out = withAlpha(base, alpha);
    emitted.current = out;
    onChange(out, final);
  };

  const emit = (next: Hsva, final: boolean) => {
    if (disabled) return;
    const changed = !sameColor(next, latest.current);
    latest.current = next;
    setHsva(next);
    if (!changed && !final) return;
    const out = hsvToValue(next, space);
    emitted.current = out;
    onChange(out, final);
  };

  // ---- saturation and brightness area

  const area = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  /** Where the picker was before a drag, to go back to if it's cancelled. */
  const beforeDrag = useRef<Hsva>(hsva);

  const fromPointer = (event: PointerEvent<HTMLDivElement>): Hsva => {
    const rect = event.currentTarget.getBoundingClientRect();
    const s = rect.width > 0 ? (event.clientX - rect.left) / rect.width : 0;
    const v =
      rect.height > 0 ? 1 - (event.clientY - rect.top) / rect.height : 1;
    return { ...latest.current, s: clamp01(s), v: clamp01(v) };
  };

  const onAreaPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (disabled || event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.focus();
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // A pointer the browser no longer tracks can't be captured; the drag
      // still works while it stays over the area.
    }
    dragging.current = true;
    beforeDrag.current = latest.current;
    emit(fromPointer(event), false);
  };

  const onAreaPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return;
    emit(fromPointer(event), false);
  };

  const onAreaPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return;
    dragging.current = false;
    emit(fromPointer(event), true);
  };

  const onAreaKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const amount = event.shiftKey ? 0.1 : 0.01;
    const current = latest.current;
    let next: Hsva | undefined;
    if (event.key === "ArrowLeft")
      next = { ...current, s: clamp01(current.s - amount) };
    else if (event.key === "ArrowRight")
      next = { ...current, s: clamp01(current.s + amount) };
    else if (event.key === "ArrowUp")
      next = { ...current, v: clamp01(current.v + amount) };
    else if (event.key === "ArrowDown")
      next = { ...current, v: clamp01(current.v - amount) };
    if (next === undefined) return;
    event.preventDefault();
    emit(next, true);
  };

  // ---- eyedropper

  const [canDrop, setCanDrop] = useState(false);
  useEffect(() => {
    setCanDrop(
      typeof window !== "undefined" && window.EyeDropper !== undefined,
    );
  }, []);
  const pickFromScreen = () => {
    const EyeDropper = window.EyeDropper;
    if (EyeDropper === undefined) return;
    new EyeDropper()
      .open()
      .then(({ sRGBHex }) => {
        const read = readColor(sRGBHex);
        if (read === undefined) return;
        emit(
          rgbToHsv(
            { ...read.rgba, a: latest.current.a },
            {
              hue: latest.current.h,
            },
          ),
          true,
        );
      })
      .catch(() => {
        // Escape closes the eyedropper; nothing changes.
      });
  };

  const opaque = hsvToRgb({ ...hsva, a: 1 });
  const solid = `rgb(${Math.round(opaque.r)} ${Math.round(opaque.g)} ${Math.round(opaque.b)})`;

  return (
    <fieldset className="flex w-full min-w-0 flex-col gap-3">
      <legend className="sr-only">{label} picker</legend>
      <div
        ref={area}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label="Saturation and brightness"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(hsva.s * 100)}
        aria-valuetext={`Saturation ${Math.round(hsva.s * 100)}%, brightness ${Math.round(hsva.v * 100)}%`}
        aria-disabled={disabled || undefined}
        data-color-area=""
        className="relative h-36 w-full touch-none select-none overflow-hidden rounded-md outline-none ring-1 ring-border ring-inset focus-visible:ring-2 focus-visible:ring-ring"
        style={{
          backgroundColor: hueCss(hsva.h),
          backgroundImage:
            "linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, transparent)",
        }}
        onPointerDown={onAreaPointerDown}
        onPointerMove={onAreaPointerMove}
        onPointerUp={onAreaPointerUp}
        onPointerCancel={() => {
          if (!dragging.current) return;
          dragging.current = false;
          // Back to where the drag started. The value may still be the
          // field's preview of the drag; once the field drops it, the
          // committed value is followed like any other change.
          latest.current = beforeDrag.current;
          setHsva(beforeDrag.current);
          emitted.current = value;
          onCancel?.();
        }}
        onKeyDown={onAreaKeyDown}
      >
        <span
          aria-hidden="true"
          className="pointer-events-none absolute size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full shadow-raised ring-2 ring-white"
          style={{
            left: `${hsva.s * 100}%`,
            top: `${(1 - hsva.v) * 100}%`,
            backgroundColor: solid,
          }}
        />
      </div>

      <div className="flex min-w-0 items-center gap-2">
        {canDrop ? (
          <button
            type="button"
            aria-label="Pick a color from the screen"
            title="Pick a color from the screen"
            disabled={disabled}
            className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors duration-100 hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
            onClick={pickFromScreen}
          >
            <Icon icon={Pipette} />
          </button>
        ) : null}
        <div className="flex min-w-0 flex-1 flex-col gap-2.5">
          <ChannelSlider
            label="Hue"
            value={Math.round(hsva.h)}
            max={360}
            disabled={disabled}
            track={{ backgroundImage: HUE_GRADIENT }}
            thumb={hueCss(hsva.h)}
            valueText={(hue) => `${hue} degrees`}
            onChange={(hue, final) =>
              emit({ ...latest.current, h: hue }, final)
            }
          />
          <ChannelSlider
            label="Opacity"
            value={Math.round(hsva.a * 100)}
            max={100}
            disabled={disabled}
            checker
            track={{
              backgroundImage: `linear-gradient(to right, transparent, ${solid})`,
            }}
            thumb={`rgb(${Math.round(opaque.r)} ${Math.round(opaque.g)} ${Math.round(opaque.b)} / ${hsva.a})`}
            valueText={(percent) => `${percent}%`}
            onChange={(percent, final) => emitAlpha(percent / 100, final)}
          />
        </div>
      </div>

      <div className="flex min-w-0 items-center gap-1.5">
        <div className={cn(colorFieldBox, "flex-1 px-2")}>
          <ColorCodeInput
            label="Hex"
            value={value}
            disabled={disabled}
            onCommit={(next) => onChange(next, true)}
          />
        </div>
        <div className={cn(colorFieldBox, "w-16 shrink-0")}>
          <AlphaInput
            label="Opacity"
            value={
              parsed === undefined
                ? undefined
                : (parsed.oklch?.a ?? parsed.rgba.a)
            }
            disabled={disabled || parsed === undefined}
            onCommit={(alpha) => {
              if (parsed !== undefined)
                onChange(withAlpha(parsed, alpha), true);
            }}
          />
        </div>
      </div>
    </fieldset>
  );
}

function ChannelSlider({
  label,
  value,
  max,
  disabled,
  track,
  thumb,
  checker = false,
  valueText,
  onChange,
}: {
  label: string;
  value: number;
  max: number;
  disabled: boolean;
  track: { backgroundImage: string };
  thumb: string;
  checker?: boolean;
  valueText: (value: number) => string;
  onChange: (value: number, final: boolean) => void;
}) {
  const read = (next: number | number[]) =>
    Array.isArray(next) ? (next[0] ?? 0) : next;
  return (
    <Slider.Root
      value={value}
      min={0}
      max={max}
      step={1}
      largeStep={10}
      disabled={disabled}
      thumbAlignment="edge"
      onValueChange={(next) => onChange(read(next), false)}
      onValueCommitted={(next) => onChange(read(next), true)}
    >
      <Slider.Control className="flex h-3 w-full touch-none select-none items-center">
        <Slider.Track
          className={cn(
            "relative h-3 w-full rounded-full ring-1 ring-border ring-inset",
            checker && "bg-checker",
          )}
        >
          <span
            aria-hidden="true"
            className="absolute inset-0 rounded-full"
            style={track}
          />
          <Slider.Thumb
            aria-label={label}
            getAriaValueText={(_formatted, raw) => valueText(raw)}
            className="size-3.5 rounded-full shadow-raised ring-2 ring-white outline-none has-focus-visible:ring-ring"
            style={{ backgroundColor: thumb }}
          />
        </Slider.Track>
      </Slider.Control>
    </Slider.Root>
  );
}

// ---- the swatch button and its popover

export interface ColorPopoverProps {
  /** The stored color, or undefined when unset or mixed. */
  value: string | undefined;
  mixed?: boolean;
  /** The color's name, such as `Fill`. */
  label: string;
  disabled?: boolean;
  onChange: (value: string, final: boolean) => void;
  onCancel?: () => void;
  /** A Tokens tab next to Custom; `close` shuts the popover. */
  tokens?: (close: () => void) => ReactNode;
  side?: "left" | "right" | "top" | "bottom";
  className?: string;
}

/**
 * A swatch that opens the picker. With `tokens`, the popover has Custom
 * and Tokens tabs, as in Figma's fill picker.
 */
export function ColorPopover({
  value,
  mixed = false,
  label,
  disabled = false,
  onChange,
  onCancel,
  tokens,
  side = "left",
  className,
}: ColorPopoverProps) {
  const [open, setOpen] = useState(false);
  const picker = (
    <ColorPicker
      value={mixed ? undefined : value}
      label={label}
      disabled={disabled}
      onChange={onChange}
      onCancel={onCancel}
    />
  );
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        disabled={disabled}
        aria-label={`Pick ${label.toLowerCase()}`}
        className={cn(
          "flex size-5 shrink-0 items-center justify-center rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50",
          className,
        )}
      >
        <ColorSwatch value={value} mixed={mixed} />
      </PopoverTrigger>
      <PopoverContent
        side={side}
        align="start"
        sideOffset={12}
        aria-label={`${label} color`}
        className="w-60 p-2"
      >
        {tokens === undefined ? (
          picker
        ) : (
          <Tabs defaultValue="custom" className="gap-2">
            <SegmentedList aria-label={`${label} source`}>
              <SegmentedTab value="custom">Custom</SegmentedTab>
              <SegmentedTab value="tokens">Tokens</SegmentedTab>
            </SegmentedList>
            <TabsPanel value="custom" className="focus-visible:ring-0">
              {picker}
            </TabsPanel>
            <TabsPanel value="tokens" className="focus-visible:ring-0">
              {tokens(() => setOpen(false))}
            </TabsPanel>
          </Tabs>
        )}
      </PopoverContent>
    </Popover>
  );
}

// ---- the field

export interface ColorFieldProps {
  id?: string;
  /** The color's name, such as `Fill`; the hex field's accessible name. */
  label: string;
  /** The stored color, or undefined when unset or mixed. */
  value: string | undefined;
  mixed?: boolean;
  disabled?: boolean;
  placeholder?: string;
  onCommit: (value: string) => void;
  /**
   * A code typed over colors that differ and naming no opacity of its own;
   * each layer should keep its opacity. Without it the code is applied as is.
   */
  onMixedColor?: (typed: ParsedColor) => void;
  /** Sets the opacity of colors that differ, keeping each color. */
  onMixedAlpha?: (alpha: number) => void;
  /** A Tokens tab in the picker; `close` shuts it. */
  tokens?: (close: () => void) => ReactNode;
  className?: string;
}

/**
 * Figma's color row: a swatch that opens the picker, the hex code, and the
 * opacity as a percentage. While the picker is dragged the row shows the
 * color as it moves; the edit is sent once, on release.
 */
export function ColorField({
  id,
  label,
  value,
  mixed = false,
  disabled = false,
  placeholder,
  onCommit,
  onMixedColor,
  onMixedAlpha,
  tokens,
  className,
}: ColorFieldProps) {
  const [preview, setPreview] = useState<string | undefined>(undefined);
  const shown = preview ?? value;
  const showMixed = mixed && preview === undefined;
  const parsed = shown === undefined ? undefined : readColor(shown);
  const alpha =
    showMixed || parsed === undefined
      ? undefined
      : (parsed.oklch?.a ?? parsed.rgba.a);

  const change = (next: string, final: boolean) => {
    if (!final) {
      setPreview(next);
      return;
    }
    setPreview(undefined);
    if (!mixed && next === value) return;
    onCommit(next);
  };

  return (
    <div className={cn("flex min-w-0 items-center gap-1.5", className)}>
      <div
        className={cn(
          colorFieldBox,
          "flex-1 gap-2 pr-2 pl-1",
          disabled && "opacity-50",
        )}
      >
        <ColorPopover
          value={shown}
          mixed={showMixed}
          label={label}
          disabled={disabled}
          tokens={tokens}
          onChange={change}
          onCancel={() => setPreview(undefined)}
        />
        <ColorCodeInput
          id={id}
          label={label}
          value={shown}
          mixed={showMixed}
          disabled={disabled}
          placeholder={placeholder}
          onCommit={(next, typed) => {
            if (showMixed && !typed.explicitAlpha && onMixedColor) {
              onMixedColor(typed);
            } else {
              change(next, true);
            }
          }}
        />
      </div>
      <div
        className={cn(colorFieldBox, "w-14 shrink-0", disabled && "opacity-50")}
      >
        <AlphaInput
          label={`${label} opacity`}
          value={alpha}
          mixed={showMixed}
          disabled={
            disabled ||
            (showMixed ? onMixedAlpha === undefined : parsed === undefined)
          }
          onCommit={(next) => {
            if (showMixed) onMixedAlpha?.(next);
            else if (parsed !== undefined)
              change(withAlpha(parsed, next), true);
          }}
        />
      </div>
    </div>
  );
}
