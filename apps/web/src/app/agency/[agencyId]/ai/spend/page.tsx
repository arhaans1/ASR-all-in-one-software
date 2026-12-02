import { getSpend } from "@asr/core";
import { BudgetBanner, MonthPicker, previousMonth, recentMonths, SpendDashboard } from "@/components/ai-spend";
import { PageHeader } from "@/components/ui";
import { asUser, requireAgency } from "@/lib/session";

export const metadata = { title: "AI spend" };
export const dynamic = "force-dynamic";

/** Agency AI spend: every client account, month to date against its cap. */
export default async function AgencyAiSpendPage({ params, searchParams }: { params: Promise<{ agencyId: string }>; searchParams: Promise<{ month?: string }> }) {
  const { agencyId } = await params;
  const ctx = await requireAgency(agencyId);
  const months = recentMonths();
  const wanted = (await searchParams).month;
  const month = wanted && months.includes(wanted) ? wanted : months[0]!;
  const [spend, previous] = await asUser(async (tx) => [await getSpend(tx, { agencyId }, month), await getSpend(tx, { agencyId }, previousMonth(month))] as const);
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
        previousTotal={previous.total}
        csvHref={`/api/ai/spend/csv?agency=${agencyId}&month=${month}`}
        jobHref={(sub, job) => `/s/${sub}/project-studio/jobs/${job}`}
        showAccounts
        settingsHref={canSettings ? `/agency/${agencyId}/ai` : undefined}
      />
    </>
  );
}
