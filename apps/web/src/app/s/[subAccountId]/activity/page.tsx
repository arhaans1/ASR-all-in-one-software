import { canManage, listAuditLog } from "@asr/core";
import { notFound } from "next/navigation";
import { ActivityFeed, parseBefore } from "@/components/activity-feed";
import { Card, CardBody, PageHeader } from "@/components/ui";
import { asUser, requireSubAccount } from "@/lib/session";

export const metadata = { title: "Activity" };
const PAGE = 50;

export default async function SubAccountActivityPage({
  params,
  searchParams,
}: {
  params: Promise<{ subAccountId: string }>;
  searchParams: Promise<{ before?: string }>;
}) {
  const { subAccountId } = await params;
  const ctx = await requireSubAccount(subAccountId);
  if (!canManage(ctx.level)) notFound();
  const before = parseBefore((await searchParams).before);
  // One more than a page: "Older activity" shows only when there is an older entry (a full last page has none).
  const rows = await asUser((tx) => listAuditLog(tx, { agencyId: ctx.agency.id, subAccountId }, { limit: PAGE + 1, before }));
  const entries = rows.slice(0, PAGE);
  const last = entries.at(-1);
  return (
    <>
      <PageHeader title="Activity" description="Who changed what in this client account." />
      <Card>
        <CardBody>
          <ActivityFeed
            entries={entries}
            timeZone={ctx.subAccount.timezone}
            olderHref={rows.length > PAGE && last ? `/s/${subAccountId}/activity?before=${last.id}` : null}
          />
        </CardBody>
      </Card>
    </>
  );
}
