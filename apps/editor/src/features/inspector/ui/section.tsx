import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { type ReactNode, useId, useState } from "react";
import { durations, easings, seconds } from "../motion-tokens";

/**
 * A collapsible inspector section. The title is a button with
 * `aria-expanded`; the body fades and rises in, or appears at once with
 * reduced motion.
 */
export function Section({
  title,
  actions,
  children,
  defaultOpen = true,
}: {
  title: string;
  actions?: ReactNode;
  children: ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();
  const reduce = useReducedMotion() === true;
  const transition = reduce
    ? { duration: durations.instant }
    : { duration: seconds(durations.fast), ease: easings.standard };
  return (
    <section
      aria-labelledby={`${id}-title`}
      className="min-w-0 border-border border-b px-3 py-3 last:border-b-0"
    >
      <div className="flex min-w-0 items-center justify-between gap-2">
        <h3 id={`${id}-title`} className="min-w-0 font-medium text-sm">
          <button
            type="button"
            aria-expanded={open}
            aria-controls={`${id}-body`}
            className="max-w-full truncate rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => setOpen((value) => !value)}
          >
            {title}
          </button>
        </h3>
        {actions}
      </div>
      <AnimatePresence initial={false}>
        {open ? (
          <motion.div
            key="body"
            id={`${id}-body`}
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={transition}
            className="mt-2 grid min-w-0 grid-cols-2 gap-2"
          >
            {children}
          </motion.div>
        ) : null}
      </AnimatePresence>
    </section>
  );
}
