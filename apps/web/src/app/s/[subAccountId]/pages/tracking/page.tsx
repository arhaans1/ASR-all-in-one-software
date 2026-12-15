import { canEditCustomCode, canManage, getSiteTracking, listDomains, listMetaDatasets, listMetaEventLog, metaTrackingHealth } from "@asr/core";
import { ArrowLeft } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { MetaEventLogList } from "@/components/tracking/meta-event-log";
import { MetaDatasetsCard, TrackingAlerts, TrackingCodeForm, TrackingDomainNote, TrackingHealthCard } from "@/components/tracking/tracking-forms";
import { Card, CardBody, CardHeader, PageHeader } from "@/components/ui";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { saveSiteTrackingAction } from "./actions";

export const metadata = { title: "Tracking" };

/** Integrations for published pages: Meta datasets and site-wide head / body code. */
export default async function TrackingPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  // Started while the access check runs (RLS applies).
  const load = startLoading(
    asUser(async (tx) => ({
      datasets: await listMetaDatasets(tx, subAccountId),
      site: await getSiteTracking(tx, subAccountId),
      canCode: await canEditCustomCode(tx, subAccountId),
      domains: await listDomains(tx, subAccountId),
      events: await listMetaEventLog(tx, subAccountId, { limit: 30 }),
      health: await metaTrackingHealth(tx, subAccountId),
    })),
  );
  const ctx = await requireModule(subAccountId, "funnels");
  if (!canManage(ctx.level)) notFound();
  const { datasets, site, canCode, domains, events, health } = await load();
  return (
    <>
      <Link href={`/s/${subAccountId}/pages`} className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> Pages
      </Link>
      <PageHeader title="Tracking" description="Meta datasets (Pixel and Conversions API) and code for every published page, like Microsoft Clarity or a Google tag." />
      <div className="max-w-3xl space-y-6">
        <TrackingAlerts alerts={health.alerts} />
        <TrackingHealthCard health={health} />
        <MetaDatasetsCard subAccountId={subAccountId} datasets={datasets} health={health} />
        <TrackingDomainNote subAccountId={subAccountId} hasDomain={domains.some((d) => d.status === "active")} />
        {datasets.length ? (
          <Card>
            <CardHeader title="Recent events" description="Conversions API events (automatic, from automations and from page events): sent, skipped or failed, and why. Kept for 90 days." />
            <CardBody>
              <MetaEventLogList entries={events} datasets={Object.fromEntries(datasets.map((d) => [d.id, d.name]))} subAccountId={subAccountId} timeZone={ctx.subAccount.timezone} />
            </CardBody>
          </Card>
        ) : null}
        <Card>
          <CardHeader title="Every page" description="The default dataset and code for all published pages. A funnel can pick its own dataset and add code on its Tracking tab; a page can add its own in its settings." />
          <CardBody>
            <TrackingCodeForm action={saveSiteTrackingAction.bind(null, subAccountId)} datasets={datasets} initial={site} canCode={canCode} canSave />
          </CardBody>
        </Card>
      </div>
    </>
  );
}
