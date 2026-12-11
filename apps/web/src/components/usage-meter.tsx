import { cn } from "./ui/cn";

const fmt = (n: number) => n.toLocaleString("en-IN");

/** One usage bar: "used of limit", turning amber at 80% and red at 100%. */
export function UsageMeter({ label, used, limit, hint, format = fmt }: { label: string; used: number; limit: number | null; hint?: string; format?: (n: number) => string }) {
  const pct = limit === null ? 0 : limit === 0 ? (used > 0 ? 100 : 0) : Math.min(100, (used / limit) * 100);
  const tone = pct >= 100 ? "bg-danger" : pct >= 80 ? "bg-warning" : "bg-brand";
  return (
    <div>
      <div className="mb-1.5 flex items-baseline justify-between gap-3 text-sm">
        <span className="font-medium text-ink">{label}</span>
        <span className="text-muted tabular-nums">
          {format(used)} {limit === null ? <span>· unlimited</span> : <>of {format(limit)}</>}
        </span>
      </div>
      {limit === null ? (
        // No limit: an empty dashed track, so it never reads as "full".
        <div className="h-2 rounded-full border border-dashed border-line-strong" role="meter" aria-label={`${label}: unlimited`} aria-valuenow={used} aria-valuemin={0} />
      ) : (
        <div className="h-2 overflow-hidden rounded-full bg-surface-muted" role="meter" aria-label={label} aria-valuenow={used} aria-valuemin={0} aria-valuemax={limit}>
          <div className={cn("h-full rounded-full transition-all", tone)} style={{ width: `${pct}%` }} />
        </div>
      )}
      {hint ? <p className="mt-1 text-xs text-muted">{hint}</p> : null}
    </div>
  );
}
