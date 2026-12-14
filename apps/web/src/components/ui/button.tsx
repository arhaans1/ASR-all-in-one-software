import { IntentLink as Link } from "@/components/intent-link";
import type { ButtonHTMLAttributes, ComponentProps } from "react";
import { cn } from "./cn";

/*
 * Colours come from tokens (globals.css), so dark mode is decided there: primary uses --action (the brand colour in
 * light mode, near-white with dark text in dark mode), outlines use --control-border (the line colour in light mode,
 * a light grey border in dark mode). See docs/UI.md "Buttons".
 * Every class is written out in full (Tailwind only generates classes it finds in the source). Tailwind puts disabled:
 * and aria-disabled: after hover:, so a disabled button keeps its disabled look under the pointer, and a caller's own
 * hover: class still replaces the variant's (tailwind-merge). A disabled button and an aria-disabled link look the same.
 */
export const VARIANTS = {
  // Disabled: a flat grey, so it never looks like a filled button that should work.
  primary:
    "bg-action text-on-action shadow-xs hover:bg-action-hover disabled:bg-surface-muted disabled:text-subtle disabled:shadow-none disabled:ring-1 disabled:ring-line aria-disabled:bg-surface-muted aria-disabled:text-subtle aria-disabled:shadow-none aria-disabled:ring-1 aria-disabled:ring-line",
  secondary:
    "border border-control-border bg-surface text-ink shadow-xs hover:bg-surface-muted disabled:border-line disabled:bg-surface aria-disabled:border-line aria-disabled:bg-surface",
  ghost: "text-muted hover:bg-surface-muted hover:text-ink disabled:bg-transparent disabled:text-muted aria-disabled:bg-transparent aria-disabled:text-muted",
  danger:
    "border border-control-border bg-surface text-danger shadow-xs hover:bg-danger/10 disabled:border-line disabled:bg-surface aria-disabled:border-line aria-disabled:bg-surface",
} as const;

/** Disabled buttons and aria-disabled links: faded, with the not-allowed cursor. */
const DISABLED = "disabled:cursor-not-allowed disabled:opacity-60 aria-disabled:cursor-not-allowed aria-disabled:opacity-60";

const SIZES = {
  sm: "h-8 gap-1.5 px-3 text-xs",
  md: "h-9 gap-2 px-3.5 text-sm",
  icon: "h-8 w-8 justify-center",
} as const;

export type ButtonVariant = keyof typeof VARIANTS;
export type ButtonSize = keyof typeof SIZES;

export function buttonClass(variant: ButtonVariant = "primary", size: ButtonSize = "md", className?: string) {
  return cn(
    "inline-flex shrink-0 items-center justify-center rounded-lg font-medium whitespace-nowrap transition-colors [&_svg]:size-4",
    DISABLED,
    VARIANTS[variant],
    SIZES[size],
    className,
  );
}

export function Button({
  variant,
  size,
  className,
  type = "button",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant; size?: ButtonSize }) {
  return (
    <button
      {...props}
      type={type}
      aria-disabled={props.disabled ? true : props["aria-disabled"]}
      className={buttonClass(variant, size, className)}
    />
  );
}

/**
 * A link styled as a button. aria-disabled="true" makes it look disabled and stops clicks (pointer-events: none, out of
 * the tab order). No onClick here: it renders in server components, which can't pass event handlers.
 */
export function ButtonLink({ variant, size, className, ...props }: ComponentProps<typeof Link> & { variant?: ButtonVariant; size?: ButtonSize }) {
  const off = props["aria-disabled"] === true || props["aria-disabled"] === "true";
  return <Link {...props} className={buttonClass(variant, size, cn(off && "pointer-events-none", className))} tabIndex={off ? -1 : props.tabIndex} />;
}
