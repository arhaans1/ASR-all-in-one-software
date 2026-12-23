"use client";

import { daysLabel, isDay, REPORT_DATE_OPTIONS, type DateOption, type DateRangeValue } from "@asr/core/date-range";
import { CalendarDays, Check, ChevronDown, ChevronLeft } from "lucide-react";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { IntentLink as Link } from "@/components/intent-link";
import { buttonClass, cn } from "@/components/ui";
import { DateField } from "@/components/ui/date-field";
import { DropdownItem, DropdownMenu, DropdownSeparator } from "@/components/ui/overlay";

type Names = { range: string; from: string; to: string };
const NAMES: Names = { range: "range", from: "from", to: "to" };

type Props = {
  /** The presets offered; an id is what's kept as `range`. */
  options?: DateOption[];
  /** The dates now (pickedDates in core); empty is the first option ("Any time"). */
  value: DateRangeValue;
  /** What it's for, before the dates: "Added" gives "Added: Last 7 days". */
  prefix?: string;
  /** Its name for screen readers. */
  label?: string;
  /** Shown under the presets, e.g. when "last N days" leaves today out. */
  note?: string;
  size?: "sm" | "md";
  align?: "start" | "end";
  className?: string;
};

/**
 * The app's one date control (docs/DATE-RANGES.md): a button with the dates now, opening the presets and "Custom
 * dates" (a first and a last day, both included). It works in three ways:
 *
 *  - on its own, each choice is a link to this page with `?range=` (or `range=custom&from=&to=`), every other value
 *    in the address kept but the page number (`drop`);
 *  - with `onChange`, it gives the choice to the component around it;
 *  - DateRangeInput, below, is for a filter form with its own Apply button.
 */
export function DateRangePicker({ onChange, names = NAMES, drop = ["page"], keepDays = false, ...props }: Props & { onChange?: (v: DateRangeValue) => void; names?: Names; drop?: string[]; /** `days` in the address is another control's. */ keepDays?: boolean }) {
  const pathname = usePathname();
  const params = useSearchParams();
  const href = (v: DateRangeValue) => {
    const q = new URLSearchParams(params?.toString() ?? "");
    // `days` is the older way to say the range.
    for (const k of [...drop, ...(keepDays ? [] : ["days"]), names.range, names.from, names.to]) q.delete(k);
    if (v.range) q.set(names.range, v.range);
    if (v.from) q.set(names.from, v.from);
    if (v.to) q.set(names.to, v.to);
    const s = q.toString();
    return s ? `${pathname}?${s}` : (pathname ?? "");
  };
  return (
    <Picker
      {...props}
      choice={(v, close, rest, children) =>
        onChange ? (
          <button
            type="button"
            {...rest}
            onClick={() => {
              close();
              onChange(v);
            }}
          >
            {children}
          </button>
        ) : (
          <Link href={href(v)} onClick={close} {...rest}>
            {children}
          </Link>
        )
      }
    />
  );
}

/** The picker in a GET form: the form sends `range`, `from` and `to` (nothing for "Any time") with its other fields. */
export function DateRangeInput({ value, submit = false, ...props }: Props & { /** Send the form as soon as dates are picked. */ submit?: boolean }) {
  // The page's own dates again whenever they change (Clear filters, Back).
  return <InputState key={`${value.range ?? ""}|${value.from ?? ""}|${value.to ?? ""}`} value={value} submit={submit} {...props} />;
}

function InputState({ value: initial, submit, ...props }: Props & { submit: boolean }) {
  const [value, setValue] = useState(initial);
  const box = useRef<HTMLSpanElement>(null);
  const picked = useRef(false);
  useEffect(() => {
    // Once the hidden fields below have the new dates.
    if (submit && picked.current) box.current?.closest("form")?.requestSubmit();
    picked.current = false;
  }, [value, submit]);
  const custom = value.range === "custom" || !value.range;
  return (
    <span ref={box} className="contents">
      {value.range ? <input type="hidden" name="range" value={value.range} /> : null}
      {custom && value.from ? <input type="hidden" name="from" value={value.from} /> : null}
      {custom && value.to ? <input type="hidden" name="to" value={value.to} /> : null}
      <DateRangePicker
        {...props}
        value={value}
        onChange={(v) => {
          picked.current = true;
          setValue(v);
        }}
      />
    </span>
  );
}

type Rest = { className?: string; "aria-current"?: "true"; "data-date-option"?: string };

function Picker({
  options = REPORT_DATE_OPTIONS,
  value,
  prefix,
  label = "Date range",
  note,
  size = "md",
  align = "end",
  className,
  choice,
}: Props & { choice: (v: DateRangeValue, close: () => void, rest: Rest, children: ReactNode) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState(false);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const any = options.find((o) => o.id === "all");
  const isCustom = value.range === "custom" || (!value.range && !!(value.from || value.to));
  const current = isCustom ? null : (options.find((o) => o.id === value.range) ?? (value.range ? null : any));
  const dates = daysLabel(value.from, value.to);
  const text = current?.label ?? (dates || any?.label || "Pick dates");
  const close = () => setOpen(false);
  const change = (o: boolean) => {
    setOpen(o);
    if (o) {
      setCustom(false);
      setFrom(value.from ?? "");
      setTo(value.to ?? "");
    }
  };
  // Filters may leave a side open; a report needs both days.
  const ready = (any ? isDay(from) || isDay(to) : isDay(from) && isDay(to)) && !(from && to && from > to);
  const apply = cn(buttonClass("primary", "sm"), "w-full justify-center");
  return (
    <DropdownMenu
      open={open}
      onOpenChange={change}
      align={align}
      className="w-60"
      trigger={
        <button
          type="button"
          aria-label={`${label}: ${text}`}
          title={dates || undefined}
          className={cn(buttonClass("secondary", size), "max-w-full font-normal", className)}
          data-date-range={value.range ?? (isCustom ? "custom" : "all")}
        >
          <CalendarDays className="text-muted" />
          <span className="truncate">{prefix ? `${prefix}: ${text}` : text}</span>
          <ChevronDown className="text-muted" />
        </button>
      }
    >
      {custom ? (
        // The menu's own keys (arrows, first letters, Tab) stay out of the date boxes.
        <div
          role="group"
          aria-label="Custom dates"
          className="flex flex-col gap-3 p-2"
          onKeyDown={(e: KeyboardEvent) => {
            if (e.key !== "Escape") e.stopPropagation();
          }}
          data-date-custom=""
        >
          <button type="button" onClick={() => setCustom(false)} className="-ml-1 inline-flex items-center gap-1 self-start text-xs font-medium text-muted hover:text-ink">
            <ChevronLeft className="size-3.5" /> All dates
          </button>
          <label className="text-xs font-medium text-muted">
            From
            <DateField value={from} onChange={setFrom} aria-label="From" className="mt-1 w-full" />
          </label>
          <label className="text-xs font-medium text-muted">
            To
            <DateField value={to} onChange={setTo} min={from || undefined} aria-label="To" className="mt-1 w-full" />
          </label>
          {from && to && from > to ? <p className="text-xs text-danger">The last day is before the first.</p> : null}
          {ready ? (
            choice({ range: "custom", ...(isDay(from) ? { from } : {}), ...(isDay(to) ? { to } : {}) }, close, { className: apply }, "Show these dates")
          ) : (
            <button type="button" disabled className={apply}>
              Show these dates
            </button>
          )}
        </div>
      ) : (
        <>
          {options.map((o) => (
            <DropdownItem key={o.id} asChild>
              {choice(
                o.id === "all" ? {} : { range: o.id },
                close,
                { className: "w-full text-left", "aria-current": o === current ? "true" : undefined, "data-date-option": o.id },
                <>
                  <span className={cn("flex-1", o === current && "font-medium")}>{o.label}</span>
                  {o === current ? <Check aria-hidden /> : null}
                </>,
              )}
            </DropdownItem>
          ))}
          <DropdownSeparator />
          <DropdownItem onSelect={() => setCustom(true)} keepOpen>
            <span className={cn("flex-1", isCustom && "font-medium")}>Custom dates…</span>
            {isCustom ? <Check aria-hidden /> : null}
          </DropdownItem>
          {note ? <p className="px-2 py-1.5 text-xs text-muted">{note}</p> : null}
        </>
      )}
    </DropdownMenu>
  );
}
