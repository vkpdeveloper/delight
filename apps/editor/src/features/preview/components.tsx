// Trusted renderers for linked components. The preview never runs a
// component's stored source: each approved component kind has a renderer
// here that applies the definition's classes, declared properties and slots
// to plain elements. Anything without a renderer draws as a generic block.

import type { ComponentDefinition, ScalarValue } from "@delight/protocol";
import {
  type ComponentType,
  createContext,
  Fragment,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
} from "react";
import { cn } from "@/lib/utils";
import type { TrustedComponentProps } from "./render-context";
import { useControlState } from "./state";

/** Elements a keyboard can reach, in document order. */
export const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function text(value: ScalarValue | undefined): string | undefined {
  if (value === undefined || value === "") return undefined;
  return String(value);
}

function flag(value: ScalarValue | undefined): boolean {
  return value === true || value === "true";
}

/** The slots in the definition's order, then any the instance adds. */
function orderedSlots(
  definition: ComponentDefinition,
  slots: ReadonlyMap<string, ReactNode>,
  skip: readonly string[] = [],
): ReactNode[] {
  const names = [
    "children",
    ...definition.slots.map((slot) => slot.name),
    ...slots.keys(),
  ];
  const seen = new Set<string>(skip);
  const result: ReactNode[] = [];
  for (const name of names) {
    if (seen.has(name)) continue;
    seen.add(name);
    const content = slots.get(name);
    // Each slot is keyed by its name, so React can tell them apart.
    if (content !== undefined) {
      result.push(<Fragment key={name}>{content}</Fragment>);
    }
  }
  return result;
}

/** What a dialog shares with the controls inside it. */
interface DialogControls {
  close: () => void;
}

const DialogContext = createContext<DialogControls | null>(null);

function ButtonRenderer({
  node,
  className,
  props,
  slots,
  attributes,
  interactive,
}: TrustedComponentProps) {
  const dialog = useContext(DialogContext);
  const loading = flag(props.loading);
  const disabled = flag(props.disabled) || loading;
  const label = text(props.label) ?? text(props.text);
  const content = slots.get("children") ?? label ?? node.name;
  const ariaLabel = node.props.ariaLabel;
  const closes = props.action === "close-dialog";
  return (
    <button
      {...attributes}
      type={props.type === "submit" ? "submit" : "button"}
      className={className}
      disabled={disabled}
      aria-busy={loading || undefined}
      aria-label={ariaLabel?.kind === "string" ? ariaLabel.value : undefined}
      data-dialog-close={closes ? "" : undefined}
      onClick={
        closes && interactive && dialog ? () => dialog.close() : undefined
      }
    >
      {slots.get("leading")}
      {content}
      {slots.get("trailing")}
    </button>
  );
}

function FieldLabel({ id, label }: { id: string; label: string | undefined }) {
  if (!label) return null;
  return (
    <label htmlFor={id} className="text-sm font-medium">
      {label}
    </label>
  );
}

function InputRenderer({
  node,
  className,
  props,
  attributes,
  interactive,
}: TrustedComponentProps) {
  const id = useId();
  const [state, update] = useControlState(node.id);
  const label = text(props.label);
  const description = text(props.description);
  const value = state?.value ?? text(props.value) ?? "";
  const type = ["email", "password", "number", "search", "tel", "url"].includes(
    String(props.type),
  )
    ? String(props.type)
    : "text";
  return (
    <div {...attributes} className="grid gap-1.5">
      <FieldLabel id={id} label={label} />
      <input
        id={id}
        type={type}
        className={className}
        value={value}
        placeholder={text(props.placeholder)}
        disabled={flag(props.disabled)}
        required={flag(props.required)}
        readOnly={!interactive}
        aria-label={label ? undefined : node.name}
        aria-describedby={description ? `${id}-description` : undefined}
        onChange={(event) => update({ value: event.currentTarget.value })}
      />
      {description ? (
        <p id={`${id}-description`} className="text-sm opacity-70">
          {description}
        </p>
      ) : null}
    </div>
  );
}

function TextareaRenderer({
  node,
  className,
  props,
  attributes,
  interactive,
}: TrustedComponentProps) {
  const id = useId();
  const [state, update] = useControlState(node.id);
  const label = text(props.label);
  return (
    <div {...attributes} className="grid gap-1.5">
      <FieldLabel id={id} label={label} />
      <textarea
        id={id}
        className={className}
        value={state?.value ?? text(props.value) ?? ""}
        placeholder={text(props.placeholder)}
        disabled={flag(props.disabled)}
        readOnly={!interactive}
        aria-label={label ? undefined : node.name}
        onChange={(event) => update({ value: event.currentTarget.value })}
      />
    </div>
  );
}

function CheckboxRenderer({
  node,
  className,
  props,
  attributes,
  interactive,
}: TrustedComponentProps) {
  const [state, update] = useControlState(node.id);
  const checked = state?.checked ?? flag(props.checked);
  const label = text(props.label) ?? node.name;
  return (
    <label {...attributes} className="inline-flex items-center gap-2">
      <input
        type="checkbox"
        className={className}
        checked={checked}
        disabled={flag(props.disabled)}
        readOnly={!interactive}
        onChange={(event) => {
          if (interactive) update({ checked: event.currentTarget.checked });
        }}
      />
      <span>{label}</span>
    </label>
  );
}

/**
 * A modal dialog that behaves the way the exported one should: it opens from
 * its trigger, moves focus inside, keeps Tab within itself, closes on Escape,
 * the backdrop or a close control, and returns focus to whatever opened it.
 */
function DialogRenderer({
  node,
  definition,
  className,
  props,
  slots,
  attributes,
  interactive,
}: TrustedComponentProps) {
  const titleId = useId();
  const descriptionId = useId();
  const [state, update] = useControlState(node.id);
  const open = state?.open ?? flag(props.open);
  const panelRef = useRef<HTMLDialogElement>(null);
  const triggerRef = useRef<HTMLSpanElement>(null);
  const returnRef = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(open);
  const title = text(props.title) ?? node.name;
  const description = text(props.description);
  const triggerLabel = text(props.triggerLabel);

  const close = () => update({ open: false });
  const openFrom = (target: EventTarget | null) => {
    const origin = target as HTMLElement | null;
    returnRef.current =
      (origin?.closest?.(FOCUSABLE) as HTMLElement | null) ??
      (origin?.ownerDocument?.activeElement as HTMLElement | null) ??
      null;
    update({ open: true });
  };

  // A trigger placed in the trigger slot opens the dialog when clicked.
  useEffect(() => {
    const wrapper = triggerRef.current;
    if (!wrapper || !interactive) return;
    const onClick = (event: Event) => {
      // The path reaches into a trigger drawn in a shadow root of its own,
      // as on the canvas, where `target` stops at the root's element.
      // Preview draws in a frame of its own, so `instanceof` can't be used.
      let control: Element | undefined;
      for (const item of event.composedPath()) {
        if (item === wrapper) break;
        const element = item as Partial<Element>;
        if (element.matches?.(FOCUSABLE)) {
          control = item as Element;
          break;
        }
      }
      if (!control || control.hasAttribute("disabled")) return;
      openFrom(control);
    };
    wrapper.addEventListener("click", onClick);
    return () => wrapper.removeEventListener("click", onClick);
  });

  // Focus moves in on open and back to the trigger on close.
  useLayoutEffect(() => {
    if (open === wasOpen.current) return;
    wasOpen.current = open;
    if (open) {
      const panel = panelRef.current;
      panel
        ?.querySelector<HTMLElement>(FOCUSABLE)
        ?.focus({ preventScroll: true });
      return;
    }
    const target = returnRef.current;
    returnRef.current = null;
    if (target?.isConnected) target.focus({ preventScroll: true });
  }, [open]);

  // Escape closes; Tab and Shift+Tab stay inside the dialog.
  useEffect(() => {
    const panel = panelRef.current;
    if (!open || !panel || !interactive) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        update({ open: false });
        return;
      }
      if (event.key !== "Tab") return;
      const items = [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)];
      if (items.length === 0) {
        event.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = panel.ownerDocument.activeElement;
      if (event.shiftKey && active === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first?.focus();
      }
    };
    panel.addEventListener("keydown", onKeyDown);
    return () => panel.removeEventListener("keydown", onKeyDown);
  }, [open, interactive, update]);

  const trigger = slots.get("trigger") ?? (
    <button
      type="button"
      className="inline-flex h-9 items-center rounded-md border border-current/20 px-3 text-sm font-medium"
      onClick={
        interactive ? (event) => openFrom(event.currentTarget) : undefined
      }
    >
      {triggerLabel ?? title}
    </button>
  );

  return (
    <DialogContext.Provider value={{ close }}>
      <div {...attributes} className="contents">
        <span ref={triggerRef} className="contents">
          {trigger}
        </span>
        {open ? (
          <div className="fixed inset-0 z-50 grid place-items-center p-4">
            <button
              type="button"
              tabIndex={-1}
              aria-label="Close dialog"
              className="absolute inset-0 bg-black/50"
              onClick={interactive ? close : undefined}
            />
            <dialog
              ref={panelRef}
              open
              aria-modal="true"
              aria-labelledby={titleId}
              aria-describedby={description ? descriptionId : undefined}
              className={cn("relative m-0 grid gap-4", className)}
            >
              <h2 id={titleId} className="text-lg font-semibold">
                {title}
              </h2>
              {description ? (
                <p id={descriptionId} className="text-sm opacity-70">
                  {description}
                </p>
              ) : null}
              {orderedSlots(definition, slots, ["trigger"])}
              <button
                type="button"
                data-dialog-close=""
                aria-label="Close"
                className="absolute top-3 right-3 grid size-7 place-items-center rounded-md text-base leading-none opacity-70"
                onClick={interactive ? close : undefined}
              >
                ×
              </button>
            </dialog>
          </div>
        ) : null}
      </div>
    </DialogContext.Provider>
  );
}

/** Cards, badges and anything else: a block holding its text and slots. */
function GenericRenderer({
  definition,
  className,
  props,
  slots,
  attributes,
}: TrustedComponentProps) {
  const title = text(props.title);
  const description = text(props.description);
  const label = text(props.label) ?? text(props.text);
  return (
    <div {...attributes} className={className}>
      {title ? <h3 className="font-semibold">{title}</h3> : null}
      {description ? <p className="opacity-70">{description}</p> : null}
      {label && !title ? <span>{label}</span> : null}
      {orderedSlots(definition, slots)}
    </div>
  );
}

type Renderer = ComponentType<TrustedComponentProps>;

const RENDERERS: Partial<Record<string, Renderer>> = {
  button: ButtonRenderer,
  input: InputRenderer,
  textarea: TextareaRenderer,
  checkbox: CheckboxRenderer,
  dialog: DialogRenderer,
};

/**
 * `@shadcn/button` and `Button` both name the `button` renderer. A part of a
 * family, such as `DialogTitle` from `@shadcn/dialog`, is its own kind
 * (`dialog-title`), so it never draws as the whole dialog.
 */
export function componentKind(definition: ComponentDefinition): string {
  const name = definition.name
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase();
  const item = definition.source.registryItem;
  const family = item?.split("/").pop()?.toLowerCase();
  if (family) return name.startsWith(`${family}-`) ? name : family;
  return name;
}

/** The trusted renderer for a component definition. */
export function trustedComponent(definition: ComponentDefinition): Renderer {
  return RENDERERS[componentKind(definition)] ?? GenericRenderer;
}
