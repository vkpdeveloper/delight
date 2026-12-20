// Small accessible building blocks shared by the library, tokens and assets
// features. Styling comes only from the editor's theme tokens.

import { ChevronRight } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  useEffect,
  useId,
  useRef,
} from "react";
import {
  Button as SharedButton,
  type ButtonProps as SharedButtonProps,
} from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { PanelSearch } from "@/components/ui/panel-section";
import { readableError } from "@/lib/readable-error";
import { cn } from "@/lib/utils";
import { drawerMotion, sectionMotion } from "./motion";

export interface ButtonProps
  extends Omit<SharedButtonProps, "variant" | "size"> {
  variant?: "default" | "secondary" | "ghost" | "destructive";
  size?: "xs" | "sm" | "icon";
}

/**
 * The editor button from the shared kit, defaulting to the quiet secondary
 * style these panels use for most actions.
 */
export function Button({
  variant = "secondary",
  size = "sm",
  ...props
}: ButtonProps) {
  return <SharedButton variant={variant} size={size} {...props} />;
}

const fieldClass =
  "h-7 w-full min-w-0 rounded-md bg-input px-2 text-xs text-foreground tabular-nums placeholder:text-muted-foreground focus-visible:focus-ring aria-invalid:outline-2 aria-invalid:-outline-offset-2 aria-invalid:outline-destructive";

export interface TextFieldProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, "id"> {
  label: string;
  /** Shown under the field and announced with it. */
  error?: string;
  hint?: ReactNode;
  hideLabel?: boolean;
  mono?: boolean;
}

/** A labelled text input with an error line tied to it. */
export function TextField({
  label,
  error,
  hint,
  hideLabel,
  mono,
  className,
  ...props
}: TextFieldProps) {
  const id = useId();
  const messageId = `${id}-message`;
  return (
    <div className={cn("flex min-w-0 flex-col gap-1", className)}>
      <label
        htmlFor={id}
        className={cn("text-xs text-muted-foreground", hideLabel && "sr-only")}
      >
        {label}
      </label>
      <input
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={error || hint ? messageId : undefined}
        className={cn(fieldClass, mono && "font-mono")}
        {...props}
      />
      {error ? (
        <p id={messageId} className="text-xs text-destructive">
          {error}
        </p>
      ) : hint ? (
        <p id={messageId} className="text-xs text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

export interface SelectFieldProps
  extends Omit<SelectHTMLAttributes<HTMLSelectElement>, "id"> {
  label: string;
  hideLabel?: boolean;
  options: readonly { value: string; label: string }[];
}

/** A labelled native select, so it works with every keyboard and reader. */
export function SelectField({
  label,
  hideLabel,
  options,
  className,
  ...props
}: SelectFieldProps) {
  const id = useId();
  return (
    <div className={cn("flex min-w-0 flex-col gap-1", className)}>
      <label
        htmlFor={id}
        className={cn("text-xs text-muted-foreground", hideLabel && "sr-only")}
      >
        {label}
      </label>
      <select id={id} className={fieldClass} {...props}>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}

/** A search box like the Layers and Pages ones: the glass, then the words. */
export function SearchField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return <PanelSearch label={label} value={value} onValueChange={onChange} />;
}

export interface CollapsibleProps {
  title: ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Shown on the right of the header, outside the toggle. */
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}

/** A section whose body expands and collapses with smooth motion. */
export function Collapsible({
  title,
  open,
  onOpenChange,
  actions,
  children,
  className,
}: CollapsibleProps) {
  const reduced = useReducedMotion() ?? false;
  const bodyId = useId();
  return (
    <section className={cn("flex flex-col", className)}>
      <div className="flex items-center gap-1">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => onOpenChange(!open)}
          className="flex h-7 min-w-0 flex-1 items-center rounded-md pr-1 pl-1 text-left text-sm font-medium text-foreground hover:bg-accent focus-visible:focus-ring"
        >
          <motion.span
            aria-hidden="true"
            className="flex text-muted-foreground"
            animate={{ rotate: open ? 90 : 0 }}
            transition={reduced ? { duration: 0 } : { duration: 0.12 }}
          >
            <Icon icon={ChevronRight} />
          </motion.span>
          <span className="truncate">{title}</span>
        </button>
        {actions}
      </div>
      <AnimatePresence initial={false}>
        {open ? (
          <motion.div
            id={bodyId}
            key="body"
            className="overflow-hidden"
            {...sectionMotion(reduced)}
          >
            {children}
          </motion.div>
        ) : null}
      </AnimatePresence>
    </section>
  );
}

export interface DrawerProps {
  title: string;
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
}

/**
 * A non-modal drawer that slides in over the right of its panel. Focus moves
 * into it when it opens and Escape closes it.
 */
export function Drawer({
  title,
  open,
  onClose,
  children,
  footer,
}: DrawerProps) {
  const reduced = useReducedMotion() ?? false;
  return (
    <AnimatePresence>
      {open ? (
        <DrawerBody
          key="drawer"
          title={title}
          onClose={onClose}
          footer={footer}
          motionProps={drawerMotion(reduced)}
        >
          {children}
        </DrawerBody>
      ) : null}
    </AnimatePresence>
  );
}

function DrawerBody({
  title,
  onClose,
  footer,
  children,
  motionProps,
}: Omit<DrawerProps, "open"> & {
  motionProps: ReturnType<typeof drawerMotion>;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const node = ref.current;
    const previous =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const first = node?.querySelector<HTMLElement>(
      "input, select, textarea, button:not([data-drawer-close])",
    );
    first?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeRef.current();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      previous?.focus();
    };
  }, []);

  return (
    <motion.dialog
      ref={ref}
      open
      aria-labelledby={titleId}
      className="scrollbar-quiet absolute inset-y-0 right-0 left-auto z-10 m-0 flex h-full w-full max-w-96 flex-col gap-3 overflow-y-auto border-0 border-l border-border bg-popover p-3 text-popover-foreground shadow-popover"
      {...motionProps}
    >
      <header className="flex items-center justify-between gap-2">
        <h3 id={titleId} className="truncate text-sm font-medium">
          {title}
        </h3>
        <Button
          variant="ghost"
          size="xs"
          data-drawer-close
          onClick={onClose}
          aria-label={`Close ${title}`}
        >
          Close
        </Button>
      </header>
      <div className="flex flex-col gap-3">{children}</div>
      {footer ? (
        <footer className="mt-auto flex justify-end gap-2 pt-2">
          {footer}
        </footer>
      ) : null}
    </motion.dialog>
  );
}

/** A short message: an error, a warning or plain information. */
export function Notice({
  tone,
  title,
  children,
}: {
  tone: "error" | "warning" | "info";
  title?: string;
  children?: ReactNode;
}) {
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      className={cn(
        "flex flex-col gap-1 rounded-md px-2.5 py-2 text-xs",
        tone === "error" && "bg-destructive/10 text-destructive",
        tone === "warning" &&
          "bg-muted text-foreground inset-ring inset-ring-border",
        tone === "info" && "bg-muted text-muted-foreground",
      )}
    >
      {title ? <p className="font-medium">{title}</p> : null}
      {children}
    </div>
  );
}

/** A quiet label such as a tier, a type or a flag. */
export function Badge({
  children,
  tone = "neutral",
}: {
  children: ReactNode;
  tone?: "neutral" | "warning";
}) {
  return (
    <span
      className={cn(
        "inline-flex h-4 shrink-0 items-center rounded-sm px-1 text-2xs font-medium",
        tone === "neutral" && "bg-muted text-muted-foreground",
        tone === "warning" && "bg-destructive/10 text-destructive",
      )}
    >
      {children}
    </span>
  );
}

/**
 * A failed write, in one plain sentence. The server's path and next step
 * are written for agents, so they stay out of the notice.
 */
export function ErrorNotice({
  error,
}: {
  error: { message: string; path?: string; nextAction?: string } | undefined;
}) {
  if (!error) {
    return null;
  }
  return (
    <Notice
      tone="error"
      title={readableError(error, "The change couldn't be saved. Try again.")}
    />
  );
}

/** `1 token`, `3 tokens`. */
export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}
