import { canManage, dnsRecordsFor, domainDnsReady, listDomainPageChoices, listDomains, registrableDomain, vercelDomainsConfigured, type DnsRecord } from "@asr/core";
import { ArrowLeft, Globe } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { ActionForm, AutoSubmitSelect, SubmitButton } from "@/components/action-form";
import { CopyText } from "@/components/copy-text";
import { FormDialog } from "@/components/form-dialog";
import { Badge, buttonClass, Card, CardBody, EmptyState, Field, formatDate, inputClass, PageHeader, SelectField, table } from "@/components/ui";
import { WwwNote } from "@/components/www-note";
import { domainStatus } from "@/lib/domain-status";
import { asUser, requireModule } from "@/lib/session";
import { addDomainAction, checkDomainAction, removeDomainAction, setHomePageAction } from "./actions";

export const metadata = { title: "Domains" };

export default async function DomainsPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireModule(subAccountId, "funnels");
  if (!canManage(ctx.level)) notFound();
  const { list, pagesList } = await asUser(async (tx) => ({ list: await listDomains(tx, subAccountId), pagesList: await listDomainPageChoices(tx, subAccountId) }));
  const automatic = vercelDomainsConfigured();

  const pageOptions = (
    <>
      <option value="">No home page (only /page-address links work)</option>
      {pagesList.map((p) => (
        <option key={p.id} value={p.id}>
          {p.label}
        </option>
      ))}
    </>
  );

  const add = (
    <FormDialog trigger="Add domain" title="Connect a domain" description="Use a domain or subdomain you own, e.g. offers.yourclinic.com." action={addDomainAction.bind(null, subAccountId)} submitLabel="Add domain">
      <Field label="Domain" name="hostname" required autoFocus placeholder="offers.yourclinic.com" />
      <SelectField label="Home page" name="homePageId" defaultValue="">
        {pageOptions}
      </SelectField>
    </FormDialog>
  );

  return (
    <>
      <Link href={`/s/${subAccountId}/pages`} className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> Pages
      </Link>
      <PageHeader title="Domains" description="Show your published pages on your own domain. The home page appears at the domain's root; other pages at /page-address." actions={add} />
      {!automatic ? (
        <div className="mb-6 rounded-xl border border-warning/30 bg-warning/10 px-4 py-3 text-sm text-ink">
          Automatic HTTPS setup isn't switched on yet. After adding the DNS record, ask your platform admin to add the domain on the hosting
          project (or to connect the hosting API so this happens automatically).
        </div>
      ) : null}
      {list.length === 0 ? (
        <EmptyState icon={Globe} title="No domains yet" action={add}>
          Connect a domain like offers.yourclinic.com. You'll add one DNS record where you bought the domain.
        </EmptyState>
      ) : (
        <div className="space-y-4">
          {list.map((d) => {
            const status = domainStatus(d.status);
            const records = domainDnsReady(d.status) ? [] : dnsRecordsFor(d.hostname, d.verification as DnsRecord[]);
            return (
              <Card key={d.id}>
                <CardBody className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <a href={`https://${d.hostname}`} target="_blank" rel="noreferrer" className="text-base font-semibold text-ink hover:underline">
                        {d.hostname}
                      </a>
                      <Badge tone={status.tone}>{status.label}</Badge>
                      {d.purpose === "portal" ? <Badge tone="neutral">Member portal</Badge> : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {d.purpose === "portal" ? (
                        <Link href={`/s/${subAccountId}/learning/domain`} className={buttonClass("secondary", "sm")}>
                          Portal domain settings
                        </Link>
                      ) : null}
                      <Link href={`/s/${subAccountId}/pages/domains/${d.id}`} className={buttonClass("secondary", "sm")} aria-label={d.purpose === "portal" ? `Redirects for ${d.hostname}` : `Redirects and SEO for ${d.hostname}`}>
                        {d.purpose === "portal" ? "Redirects" : <>Redirects &amp; SEO</>}
                      </Link>
                      <ActionForm action={checkDomainAction.bind(null, subAccountId, d.id)}>
                        <SubmitButton size="sm" variant="secondary" aria-label={`Check ${d.hostname} now`}>Check now</SubmitButton>
                      </ActionForm>
                      <ActionForm action={removeDomainAction.bind(null, subAccountId, d.id)} successMessage="Domain removed.">
                        <SubmitButton size="sm" variant="ghost" className="text-danger" aria-label={`Remove ${d.hostname}`} confirm={`Remove ${d.hostname}? Pages on it stop opening at this address.`}>
                          Remove
                        </SubmitButton>
                      </ActionForm>
                    </div>
                  </div>
                  {d.statusDetail ? <p className="text-sm text-muted">{d.statusDetail}</p> : null}
                  {d.purpose === "portal" ? <p className="text-sm text-muted">Opens your member portal (Courses &amp; Community → Domain), not pages.</p> : null}
                  {d.purpose === "portal" ? null : <ActionForm action={setHomePageAction.bind(null, subAccountId, d.id)} successMessage="Home page updated." className="flex max-w-md items-center gap-2 text-sm">
                    <label htmlFor={`home-${d.id}`} className="shrink-0 text-muted">Home page</label>
                    <AutoSubmitSelect id={`home-${d.id}`} name="homePageId" defaultValue={d.homePageId ?? ""} className={inputClass}>
                      {pageOptions}
                    </AutoSubmitSelect>
                  </ActionForm>}
                  {d.purpose !== "portal" && pagesList.some((p) => p.id === d.homePageId && !p.published) ? (
                    <p role="status" data-home-page-unpublished className="max-w-2xl rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-sm text-ink">
                      This page isn&apos;t published, so <span className="font-mono">{d.hostname}/</span> shows &ldquo;Not Found&rdquo; until you pick a published page or{" "}
                      <Link href={`/s/${subAccountId}/pages/${d.homePageId}`} className="font-medium underline underline-offset-2">
                        publish this one
                      </Link>
                      .
                    </p>
                  ) : null}
                  {records.length ? (
                    <div>
                      <p className="mb-2 text-sm font-medium text-ink">Add {records.length === 1 ? "this record" : "these records"} where you manage DNS for {registrableDomain(d.hostname)}:</p>
                      <div className={table.wrap}>
                        <table className={table.table}>
                          <thead className={table.head}>
                            <tr>
                              <th className={table.th}>Type</th>
                              <th className={table.th}>Name / Host</th>
                              <th className={table.th}>Value / Points to</th>
                            </tr>
                          </thead>
                          <tbody>
                            {records.map((r, i) => (
                              <tr key={i} className={table.row}>
                                <td className={`${table.td} font-mono`}>{r.type}</td>
                                <td className={table.td}><CopyText text={r.name} /></td>
                                <td className={table.td}><CopyText text={r.value} /></td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      <p className="mt-2 text-xs text-muted">DNS changes usually take a few minutes, sometimes up to an hour. HTTPS is set up automatically once it's connected.</p>
                      {automatic ? <WwwNote hostname={d.hostname} /> : null}
                    </div>
                  ) : null}
                  {d.checkedAt ? <p className="text-xs text-subtle">Last checked {formatDate(d.checkedAt)}</p> : null}
                </CardBody>
              </Card>
            );
          })}
        </div>
      )}
    </>
  );
}
