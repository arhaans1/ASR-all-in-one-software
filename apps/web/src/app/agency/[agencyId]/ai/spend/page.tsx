import { getSpend, getSpendTotal } from "@asr/core";
import { BudgetBanner, MonthPicker, previousMonth, recentMonths, SpendDashboard } from "@/components/ai-spend";
import { PageHeader } from "@/components/ui";
import { asUser, startLoading, requireAgencySection } from "@/lib/session";

export const metadata = { title: "AI spend" };
export const dynamic = "force-dynamic";

/** Agency AI spend: every client account, month to date against its cap. */
export default async function AgencyAiSpendPage({ params, searchParams }: { params: Promise<{ agencyId: string }>; searchParams: Promise<{ month?: string }> }) {
  const { agencyId } = await params;
  const months = recentMonths();
  const wanted = (await searchParams).month;
  const month = wanted && months.includes(wanted) ? wanted : months[0]!;
  // Read-only and under row-level security: start before the access check, the month's breakdown and last month's
  // total side by side (each its own transaction).
  const data = startLoading(Promise.all([asUser((tx) => getSpend(tx, { agencyId }, month)), asUser((tx) => getSpendTotal(tx, { agencyId }, previousMonth(month)))]));
  const ctx = await requireAgencySection(agencyId, "ai_spend");
  const [spend, previousTotal] = await data();
  const canSettings = ctx.role === "platform_admin" || ctx.permissions.includes("ai_settings.manage");
  const warn = month === months[0] ? spend.bySubAccount.filter((r) => r.cap !== null && r.cost >= r.cap * 0.8).map((r) => ({ name: r.name, spend: r.cost, cap: r.cap! })) : [];
  return (
    <>
      <PageHeader title="AI spend" description="What the generators cost, per client account, project, person and job. Providers bill your agency directly at these prices." />
      <BudgetBanner items={warn} />
      <div className="mb-4">
        <MonthPicker months={months} month={month} href={(m) => `/agency/${agencyId}/ai/spend?month=${m}`} />
      </div>
      <SpendDashboard
        spend={spend}
        month={month}
        previousTotal={previousTotal}
        csvHref={`/api/ai/spend/csv?agency=${agencyId}&month=${month}`}
        jobHref={(sub, job) => `/s/${sub}/project-studio/jobs/${job}`}
        showAccounts
        settingsHref={canSettings ? `/agency/${agencyId}/ai` : undefined}
      />
    </>
  );
}
