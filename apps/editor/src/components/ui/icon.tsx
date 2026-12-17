import type { LucideIcon, LucideProps } from "lucide-react";
import { cn } from "@/lib/utils";

export interface IconProps extends Omit<LucideProps, "ref"> {
  icon: LucideIcon;
}

/** Lucide at 16px with a 1.5 stroke, hidden from assistive tech. */
export function Icon({ icon: Glyph, className, ...props }: IconProps) {
  return (
    <Glyph
      aria-hidden="true"
      focusable="false"
      size={16}
      strokeWidth={1.5}
      className={cn("shrink-0", className)}
      {...props}
    />
  );
}
