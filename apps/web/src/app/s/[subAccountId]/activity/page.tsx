import { canManage, dateRangeValue, dayBounds, FILTER_DATE_OPTIONS, listAuditLog, pickedDates, resolveDateFilter, type DateRangeQuery } from "@asr/core";
import { notFound } from "next/navigation";
import { ActivityFeed, parseBefore } from "@/components/activity-feed";
import { DateRangePicker } from "@/components/date-range-picker";
import { Card, CardBody, PageHeader } from "@/components/ui";
import { asUser, requireSubAccount } from "@/lib/session";

export const metadata = { title: "Activity" };
const PAGE = 50;

export default async function SubAccountActivityPage({
  params,
  searchParams,
}: {
  params: Promise<{ subAccountId: string }>;
  searchParams: Promise<DateRangeQuery & { before?: string }>;
}) {
  const { subAccountId } = await params;
  const ctx = await requireSubAccount(subAccountId);
  if (!canManage(ctx.level)) notFound();
  const sp = await searchParams;
  const before = parseBefore(sp.before);
  const tz = ctx.subAccount.timezone || "Asia/Kolkata";
  const dates = resolveDateFilter(sp, { tz });
  // One more than a page: "Older activity" shows only when there is an older entry (a full last page has none).
  const rows = await asUser((tx) => listAuditLog(tx, { agencyId: ctx.agency.id, subAccountId }, { limit: PAGE + 1, before, ...dayBounds(dates, tz) }));
  const entries = rows.slice(0, PAGE);
  const last = entries.at(-1);
  return (
    <>
      <PageHeader title="Activity" description="Who changed what in this client account." actions={<DateRangePicker options={FILTER_DATE_OPTIONS} value={pickedDates(dates)} drop={["before"]} />} />
      <Card>
        <CardBody>
          <ActivityFeed
            entries={entries}
            timeZone={ctx.subAccount.timezone}
            olderHref={rows.length > PAGE && last ? `/s/${subAccountId}/activity?${new URLSearchParams({ ...dateRangeValue(dates), before: last.id })}` : null}
          />
        </CardBody>
      </Card>
    </>
  );
}
