import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/*
 * Every button presses in a little (97%) while held and springs back on
 * release, so a click is felt as well as seen. The primary button carries
 * the brand gradient with a faint top highlight and a darker edge, so it
 * reads as a raised key rather than a flat block of color.
 */
export const buttonVariants = cva(
  "inline-flex shrink-0 select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-md font-medium text-sm outline-none transition-[color,background-color,box-shadow,filter,scale] duration-120 ease-delight focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card active:scale-97 active:duration-75 disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4",
  {
    variants: {
      variant: {
        default:
          "bg-brand text-white shadow-raised inset-shadow-brand hover:brightness-110 active:brightness-95",
        secondary:
          "bg-secondary text-secondary-foreground shadow-raised ring-1 ring-border hover:bg-accent",
        ghost:
          "text-foreground hover:bg-accent aria-pressed:bg-iris-soft aria-pressed:text-iris data-popup-open:bg-accent",
        destructive: "text-destructive hover:bg-destructive/10",
        link: "text-iris underline-offset-4 hover:underline",
      },
      size: {
        xs: "h-6 px-2 text-xs",
        sm: "h-7 px-2.5",
        md: "h-8 px-3",
        lg: "h-9 px-4 text-base",
        icon: "size-7",
      },
    },
    defaultVariants: { variant: "default", size: "sm" },
  },
);

export type ButtonProps = ComponentProps<"button"> &
  VariantProps<typeof buttonVariants>;

export function Button({ className, variant, size, ...props }: ButtonProps) {
  return (
    <button
      type="button"
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  );
}
