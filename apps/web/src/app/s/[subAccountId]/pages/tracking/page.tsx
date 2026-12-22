import { canEditCustomCode, canManage, getGaLink, getSiteGa4MeasurementId, getSiteTracking, listDomains, listMetaDatasets, listMetaEventLog, metaTrackingHealth, primarySiteDomain } from "@asr/core";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { ArrowLeft } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { MetaEventLogList } from "@/components/tracking/meta-event-log";
import { MetaDatasetsCard, TrackingAlerts, TrackingCodeForm, TrackingDomainNote, TrackingHealthCard } from "@/components/tracking/tracking-forms";
import { Card, CardBody, CardHeader, Field, PageHeader } from "@/components/ui";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { saveGa4MeasurementIdAction, saveSiteTrackingAction } from "./actions";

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
      ga4Id: await getSiteGa4MeasurementId(tx, subAccountId),
      // The linked GA4 property (needs Reporting to read; none without it).
      gaLink: await getGaLink(tx, subAccountId).catch(() => null),
    })),
  );
  const ctx = await requireModule(subAccountId, "funnels");
  if (!canManage(ctx.level)) notFound();
  const { datasets, site, canCode, domains, events, health, ga4Id, gaLink } = await load();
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
        <TrackingDomainNote subAccountId={subAccountId} hasDomain={!!primarySiteDomain(domains)} />
        {datasets.length ? (
          <Card>
            <CardHeader title="Recent events" description="Conversions API events (automatic, from automations and from page events): sent, skipped or failed, and why. Kept for 90 days." />
            <CardBody>
              <MetaEventLogList entries={events} datasets={Object.fromEntries(datasets.map((d) => [d.id, d.name]))} subAccountId={subAccountId} timeZone={ctx.subAccount.timezone} />
            </CardBody>
          </Card>
        ) : null}
        <Card data-ga4-tracking="">
          <CardHeader
            title="Google Analytics (GA4)"
            description="Google's gtag.js tag loads on every published page of your own domain (not on preview links). Leave blank to use the Measurement ID of the GA4 property linked under Reporting → Google Analytics."
          />
          <CardBody>
            <ActionForm action={saveGa4MeasurementIdAction.bind(null, subAccountId)} className="flex flex-col gap-3 sm:flex-row sm:items-end">
              <Field
                label="GA4 Measurement ID"
                name="ga4MeasurementId"
                defaultValue={ga4Id ?? ""}
                placeholder={gaLink?.measurementId ?? "G-XXXXXXXXXX"}
                pattern="[Gg]-[A-Za-z0-9]{4,20}"
                autoComplete="off"
                spellCheck={false}
                className="flex-1"
                hint={ga4Id ? "Overrides the linked property" : gaLink?.measurementId ? `In use: ${gaLink.measurementId} (linked property)` : gaLink?.propertyId ? "The linked property has no web stream" : "No GA4 property linked"}
              />
              <SubmitButton>Save</SubmitButton>
            </ActionForm>
            <p className="mt-2 text-xs text-muted">
              <Link href={`/s/${subAccountId}/reporting/google-analytics`} className="font-medium text-brand hover:underline">Reporting → Google Analytics</Link> shows the numbers.
            </p>
          </CardBody>
        </Card>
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
