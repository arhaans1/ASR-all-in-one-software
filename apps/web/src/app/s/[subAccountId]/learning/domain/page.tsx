import { dnsRecordsFor, domainDnsReady, listDomains, portalSlug, portalUrl, registrableDomain, suggestPortalSlug, vercelDomainsConfigured, type DnsRecord } from "@asr/core";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { CopyLink } from "@/components/copy-link";
import { CopyText } from "@/components/copy-text";
import { DomainCheckButton, DomainMoveTip, DomainStatusNote } from "@/components/domain-progress";
import { Badge, Card, CardBody, CardHeader, Field, formatDate, table } from "@/components/ui";
import { WwwNote } from "@/components/www-note";
import { domainStatus } from "@/lib/domain-status";
import { requestOrigin } from "@/lib/actions";
import { asUser } from "@/lib/session";
import { requireLearning } from "../access";
import { addPortalDomainAction, checkPortalDomainAction, removePortalDomainAction, setPortalSlugAction } from "./actions";

export const metadata = { title: "Domain · Courses & Community" };

/** What trips people up when connecting a domain (shown before and while it connects). */
function Tips() {
  return (
    <ul className="list-disc space-y-1 pl-5 text-sm text-muted">
      <li>Use a subdomain, like learn.yourbusiness.com, so your website stays where it is.</li>
      <li>On Cloudflare, set the record&apos;s proxy status to <span className="font-medium text-ink">DNS only</span> (the grey cloud), or the portal won&apos;t load.</li>
      <li>If your domain has CAA records, add one that allows letsencrypt.org, or the secure (HTTPS) certificate can&apos;t be issued.</li>
      <li>DNS changes usually show up in a few minutes, but can take up to 24 hours.</li>
    </ul>
  );
}

/**
 * The Domain tab (docs/COURSES.md "Portal domain"): the member portal on the account's own domain, like
 * learn.yourbusiness.com, with the DNS records to add and a check. Account admins.
 */
export default async function LearningDomainPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireLearning(subAccountId);
  if (!ctx.manager) notFound();
  const origin = await requestOrigin();
  // The community being worked on (docs/MULTI-PORTAL.md "In the CRM"): its link, address name and domain.
  const portalId = ctx.portal.id;
  const [domains, link, slug] = await asUser(async (tx) => [await listDomains(tx, subAccountId), await portalUrl(tx, portalId, origin), await portalSlug(tx, portalId)] as const);
  const d = domains.find((x) => x.purpose === "portal" && x.portalId === portalId) ?? null;
  const status = d ? domainStatus(d.status) : null;
  const records = d && !domainDnsReady(d.status, d.sslLastError) ? dnsRecordsFor(d.hostname, (d.verification as DnsRecord[] | null) ?? []) : [];

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader title="Your portal's link" description="Share this with members. It opens the sign-in page, then their courses and community." />
        <CardBody>
          <CopyLink url={link} label="Member portal link" qrName="member-portal" />
        </CardBody>
      </Card>

      <Card>
        <CardHeader
          title="Portal address"
          description="Without your own domain, your portal's link ends with this name instead of a long code. Links you already shared keep working."
        />
        <CardBody>
          <ActionForm action={setPortalSlugAction.bind(null, subAccountId)} className="flex max-w-xl flex-wrap items-end gap-2">
            <div className="min-w-0 flex-1">
              <Field
                label="Address name"
                name="slug"
                defaultValue={slug ?? suggestPortalSlug(ctx.portal.first ? ctx.subAccount.name : `${ctx.subAccount.name} ${ctx.portal.name}`)}
                pattern="[a-z0-9][a-z0-9\-]{1,30}[a-z0-9]|"
                maxLength={32}
                autoComplete="off"
                spellCheck={false}
                hint={`${origin.replace(/^https?:\/\//, "")}/learn/…`}
              />
              <p className="mt-1 text-xs text-subtle">3–32 lowercase letters, numbers and hyphens. Leave it empty to use the code.</p>
            </div>
            <SubmitButton>{slug ? "Save" : "Use this address"}</SubmitButton>
          </ActionForm>
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Portal domain" description="Open your member portal at your own address, like learn.yourbusiness.com, instead of the app's link. Both keep working." />
        <CardBody className="space-y-4">
          {!vercelDomainsConfigured() ? (
            <div className="rounded-xl border border-warning/30 bg-warning/10 px-4 py-3 text-sm text-ink">
              Automatic HTTPS setup isn&apos;t switched on yet. After adding the DNS record, ask your platform admin to add the domain on the hosting project.
            </div>
          ) : null}
          {d && status ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <a href={`https://${d.hostname}`} target="_blank" rel="noreferrer" className="text-base font-semibold text-ink hover:underline">
                    {d.hostname}
                  </a>
                  <Badge tone={status.tone}>{status.label}</Badge>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <DomainCheckButton domain={d} check={checkPortalDomainAction.bind(null, subAccountId, d.id)} />
                  <ActionForm action={removePortalDomainAction.bind(null, subAccountId, d.id)} successMessage="Domain removed.">
                    <SubmitButton size="sm" variant="ghost" className="text-danger" aria-label={`Remove ${d.hostname}`} confirm={`Remove ${d.hostname}? The portal stops opening there; its usual link keeps working.`}>
                      Remove
                    </SubmitButton>
                  </ActionForm>
                </div>
              </div>
              <DomainStatusNote domain={d} />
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
                  {vercelDomainsConfigured() ? <WwwNote hostname={d.hostname} /> : null}
                  {vercelDomainsConfigured() ? <DomainMoveTip /> : null}
                </div>
              ) : null}
              {!domainDnsReady(d.status, d.sslLastError) ? <Tips /> : null}
              {d.checkedAt ? <p className="text-xs text-subtle">Last checked {formatDate(d.checkedAt)}</p> : null}
            </>
          ) : (
            <>
              <ActionForm action={addPortalDomainAction.bind(null, subAccountId)} className="flex max-w-lg flex-wrap items-end gap-2">
                <div className="min-w-0 flex-1">
                  <Field label="Domain" name="hostname" required placeholder="learn.yourbusiness.com" />
                </div>
                <SubmitButton>Connect domain</SubmitButton>
              </ActionForm>
              <Tips />
            </>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
