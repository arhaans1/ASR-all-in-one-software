import { BarChart3, LayoutDashboard, MousePointerClick } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { cn } from "./ui/cn";

export type ReportingView = "overview" | "google-analytics" | "clarity";

const VIEWS: { key: ReportingView; label: string; short: string; path: string; icon: typeof BarChart3; data: Record<string, string> }[] = [
  { key: "overview", label: "Overview", short: "Overview", path: "", icon: LayoutDashboard, data: { "data-reporting-overview-link": "" } },
  { key: "google-analytics", label: "Google Analytics", short: "Analytics", path: "/google-analytics", icon: BarChart3, data: { "data-ga-report-link": "" } },
  { key: "clarity", label: "Microsoft Clarity", short: "Clarity", path: "/clarity", icon: MousePointerClick, data: { "data-clarity-report-link": "" } },
];

/**
 * Reporting's views as one segmented control (the same look as a project's List / Board / Timeline switcher): Overview,
 * Google Analytics and Microsoft Clarity. Full width with equal segments on a phone, so every view is a clear tap target;
 * on a wider screen it sits at its natural width. Shorter labels on the narrowest screens.
 */
export function ReportingTabs({ subAccountId, current, className }: { subAccountId: string; current: ReportingView; className?: string }) {
  const base = `/s/${subAccountId}/reporting`;
  return (
    <nav aria-label="Reporting views" className={cn("mb-5 print:hidden", className)} data-reporting-tabs="">
      <div className="flex w-full rounded-xl border border-line bg-surface p-1 shadow-xs sm:inline-flex sm:w-auto">
        {VIEWS.map((v) => {
          const on = v.key === current;
          const Icon = v.icon;
          return (
            <Link
              key={v.key}
              href={`${base}${v.path}`}
              aria-current={on ? "page" : undefined}
              data-warm=""
              {...v.data}
              className={cn(
                "inline-flex min-h-10 flex-1 items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-sm whitespace-nowrap transition-colors sm:flex-none sm:px-4",
                on ? "bg-brand-soft font-semibold text-brand shadow-xs" : "font-medium text-muted hover:bg-surface-muted hover:text-ink",
              )}
            >
              <Icon aria-hidden className="hidden size-4 shrink-0 sm:block" />
              <span className="min-[420px]:hidden">{v.short}</span>
              <span className="hidden min-[420px]:inline">{v.label}</span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
