import { canManage, listDomains, listFolders, listFunnelCopyTargets, listWebsites, pickedDates, siteDomains } from "@asr/core";
import { PageHeader } from "@/components/ui";
import { startReport, type DateSearch } from "@/lib/report-dates";
import { asUser, requireModule } from "@/lib/session";
import { WebsitesBrowser } from "./websites-browser";

export const metadata = { title: "Websites" };

/**
 * The Websites list (docs/FUNNELS.md "Websites"; mockup 04): folders, search, each site's domain, pages and views over
 * the dates picked. Everything loads once; switching folders and searching happen in the browser.
 */
export default async function WebsitesPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<DateSearch> }) {
  const { subAccountId } = await params;
  const data = startReport(subAccountId, await searchParams, (range) =>
    asUser(async (tx) => {
      const [sites, folders, domains] = await Promise.all([listWebsites(tx, subAccountId, { range }), listFolders(tx, subAccountId, "website").catch(() => []), listDomains(tx, subAccountId).catch(() => [])]);
      return { sites, folders, domains };
    }),
  );
  const ctx = await requireModule(subAccountId, "funnels");
  const { data: { sites, folders, domains }, dates } = await data();
  // Client accounts of the agency this person manages with Pages & websites on: where "Copy to another client account" can go.
  const copyTargets = canManage(ctx.level) ? await asUser((tx) => listFunnelCopyTargets(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId })).catch(() => []) : [];
  const used = new Set(sites.map((s) => s.domain).filter(Boolean));
  return (
    <>
      <PageHeader title="Websites" description="Multi-page sites with a shared menu and footer, on your own domain." />
      <WebsitesBrowser
        subAccountId={subAccountId}
        edit={canManage(ctx.level)}
        websites={sites.map((s) => ({ ...s, updatedAt: s.updatedAt.toISOString() }))}
        folders={folders.map((f) => ({ id: f.id, name: f.name, count: f.count }))}
        domains={siteDomains(domains).filter((d) => !used.has(d.hostname)).map((d) => ({ id: d.id, hostname: d.hostname }))}
        copyTargets={copyTargets}
        dates={pickedDates(dates)}
      />
    </>
  );
}
