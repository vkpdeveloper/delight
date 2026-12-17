import { cn } from "@/lib/utils";

/**
 * Delight's own component glyph: four dots set as a diamond, drawn to
 * match lucide's 16px grid and 1.5 stroke. Instances use the outline.
 */
export function ComponentGlyph({
  outline = false,
  className,
}: {
  outline?: boolean;
  className?: string;
}) {
  const dot = outline
    ? { fill: "none", stroke: "currentColor", strokeWidth: 1.5 }
    : { fill: "currentColor" };
  return (
    <svg
      viewBox="0 0 16 16"
      width={16}
      height={16}
      aria-hidden="true"
      focusable="false"
      className={cn("shrink-0", className)}
    >
      <circle cx="8" cy="3.5" r="2" {...dot} />
      <circle cx="3.5" cy="8" r="2" {...dot} />
      <circle cx="12.5" cy="8" r="2" {...dot} />
      <circle cx="8" cy="12.5" r="2" {...dot} />
    </svg>
  );
}

/** The Delight mark: an iris rounded square with a soft crescent. */
export function DelightMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 20 20"
      width={20}
      height={20}
      aria-hidden="true"
      focusable="false"
      className={cn("shrink-0", className)}
    >
      <rect width="20" height="20" rx="6" className="fill-iris" />
      <path
        d="M7 5.5h3.25a4.5 4.5 0 0 1 0 9H7z"
        className="fill-primary-foreground"
      />
      <circle cx="10" cy="10" r="1.6" className="fill-iris" />
    </svg>
  );
}
