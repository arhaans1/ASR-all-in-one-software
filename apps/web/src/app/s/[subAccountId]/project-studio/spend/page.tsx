import { budgetStatus, getSpend, getSpendTotal } from "@asr/core";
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
  // The month's breakdown, and beside it (its own transaction, so side by side) last month's total and the budget.
  const [spend, { previousTotal, budget }] = await Promise.all([
    asUser((tx) => getSpend(tx, scope, month)),
    asUser(async (tx) => ({ previousTotal: await getSpendTotal(tx, scope, previousMonth(month)), budget: await budgetStatus(tx, subAccountId) })),
  ]);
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
        previousTotal={previousTotal}
        cap={month === months[0] ? budget.cap : undefined}
        csvHref={`/api/ai/spend/csv?agency=${ctx.agency.id}&sub=${subAccountId}&month=${month}`}
        jobHref={(sub, job) => `/s/${sub}/project-studio/jobs/${job}`}
        showAccounts={false}
      />
    </>
  );
}
