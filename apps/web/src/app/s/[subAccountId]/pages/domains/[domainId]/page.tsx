import { canManage, getDomainSiteSettings, listDomainPageChoices, listDomains, listRedirects, robotsTxt } from "@asr/core";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, Card, CardBody, CardHeader, Checkbox, Field, Label, table, Textarea } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { removeRedirectAction, saveRedirectAction, saveRobotsAction, saveSiteSettingsAction } from "../actions";
import { SiteSettingsForm } from "./site-settings-form";

export const metadata = { title: "Domain: redirects and SEO" };

export default async function DomainSettingsPage({ params }: { params: Promise<{ subAccountId: string; domainId: string }> }) {
  const { subAccountId, domainId } = await params;
  const ctx = await requireModule(subAccountId, "funnels");
  if (!canManage(ctx.level) || !/^[0-9a-f-]{36}$/i.test(domainId)) notFound();
  const data = await asUser(async (tx) => {
    const domain = (await listDomains(tx, subAccountId)).find((d) => d.id === domainId);
    if (!domain) return null;
    return { domain, settings: await getDomainSiteSettings(tx, subAccountId, domainId), redirects: await listRedirects(tx, subAccountId, domainId), pagesList: await listDomainPageChoices(tx, subAccountId) };
  });
  if (!data) notFound();
  const { domain, settings, redirects, pagesList } = data;
  const robots = settings?.robotsTxt ?? null;
  const host = domain.hostname;
  // A community's domain opens the member portal: redirects apply, the sitemap, robots.txt and 404 page are for pages.
  const portal = domain.purpose === "portal";

  return (
    <>
      <Link href={`/s/${subAccountId}/pages/domains`} className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> Domains
      </Link>
      <h1 className="mb-1 text-2xl font-semibold text-ink">{host}</h1>
      <p className="mb-6 text-sm text-muted">{portal ? "Redirects for this community's domain, for example from the links in older emails." : "Redirects, search engines, the 404 page and the favicon for this domain."}</p>

      <div className="space-y-6">
        <Card>
          <CardHeader
            title="Redirects"
            description={portal ? "Send visitors from an old address on this domain to a page of your community (/ is its home) or another website. The community's own pages always show instead." : "Send visitors from an old address on this domain to a new page or another website. A published page at the same address always shows instead."}
          />
          <CardBody className="space-y-4">
            <ActionForm action={saveRedirectAction.bind(null, subAccountId, domainId)} successMessage="Redirect saved." resetOnSuccess className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
              <Field label="From address" name="path" required placeholder={portal ? "/communities/groups/old-group/home" : "/old-page"} maxLength={600} />
              <Field label="Send visitors to" name="target" required placeholder={portal ? "/ or https://…" : "/new-page or https://…"} maxLength={2000} />
              <SubmitButton>Add redirect</SubmitButton>
              <Checkbox name="temporary" value="1" label="Temporary (302): search engines keep the old address" className="sm:col-span-3" />
            </ActionForm>
            {redirects.length ? (
              <div className={table.wrap}>
                <table className={table.table}>
                  <caption className="sr-only">Redirects on {host}</caption>
                  <thead className={table.head}>
                    <tr>
                      <th className={table.th}>From</th>
                      <th className={table.th}><span className="sr-only">to</span></th>
                      <th className={table.th}>To</th>
                      <th className={table.th}>Type</th>
                      <th className={table.th}><span className="sr-only">Actions</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {redirects.map((r) => (
                      <tr key={r.id} className={table.row}>
                        <td className={`${table.td} font-mono text-xs`}>
                          {r.path}
                          {r.hiddenByPage ? <Badge tone="warning" className="ml-2">A page is live here</Badge> : null}
                        </td>
                        <td className={table.td}><ArrowRight className="size-4 text-subtle" aria-hidden /></td>
                        <td className={`${table.td} max-w-xs break-all font-mono text-xs`}>{r.target}</td>
                        <td className={table.td}>{r.permanent ? "Permanent (301)" : "Temporary (302)"}</td>
                        <td className={`${table.td} text-right`}>
                          <ActionForm action={removeRedirectAction.bind(null, subAccountId, domainId, r.id)} successMessage="Redirect removed.">
                            <SubmitButton size="sm" variant="ghost" className="text-danger" aria-label={`Remove the redirect from ${r.path}`}>Remove</SubmitButton>
                          </ActionForm>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-sm text-muted">No redirects yet.</p>
            )}
          </CardBody>
        </Card>

        {portal ? null : (<>
        <Card>
          <CardHeader title="Site settings" description="What visitors see at a missing address, and the icon in their browser tab." />
          <CardBody>
            <SiteSettingsForm
              action={saveSiteSettingsAction.bind(null, subAccountId, domainId)}
              pages={pagesList.map((p) => ({ id: p.id, label: p.label }))}
              notFoundPageId={settings?.notFoundPageId ?? null}
              faviconUrl={settings?.faviconUrl ?? null}
            />
          </CardBody>
        </Card>

        <Card>
          <CardHeader
            title="Sitemap"
            description="Search engines find every published page in the sitemap, except pages hidden from search engines. It updates by itself when you publish or unpublish a page."
          />
          <CardBody>
            <a href={`https://${host}/sitemap.xml`} target="_blank" rel="noreferrer" className="font-mono text-sm text-brand hover:underline">
              https://{host}/sitemap.xml
            </a>
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="robots.txt" description="Tells search engines what they may crawl. Leave it empty to allow everything." />
          <CardBody>
            <ActionForm action={saveRobotsAction.bind(null, subAccountId, domainId)} successMessage="robots.txt saved." className="space-y-3">
              <div>
                <Label htmlFor="robots" hint="The sitemap line is added if you leave it out.">Your robots.txt</Label>
                <Textarea id="robots" name="robots" rows={8} maxLength={10000} defaultValue={robots ?? ""} placeholder={robotsTxt(null, host)} className="font-mono text-xs" />
              </div>
              <SubmitButton>Save robots.txt</SubmitButton>
            </ActionForm>
          </CardBody>
        </Card>
        </>)}
      </div>
    </>
  );
}
