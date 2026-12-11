"use client";

import { CalendarDays } from "lucide-react";
import { useState } from "react";
import { cn } from "./cn";
import { isoDateLabel } from "./format";

/**
 * A date box that always reads "11 Dec 2026". A plain date input shows the browser's own order (12/11/2026 in a US
 * browser); here the browser's picker still opens on click or tap, and the form gets YYYY-MM-DD under `name`.
 */
export function DateField({
  name,
  value: controlled,
  defaultValue = "",
  min,
  max,
  required,
  placeholder = "Pick a date",
  className,
  onChange,
  "aria-label": ariaLabel,
  id,
}: {
  name?: string;
  /** Pass with onChange to control the value from outside. */
  value?: string;
  defaultValue?: string;
  min?: string;
  max?: string;
  required?: boolean;
  placeholder?: string;
  className?: string;
  onChange?: (value: string) => void;
  "aria-label"?: string;
  id?: string;
}) {
  const [inner, setValue] = useState(defaultValue);
  const value = controlled ?? inner;
  const label = isoDateLabel(value);
  return (
    <div className={cn("relative inline-flex h-9 min-w-36 items-center gap-2 rounded-lg border border-line bg-surface px-3 text-sm shadow-xs focus-within:border-brand focus-within:ring-3 focus-within:ring-brand/15", className)}>
      <CalendarDays className="size-4 shrink-0 text-muted" aria-hidden />
      <span className={cn("truncate tabular-nums", label ? "text-ink" : "text-subtle")} aria-hidden>
        {label || placeholder}
      </span>
      <input
        id={id}
        type="date"
        name={name}
        value={value}
        min={min}
        max={max}
        required={required}
        aria-label={ariaLabel}
        onChange={(e) => {
          setValue(e.currentTarget.value);
          onChange?.(e.currentTarget.value);
        }}
        onClick={(e) => {
          try {
            e.currentTarget.showPicker?.();
          } catch {
            // Some browsers refuse showPicker outside a direct tap; the native control still opens.
          }
        }}
        className="absolute inset-0 size-full cursor-pointer opacity-0"
      />
    </div>
  );
}
