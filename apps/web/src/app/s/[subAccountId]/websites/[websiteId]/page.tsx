import { clientPageUrl, canEditCustomCode, canManage, getDomainSiteSettings, getSiteTracking, getWebsite, listDomains, listMetaDatasets, listWebsites, oneByOne, pickedDates, siteDomains, unassignedPages, websiteStats, type DateRange, listDomainPageChoices } from "@asr/core";
import { ArrowLeft, ExternalLink, Eye } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { DateRangePicker } from "@/components/date-range-picker";
import { AiButton } from "@/components/ai-button";
import { Badge, buttonClass, Card, CardBody, CardHeader, PageHeader, table } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { audienceOrigins } from "@/lib/audience-origin";
import { aiEditHref } from "@/lib/ai-builder-links";
import { reportDates, type DateSearch } from "@/lib/report-dates";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { saveSiteSettingsAction } from "../../pages/domains/actions";
import { SiteSettingsForm as DomainSiteSettingsForm } from "../../pages/domains/[domainId]/site-settings-form";
import { MenuEditor } from "./menu-editor";
import { DomainForm, PublishSiteButton, SiteSettingsForm } from "./website-forms";
import { WebsitePages, type SitePage } from "./website-pages";

export const metadata = { title: "Website" };

const TABS = [
  ["pages", "Pages"],
  ["navigation", "Navigation"],
  ["stats", "Stats"],
  ["tracking", "Tracking"],
  ["settings", "Settings"],
  ["domain", "Domain"],
] as const;
type Tab = (typeof TABS)[number][0];

/**
 * One website (docs/FUNNELS.md "Websites"; mockup 04): its pages in folders with quick actions, the menu and footer
 * every page shows, stats, tracking, settings and the domain.
 */
export default async function WebsitePage({ params, searchParams }: { params: Promise<{ subAccountId: string; websiteId: string }>; searchParams: Promise<DateSearch & { tab?: string }> }) {
  const { subAccountId, websiteId } = await params;
  const q = await searchParams;
  const tab: Tab = (TABS.find(([k]) => k === q.tab)?.[0] ?? "pages") as Tab;
  const data = startLoading(
    asUser((tx) =>
      oneByOne(
        () => getWebsite(tx, subAccountId, websiteId),
        () => listDomains(tx, subAccountId).catch(() => []),
      ),
    ),
  );
  const ctx = await requireModule(subAccountId, "funnels");
  const [w, allDomains] = await data();
  const domains = siteDomains(allDomains);
  if (!w) notFound();
  const edit = canManage(ctx.level);
  const origins = await audienceOrigins(subAccountId);
  const base = `/s/${subAccountId}`;
  const siteDomain = w.domainId ? (domains.find((d) => d.id === w.domainId) ?? null) : null;
  const onDomain = siteDomain?.status === "active";
  const liveUrl = (p: { slug: string; isHome: boolean }) => (onDomain ? `https://${siteDomain!.hostname}/${p.isHome ? "" : p.slug}` : clientPageUrl(origins, subAccountId, p.slug));
  const home = w.pages.find((p) => p.isHome) ?? null;
  const pagesChanged = w.pages.filter((p) => p.status === "changed").length;
  // Say what's waiting: the menu and footer (published on the Navigation tab) or pages (each page's own Publish).
  const pending =
    w.chromeChanged && pagesChanged
      ? `Menu and ${pagesChanged} page${pagesChanged === 1 ? "" : "s"} not published`
      : w.chromeChanged
        ? "Menu changes not published"
        : pagesChanged
          ? `${pagesChanged} page${pagesChanged === 1 ? " has" : "s have"} unpublished changes`
          : null;
  const pages: SitePage[] = w.pages.map((p) => ({ ...p, updatedAt: p.updatedAt.toISOString(), liveUrl: liveUrl(p) }));

  return (
    <>
      <Link href={`${base}/websites`} className="mb-3 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> Websites
      </Link>
      <PageHeader
        title={w.name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            {w.status !== "published" ? <Badge>Draft: menu and footer not live</Badge> : <span data-site-pending>{pending ? <Badge tone="warning">{pending}</Badge> : <Badge tone="success">Live</Badge>}</span>}
            <span className="text-muted">{w.domain ? w.domain : "No domain yet"}</span>
            <span className="text-muted">
              · {w.pages.length} page{w.pages.length === 1 ? "" : "s"}
            </span>
          </span>
        }
        actions={
          <span className="flex flex-wrap items-center gap-2">
            {home ? (
              <a href={`/preview/${subAccountId}/${home.id}`} target="_blank" rel="noreferrer" className={buttonClass("secondary")}>
                <Eye /> Preview
              </a>
            ) : null}
            {home && home.status !== "draft" && w.status === "published" ? (
              <a href={liveUrl(home)} target="_blank" rel="noreferrer" className={buttonClass("secondary")}>
                <ExternalLink /> Open live site
              </a>
            ) : null}
            {edit ? <AiButton href={home ? aiEditHref(subAccountId, home.id) : null} label="Edit with AI" /> : null}
            {edit ? <PublishSiteButton subAccountId={subAccountId} websiteId={w.id} live={w.status === "published"} pending={pagesChanged + (w.chromeChanged ? 1 : 0)} /> : null}
          </span>
        }
      />
      <nav className="mb-6 flex gap-1 overflow-x-auto border-b border-line" aria-label="Website sections">
        {TABS.map(([key, label]) => (
          <Link
            key={key}
            href={key === "pages" ? `${base}/websites/${w.id}` : `${base}/websites/${w.id}?tab=${key}`}
            aria-current={tab === key ? "page" : undefined}
            className={cn("-mb-px border-b-2 px-3 py-2 text-sm whitespace-nowrap", tab === key ? "border-brand font-medium text-ink" : "border-transparent text-muted hover:text-ink")}
          >
            {label}
          </Link>
        ))}
      </nav>

      {tab === "pages" ? <PagesTab subAccountId={subAccountId} websiteId={w.id} pages={pages} folders={w.folders} nav={w.nav} edit={edit} /> : null}
      {tab === "navigation" ? (
        <MenuEditor
          subAccountId={subAccountId}
          websiteId={w.id}
          name={w.name}
          nav={w.nav}
          footer={w.footer}
          theme={w.theme}
          pages={w.pages.map((p) => ({ id: p.id, title: p.title, slug: p.slug, status: p.status, isHome: p.isHome }))}
          edit={edit}
          live={w.status === "published"}
          changed={w.chromeChanged}
        />
      ) : null}
      {tab === "stats" ? <StatsTab subAccountId={subAccountId} websiteId={w.id} dates={await reportDates(subAccountId, q)} /> : null}
      {tab === "tracking" ? <TrackingTab subAccountId={subAccountId} pages={pages} edit={edit} /> : null}
      {tab === "settings" ? (
        <SiteSettingsForm
          subAccountId={subAccountId}
          websiteId={w.id}
          name={w.name}
          homePageId={w.homePageId}
          theme={w.theme}
          pages={w.pages.map((p) => ({ id: p.id, title: p.title }))}
          edit={edit}
          live={w.status === "published"}
        />
      ) : null}
      {tab === "domain" ? (
        <DomainForm
          subAccountId={subAccountId}
          websiteId={w.id}
          domainId={w.domainId}
          home={home ? { title: home.title } : null}
          domains={domains.map((d) => ({ id: d.id, hostname: d.hostname, status: d.status, statusDetail: d.statusDetail, sslAttempts: d.sslAttempts, sslNextRetryAt: d.sslNextRetryAt }))}
          edit={edit}
        />
      ) : null}
      {tab === "domain" && siteDomain && edit ? <DomainSiteSettings subAccountId={subAccountId} domainId={siteDomain.id} hostname={siteDomain.hostname} /> : null}
    </>
  );
}

/** The connected domain's 404 page and favicon, here as well as on the domain's own page (docs/FUNNELS.md "Websites"). */
async function DomainSiteSettings({ subAccountId, domainId, hostname }: { subAccountId: string; domainId: string; hostname: string }) {
  const [settings, all] = await asUser((tx) =>
    oneByOne(
      () => getDomainSiteSettings(tx, subAccountId, domainId),
      () => listDomainPageChoices(tx, subAccountId),
    ),
  );
  return (
    <div className="mt-6 max-w-2xl">
      <Card>
        <CardHeader title={`404 page and favicon of ${hostname}`} description="What visitors see at a missing address on the domain, and the icon in their browser tab." />
        <CardBody className="space-y-3">
          <DomainSiteSettingsForm
            action={saveSiteSettingsAction.bind(null, subAccountId, domainId)}
            pages={all.map((p) => ({ id: p.id, label: p.label }))}
            notFoundPageId={settings?.notFoundPageId ?? null}
            faviconUrl={settings?.faviconUrl ?? null}
          />
          <p className="text-xs text-muted">
            Redirects and robots.txt are on{" "}
            <Link href={`/s/${subAccountId}/pages/domains/${domainId}`} className="text-brand hover:underline">
              the domain&apos;s page
            </Link>
            .
          </p>
        </CardBody>
      </Card>
    </div>
  );
}

async function PagesTab({ subAccountId, websiteId, pages, folders, nav, edit }: { subAccountId: string; websiteId: string; pages: SitePage[]; folders: { id: string; name: string; count: number }[]; nav: { items: { id: string; label: string; pageId?: string | null }[] }; edit: boolean }) {
  const [others, canCode, sites] = await asUser((tx) =>
    oneByOne(
      () => (edit ? unassignedPages(tx, subAccountId) : Promise.resolve([])),
      () => (edit ? canEditCustomCode(tx, subAccountId) : Promise.resolve(false)),
      () => (edit ? listWebsites(tx, subAccountId) : Promise.resolve([])),
    ),
  );
  return (
    <WebsitePages
      subAccountId={subAccountId}
      websiteId={websiteId}
      pages={pages}
      folders={folders}
      menuParents={nav.items.map((i) => ({ id: i.id, label: i.label }))}
      otherPages={others}
      otherSites={sites.filter((s) => s.id !== websiteId).map((s) => ({ id: s.id, name: s.name }))}
      edit={edit}
      canCode={canCode}
    />
  );
}

async function StatsTab({ subAccountId, websiteId, dates }: { subAccountId: string; websiteId: string; dates: DateRange }) {
  const s = await asUser((tx) => websiteStats(tx, subAccountId, websiteId, dates));
  const max = Math.max(1, ...s.byDay.map((d) => d.views));
  const num = (v: number) => v.toLocaleString("en-IN");
  return (
    <div className="max-w-4xl space-y-6">
      <DateRangePicker value={pickedDates(dates)} align="start" />
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {[
          ["Views", num(s.views)],
          ["Visitors", num(s.visitors)],
          ["Pages", num(s.byPage.length)],
        ].map(([k, v]) => (
          <div key={k} className="rounded-xl border border-line bg-surface px-4 py-3">
            <dt className="text-xs text-muted">{k}</dt>
            <dd className="mt-0.5 text-lg font-semibold text-ink tabular-nums">{v}</dd>
          </div>
        ))}
      </dl>
      <Card>
        <CardHeader title="Views per day" description="Every page of the site, in the account's time zone." />
        <CardBody>
          <div className="flex h-32 items-end gap-0.5" role="img" aria-label={`Views per day over ${s.days} days`}>
            {s.byDay.map((d) => (
              <div key={d.day} className="min-w-0 flex-1 rounded-t bg-brand/70" style={{ height: `${Math.max(2, (d.views / max) * 100)}%` }} title={`${d.day}: ${num(d.views)} views`} />
            ))}
          </div>
        </CardBody>
      </Card>
      <Card>
        <CardHeader title="Pages" description="Views and unique visitors per page in these dates." />
        <CardBody className="p-0">
          <table className={table.table} data-website-stats>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>Page</th>
                <th className={`${table.th} text-right`}>Views</th>
                <th className={`${table.th} text-right`}>Visitors</th>
              </tr>
            </thead>
            <tbody>
              {s.byPage.map((p) => (
                <tr key={p.pageId} className={table.row}>
                  <td className={table.td}>
                    <span className="font-medium text-ink">{p.title}</span> <span className="font-mono text-xs text-muted">/{p.slug}</span>
                  </td>
                  <td className={`${table.td} text-right tabular-nums`}>{num(p.views)}</td>
                  <td className={`${table.td} text-right tabular-nums`}>{num(p.visitors)}</td>
                </tr>
              ))}
              {s.byPage.length === 0 ? (
                <tr>
                  <td colSpan={3} className={`${table.td} text-center text-muted`}>
                    No pages yet.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </CardBody>
      </Card>
    </div>
  );
}

async function TrackingTab({ subAccountId, pages, edit }: { subAccountId: string; pages: SitePage[]; edit: boolean }) {
  const [site, datasets] = await asUser((tx) =>
    oneByOne(
      () => getSiteTracking(tx, subAccountId).catch(() => null),
      () => listMetaDatasets(tx, subAccountId).catch(() => []),
    ),
  );
  const ds = datasets.find((d) => d.id === site?.metaDatasetId) ?? null;
  return (
    <div className="max-w-4xl space-y-6">
      <Card>
        <CardHeader title="Site-wide tracking" description="The Meta dataset and the head / body code in Pages → Tracking run on every published page of this account, on your own domain." />
        <CardBody className="space-y-2 text-sm">
          <p>
            Meta dataset: {ds ? <span className="font-medium text-ink">{ds.name}</span> : <span className="text-muted">none</span>}
            {ds ? <span className="text-muted"> · Pixel {ds.pixelId}{ds.hasToken ? " · Conversions API on" : ""}</span> : null}
          </p>
          <p>Site code: {site?.headCode || site?.bodyCode ? <span className="font-medium text-ink">added</span> : <span className="text-muted">none</span>}</p>
          <Link href={`/s/${subAccountId}/pages/tracking`} className="inline-block text-brand hover:underline">
            Open tracking settings
          </Link>
        </CardBody>
      </Card>
      <Card>
        <CardHeader title="Page code" description={edit ? "Code on one page only: change it with the gear on the Pages tab." : "Code on one page only."} />
        <CardBody className="p-0">
          <table className={table.table}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>Page</th>
                <th className={table.th}>Head code</th>
                <th className={table.th}>Body code</th>
                <th className={table.th}>Search</th>
              </tr>
            </thead>
            <tbody>
              {pages.map((p) => (
                <tr key={p.id} className={table.row}>
                  <td className={table.td}>{p.title}</td>
                  <td className={table.td}>{p.headCode ? "Yes" : <span className="text-muted">No</span>}</td>
                  <td className={table.td}>{p.bodyCode ? "Yes" : <span className="text-muted">No</span>}</td>
                  <td className={table.td}>{p.seo.noindex ? <Badge tone="warning">Hidden</Badge> : <span className="text-muted">Indexed</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardBody>
      </Card>
    </div>
  );
}
