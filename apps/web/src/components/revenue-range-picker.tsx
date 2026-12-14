import { RANGE_PRESETS, type RevenueRange } from "@asr/core/revenue-range";
import { IntentLink as Link } from "@/components/intent-link";
import { buttonClass } from "./ui";
import { cn } from "./ui/cn";
import { DateField } from "./ui/date-field";

/**
 * Date range for revenue reports: preset links plus a custom from/to (a plain GET form, so it works
 * without JavaScript and the URL can be shared). Days are India time.
 */
export function RevenueRangePicker({ base, range, extra }: { base: string; range: Pick<RevenueRange, "preset" | "fromDay" | "toDay" | "label">; extra?: Record<string, string> }) {
  const keep = extra ? Object.entries(extra).map(([k, v]) => `&${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("") : "";
  return (
    <div className="flex flex-col gap-2">
      <nav className="no-scrollbar -mx-1 flex gap-1 overflow-x-auto px-1 pb-1 text-sm" aria-label="Date range">
        {(Object.keys(RANGE_PRESETS) as (keyof typeof RANGE_PRESETS)[]).map((k) => (
          <Link
            key={k}
            href={`${base}?range=${k}${keep}`}
            aria-current={range.preset === k ? "page" : undefined}
            className={cn("shrink-0 rounded-lg border px-2.5 py-1 font-medium transition-colors", range.preset === k ? "border-action bg-action text-on-action" : "border-line bg-surface text-muted hover:border-line-strong hover:text-ink")}
          >
            {RANGE_PRESETS[k]}
          </Link>
        ))}
      </nav>
      <form method="get" action={base} className="flex flex-wrap items-end gap-2 text-sm">
        {extra ? Object.entries(extra).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />) : null}
        <label className="flex flex-col gap-1">
          <span className="text-xs text-muted">From</span>
          <DateField name="from" defaultValue={range.fromDay} required aria-label="From" className="w-40" />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-muted">To</span>
          <DateField name="to" defaultValue={range.toDay} required aria-label="To" className="w-40" />
        </label>
        <button type="submit" className={buttonClass(range.preset === "custom" ? "primary" : "secondary", "md")}>
          Apply
        </button>
      </form>
    </div>
  );
}
