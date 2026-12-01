import { REPORT_RANGES, type ReportDays } from "@asr/core";
import Link from "next/link";
import { cn } from "./ui/cn";

export function RangeTabs({ base, days }: { base: string; days: ReportDays }) {
  return (
    <nav className="inline-flex rounded-lg border border-line bg-surface p-0.5 text-sm" aria-label="Date range">
      {(Object.keys(REPORT_RANGES) as unknown as ReportDays[]).map((d) => (
        <Link key={d} href={`${base}?days=${d}`} aria-current={Number(d) === days ? "page" : undefined} className={cn("rounded-md px-3 py-1", Number(d) === days ? "bg-brand text-white" : "text-muted hover:text-ink")}>
          {REPORT_RANGES[d]}
        </Link>
      ))}
    </nav>
  );
}
