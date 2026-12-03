import { RANGE_PRESETS, type RevenueRange } from "@asr/core/revenue-range";
import Link from "next/link";
import { buttonClass, inputClass } from "./ui";
import { cn } from "./ui/cn";

/**
 * Date range for revenue reports: preset links plus a custom from/to (a plain GET form, so it works
 * without JavaScript and the URL can be shared). Days are India time.
 */
export function RevenueRangePicker({ base, range, extra }: { base: string; range: Pick<RevenueRange, "preset" | "fromDay" | "toDay" | "label">; extra?: Record<string, string> }) {
  const keep = extra ? Object.entries(extra).map(([k, v]) => `&${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("") : "";
  return (
    <div className="flex flex-col gap-2">
      <nav className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1 text-sm" aria-label="Date range">
        {(Object.keys(RANGE_PRESETS) as (keyof typeof RANGE_PRESETS)[]).map((k) => (
          <Link
            key={k}
            href={`${base}?range=${k}${keep}`}
            aria-current={range.preset === k ? "page" : undefined}
            className={cn("shrink-0 rounded-md border px-2.5 py-1", range.preset === k ? "border-brand bg-brand text-white" : "border-line bg-surface text-muted hover:text-ink")}
          >
            {RANGE_PRESETS[k]}
          </Link>
        ))}
      </nav>
      <form method="get" action={base} className="flex flex-wrap items-end gap-2 text-sm">
        {extra ? Object.entries(extra).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />) : null}
        <label className="flex flex-col gap-1">
          <span className="text-xs text-muted">From</span>
          <input type="date" name="from" defaultValue={range.fromDay} required className={cn(inputClass, "w-40")} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-muted">To</span>
          <input type="date" name="to" defaultValue={range.toDay} required className={cn(inputClass, "w-40")} />
        </label>
        <button type="submit" className={buttonClass(range.preset === "custom" ? "primary" : "secondary", "md")}>
          Apply
        </button>
      </form>
    </div>
  );
}
