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
  const entries = await asUser((tx) => listAuditLog(tx, { agencyId: ctx.agency.id, subAccountId }, { limit: PAGE, before }));
  const last = entries.at(-1);
  return (
    <>
      <PageHeader title="Activity" description="Who changed what in this client account." />
      <Card>
        <CardBody>
          <ActivityFeed
            entries={entries}
            timeZone={ctx.subAccount.timezone}
            olderHref={entries.length === PAGE && last ? `/s/${subAccountId}/activity?before=${encodeURIComponent(last.at.toISOString())}` : null}
          />
        </CardBody>
      </Card>
    </>
  );
}
