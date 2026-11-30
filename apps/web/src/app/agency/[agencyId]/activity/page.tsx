import { listAuditLog } from "@asr/core";
import { ActivityFeed, parseBefore } from "@/components/activity-feed";
import { Card, CardBody, PageHeader } from "@/components/ui";
import { asUser, requireAgency } from "@/lib/session";

export const metadata = { title: "Activity" };
const PAGE = 50;

export default async function AgencyActivityPage({
  params,
  searchParams,
}: {
  params: Promise<{ agencyId: string }>;
  searchParams: Promise<{ before?: string }>;
}) {
  const { agencyId } = await params;
  await requireAgency(agencyId);
  const before = parseBefore((await searchParams).before);
  const entries = await asUser((tx) => listAuditLog(tx, { agencyId }, { limit: PAGE, before }));
  const last = entries.at(-1);
  return (
    <>
      <PageHeader title="Activity" description="Who changed what across the agency and every client account." />
      <Card>
        <CardBody>
          <ActivityFeed
            entries={entries}
            showClient
            olderHref={entries.length === PAGE && last ? `/agency/${agencyId}/activity?before=${encodeURIComponent(last.at.toISOString())}` : null}
          />
        </CardBody>
      </Card>
    </>
  );
}
