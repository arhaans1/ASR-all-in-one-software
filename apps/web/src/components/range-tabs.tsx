import { REPORT_RANGES, type ReportDays } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { cn } from "./ui/cn";

/** `query`: other parameters to keep ("model=last&by=campaign"). */
export function RangeTabs({ base, days, query }: { base: string; days: ReportDays; query?: string }) {
  return (
    <nav className="inline-flex rounded-lg border border-line bg-surface p-0.5 text-sm" aria-label="Date range">
      {(Object.keys(REPORT_RANGES) as unknown as ReportDays[]).map((d) => (
        <Link key={d} href={`${base}?days=${d}${query ? `&${query}` : ""}`} aria-current={Number(d) === days ? "page" : undefined} className={cn("rounded-md px-3 py-1", Number(d) === days ? "bg-action text-on-action" : "text-muted hover:text-ink")}>
          {REPORT_RANGES[d]}
        </Link>
      ))}
    </nav>
  );
}
