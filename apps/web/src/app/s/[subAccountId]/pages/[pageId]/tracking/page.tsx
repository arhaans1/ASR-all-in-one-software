import { canEditCustomCode, getPage, listDomains, primarySiteDomain } from "@asr/core";
import { ArrowLeft } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { TrackingCodeForm, TrackingDomainNote } from "@/components/tracking/tracking-forms";
import { Card, CardBody, CardHeader, PageHeader } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { savePageCodeAction } from "../../tracking/actions";

export const metadata = { title: "Tracking code" };

/** Head / body code for one page (after the site's and its funnel's). Goes live when the page is published. */
export default async function PageTrackingCode({ params }: { params: Promise<{ subAccountId: string; pageId: string }> }) {
  const { subAccountId, pageId } = await params;
  await requireModule(subAccountId, "funnels");
  if (!/^[0-9a-f-]{36}$/i.test(pageId)) notFound();
  const { page, canCode, domains } = await asUser(async (tx) => ({
    page: await getPage(tx, subAccountId, pageId),
    canCode: await canEditCustomCode(tx, subAccountId),
    domains: await listDomains(tx, subAccountId).catch(() => []),
  }));
  if (!page) notFound();
  return (
    <>
      <Link href={`/s/${subAccountId}/pages/${pageId}`} className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> {page.title}
      </Link>
      <PageHeader title="Tracking code" description="Code for this page only, added after the site-wide and funnel code. Publish the page to put changes live." />
      <div className="max-w-3xl space-y-6">
        <TrackingDomainNote subAccountId={subAccountId} hasDomain={!!primarySiteDomain(domains)} />
        <Card>
          <CardHeader
            title="This page"
            description={
              <>
                The Meta dataset is chosen for the whole site under{" "}
                <Link href={`/s/${subAccountId}/pages/tracking`} className="text-brand hover:underline">
                  Pages → Tracking
                </Link>{" "}
                or for a funnel on its Tracking tab.
              </>
            }
          />
          <CardBody>
            <TrackingCodeForm
              action={savePageCodeAction.bind(null, subAccountId, pageId)}
              datasets={null}
              initial={{ metaDatasetId: "", headCode: page.content.headCode ?? "", bodyCode: page.content.bodyCode ?? "" }}
              canCode={canCode}
              canSave
              submitLabel="Save code"
            />
          </CardBody>
        </Card>
      </div>
    </>
  );
}
