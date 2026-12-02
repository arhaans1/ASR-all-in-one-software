import { budgetStatus, getSpend } from "@asr/core";
import { BudgetBanner, MonthPicker, previousMonth, recentMonths, SpendDashboard } from "@/components/ai-spend";
import { PageHeader } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";

export const metadata = { title: "AI spend" };
export const dynamic = "force-dynamic";

/** This client account's AI spend against its monthly cap. */
export default async function StudioSpendPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ month?: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireModule(subAccountId, "project_studio");
  const months = recentMonths();
  const wanted = (await searchParams).month;
  const month = wanted && months.includes(wanted) ? wanted : months[0]!;
  const scope = { agencyId: ctx.agency.id, subAccountId };
  const { spend, previous, budget } = await asUser(async (tx) => ({ spend: await getSpend(tx, scope, month), previous: await getSpend(tx, scope, previousMonth(month)), budget: await budgetStatus(tx, subAccountId) }));
  return (
    <>
      <PageHeader title="AI spend" description={`What the generators have cost in ${ctx.subAccount.name}, against the monthly budget the agency set.`} />
      {month === months[0] && budget.cap !== null && budget.warn ? <BudgetBanner items={[{ name: ctx.subAccount.name, spend: budget.spend, cap: budget.cap }]} /> : null}
      <div className="mb-4">
        <MonthPicker months={months} month={month} href={(m) => `/s/${subAccountId}/project-studio/spend?month=${m}`} />
      </div>
      <SpendDashboard
        spend={spend}
        month={month}
        previousTotal={previous.total}
        cap={month === months[0] ? budget.cap : undefined}
        csvHref={`/api/ai/spend/csv?agency=${ctx.agency.id}&sub=${subAccountId}&month=${month}`}
        jobHref={(sub, job) => `/s/${sub}/project-studio/jobs/${job}`}
        showAccounts={false}
      />
    </>
  );
}
