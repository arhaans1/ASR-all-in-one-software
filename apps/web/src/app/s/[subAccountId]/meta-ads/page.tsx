import {
  AdsError,
  buildAdsReport,
  canManage,
  configFromLink,
  formatAdMoney,
  formatCount,
  formatRange,
  getMetaLink,
  listMetaLaunches,
  metaAdsLoginEnabled,
  metaClientFor,
  metaConnectionStatus,
  metricDefs,
  PRESETS,
  selectionFrom,
  type AdsReport,
  type MetricKey,
} from "@asr/core";
import { ExternalLink, Megaphone, Plus, Target } from "lucide-react";
import Link from "next/link";
import { DailyBars, StatTile } from "@/components/charts";
import { Badge, ButtonLink, Card, CardBody, CardHeader, cn, EmptyState, PageHeader, table } from "@/components/ui";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { LAUNCH_STATUS } from "./launch/status";
import { MetaSettings } from "./settings";

export const metadata = { title: "Meta Ads" };

const AGENCY_LEVELS = ["platform_admin", "agency_owner", "agency_staff"];

export default async function MetaAdsPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ range?: string; since?: string; until?: string; tab?: string; connect?: string; msg?: string; accounts?: string }> }) {
  const { subAccountId } = await params;
  const sp = await searchParams;
  // The account's Meta link: started while the access check runs (RLS applies).
  const linkLoad = startLoading(asUser((tx) => getMetaLink(tx, subAccountId)));
  const ctx = await requireModule(subAccountId, "meta_ads");
  const admin = canManage(ctx.level);
  const agencyMember = AGENCY_LEVELS.includes(ctx.level);
  const selection = selectionFrom(sp);
  const base = `/s/${subAccountId}/meta-ads`;
  const showSettings = admin && sp.tab === "settings";
  const canLaunch = ctx.level === "platform_admin" || ctx.permissions.includes("meta_ads.launch");
  const showCampaigns = sp.tab === "campaigns";

  const link = await linkLoad();
  const { agencyConnected, report, error } = await asUser(async (tx) => {
    const agencyConnected = admin ? !!(await metaConnectionStatus(tx, ctx.agency.id).catch(() => null)) : false;
    const config = link ? configFromLink(link) : null;
    if (!config || showSettings || showCampaigns) return { link, agencyConnected, report: null as AdsReport | null, error: null as string | null };
    try {
      const client = await metaClientFor(tx, subAccountId);
      if (!client) return { link, agencyConnected, report: null, error: "Meta isn't connected for this account yet." };
      return { link, agencyConnected, report: await buildAdsReport(client, config, selection, admin ? "team" : "client"), error: null };
    } catch (e) {
      if (e instanceof AdsError) return { link, agencyConnected, report: null, error: e.message };
      throw e;
    }
  });

  const tabs = admin || link?.adAccountId ? (
    <nav className="inline-flex rounded-lg bg-surface-muted p-1 text-sm font-medium" aria-label="Meta Ads">
      {[
        { href: base, label: "Dashboard", on: !showSettings && !showCampaigns },
        { href: `${base}?tab=campaigns`, label: "Campaigns", on: showCampaigns },
        ...(admin ? [{ href: `${base}?tab=settings`, label: "Settings", on: showSettings }] : []),
      ].map((t) => (
        <Link key={t.label} href={t.href} aria-current={t.on ? "page" : undefined} className={cn("rounded-md px-3 py-1", t.on ? "bg-surface text-ink shadow-xs" : "text-muted hover:text-ink")}>
          {t.label}
        </Link>
      ))}
    </nav>
  ) : null;

  if (showCampaigns && link?.adAccountId) {
    const launches = await asUser((tx) => listMetaLaunches(tx, subAccountId));
    return (
      <>
        <PageHeader
          title="Meta Ads"
          description={`Campaigns made here for ${link.accountName ?? link.adAccountId}. They're created paused; nothing spends until someone activates it.`}
          actions={
            <div className="flex flex-wrap items-center gap-2">
              {tabs}
              {canLaunch ? (
                <ButtonLink href={`${base}/launch/new`} size="sm">
                  <Plus /> New campaign
                </ButtonLink>
              ) : null}
            </div>
          }
        />
        {launches.length === 0 ? (
          <EmptyState icon={Megaphone} title="No campaigns yet">
            {canLaunch ? "Build a campaign (objective, budget, audience, placements and the ad) and create it in Meta, paused." : "Campaigns made from the app show here."}
          </EmptyState>
        ) : (
          <div className={table.wrap}>
            <table className={table.table}>
              <thead className={table.head}>
                <tr>
                  <th className={table.th}>Campaign</th>
                  <th className={table.th}>Status</th>
                  <th className={table.th}>Objective</th>
                  <th className={table.th}>Updated</th>
                </tr>
              </thead>
              <tbody>
                {launches.map((l) => (
                  <tr key={l.id} className={table.row}>
                    <td className={table.td}>
                      <Link href={`${base}/launch/${l.id}`} className="font-medium text-ink hover:text-brand">
                        {l.name}
                      </Link>
                      {l.error ? <span className="block max-w-md truncate text-xs text-danger">{l.error}</span> : null}
                    </td>
                    <td className={table.td}>
                      <Badge tone={LAUNCH_STATUS[l.status].tone}>{LAUNCH_STATUS[l.status].label}</Badge>
                    </td>
                    <td className={`${table.td} text-muted`}>{String(l.payload.campaign?.objective ?? "").replace("OUTCOME_", "").toLowerCase()}</td>
                    <td className={`${table.td} text-muted`}>{new Date(l.updatedAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </>
    );
  }

  if (showSettings || !link?.adAccountId) {
    const notice =
      sp.connect === "ok"
        ? { tone: "success", text: `Connected with Facebook. Meta shows ${sp.accounts ?? "0"} ad account(s) for it${link?.adAccountId ? "." : "; pick one below."}` }
        : sp.connect === "error"
          ? { tone: "danger", text: sp.msg ? sp.msg.slice(0, 200) : "Couldn't connect with Facebook. Try again." }
          : sp.connect === "cancelled"
            ? { tone: "warning", text: "Facebook Login was cancelled." }
            : null;
    return (
      <>
        <PageHeader title="Meta Ads" description="Facebook and Instagram ad results, read straight from Meta." actions={tabs} />
        {notice ? <p className={cn("mb-4 rounded-lg p-3 text-sm", notice.tone === "success" ? "bg-success/10 text-success" : notice.tone === "danger" ? "bg-danger/10 text-danger" : "bg-warning/10 text-warning")}>{notice.text}</p> : null}
        {admin ? (
          <MetaSettings subAccountId={subAccountId} link={link} agencyConnected={agencyConnected} agencyMember={agencyMember} loginEnabled={metaAdsLoginEnabled()} justConnected={sp.connect === "ok"} />
        ) : (
          <EmptyState icon={Target} title="No ad account linked yet">Your agency will link your Meta ad account here.</EmptyState>
        )}
      </>
    );
  }

  const defs = report ? metricDefs(report.resultType) : null;
  const tiles: MetricKey[] = report ? ["spend", "results", "costPerResult", ...(report.showRoas ? (["roas"] as const) : []), "lpv", "costPerLpv", "uniqueOutboundCtr", "cpm"] : [];
  const presetHref = (id: string) => `${base}?range=${id}`;

  return (
    <>
      <PageHeader
        title="Meta Ads"
        description={report ? `${report.account.name} · ${report.range.since ? formatRange(report.range.since, report.range.until) : "Lifetime"}${report.campaignFilter ? ` · campaigns containing “${report.campaignFilter}”` : ""}` : link.accountName ?? undefined}
        actions={tabs}
      />
      <nav className="mb-5 flex flex-wrap gap-1.5" aria-label="Date range">
        {PRESETS.map((p) => (
          <Link key={p.id} href={presetHref(p.id)} aria-current={selection.preset === p.id ? "page" : undefined} className={cn("rounded-full border px-3 py-1 text-xs font-medium", selection.preset === p.id ? "border-brand bg-brand-soft text-brand" : "border-line text-muted hover:text-ink")}>
            {p.label}
          </Link>
        ))}
      </nav>
      {error ? (
        <p className="rounded-lg bg-warning/10 p-4 text-sm text-warning">{error}</p>
      ) : report && defs ? (
        <div className="space-y-6">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {tiles.map((k) => {
              const d = defs[k];
              const cur = report.totals[k as keyof typeof report.totals] as number | null;
              const prev = report.previous ? (report.previous[k as keyof typeof report.previous] as number | null) : null;
              return (
                <StatTile
                  key={k}
                  label={d.label}
                  value={d.format(cur, report.account.currency)}
                  hint={d.hint}
                  {...(prev != null && cur != null && !d.lowerIsBetter ? { previous: prev, current: cur } : {})}
                />
              );
            })}
          </div>
          {report.breakdown.length > 1 ? (
            <p className="text-sm text-muted">
              {report.breakdown.map((b) => `${formatCount(b.count)} ${b.label.toLowerCase()}`).join(" · ")}
            </p>
          ) : null}
          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader title="Amount spent" description={report.granularity === "week" ? "By week" : "By day"} />
              <CardBody>
                <DailyBars points={report.daily.map((p) => ({ day: p.date, value: p.spend }))} format={(v) => formatAdMoney(v, report.account.currency, { compact: true })} label="Amount spent" />
              </CardBody>
            </Card>
            <Card>
              <CardHeader title={defs.results.label} description={report.granularity === "week" ? "By week" : "By day"} />
              <CardBody>
                <DailyBars points={report.daily.map((p) => ({ day: p.date, value: p.results }))} format={(v) => formatCount(v)} label={defs.results.label} />
              </CardBody>
            </Card>
          </div>
          {report.campaigns?.length ? (
            <div className={table.wrap}>
              <table className={table.table}>
                <thead className={table.head}>
                  <tr>
                    <th className={table.th}>Campaign</th>
                    <th className={`${table.th} text-right`}>Spent</th>
                    <th className={`${table.th} text-right`}>{defs.results.label}</th>
                    <th className={`${table.th} text-right`}>{defs.costPerResult.label}</th>
                    {report.showRoas ? <th className={`${table.th} text-right`}>ROAS</th> : null}
                    <th className={`${table.th} text-right`}>Landing page views</th>
                  </tr>
                </thead>
                <tbody>
                  {report.campaigns.map((c) => (
                    <tr key={c.id} className={table.row}>
                      <td className={table.td}>
                        <span className="font-medium text-ink">{c.name}</span>
                        {c.resultLabel ? <span className="block text-xs text-muted">{c.resultLabel}</span> : null}
                      </td>
                      <td className={`${table.td} text-right tabular-nums`}>{defs.spend.format(c.spend, report.account.currency)}</td>
                      <td className={`${table.td} text-right tabular-nums`}>{defs.results.format(c.results, report.account.currency)}</td>
                      <td className={`${table.td} text-right tabular-nums`}>{defs.costPerResult.format(c.costPerResult, report.account.currency)}</td>
                      {report.showRoas ? <td className={`${table.td} text-right tabular-nums`}>{defs.roas.format(c.roas, report.account.currency)}</td> : null}
                      <td className={`${table.td} text-right tabular-nums`}>{defs.lpv.format(c.lpv, report.account.currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
          {report.ads?.length ? (
            <div>
              <h2 className="mb-3 text-sm font-semibold text-ink">Ads</h2>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {report.ads.slice(0, 30).map((a) => (
                  <Card key={a.id}>
                    <div className="flex gap-3 p-3">
                      {a.thumbnail ? (
                        // eslint-disable-next-line @next/next/no-img-element -- Meta's CDN thumbnails
                        <img src={a.thumbnail} alt="" className="size-16 shrink-0 rounded-md object-cover" />
                      ) : (
                        <div className="size-16 shrink-0 rounded-md bg-surface-muted" />
                      )}
                      <div className="min-w-0 flex-1 text-xs">
                        <p className="truncate text-sm font-medium text-ink" title={a.name}>{a.name}</p>
                        <p className="truncate text-muted">{a.campaign} · {a.adset}</p>
                        <p className="mt-1 text-ink tabular-nums">
                          {defs.spend.format(a.spend, report.account.currency)} · {formatCount(a.results)} {defs.results.label.toLowerCase()} · {defs.costPerResult.format(a.costPerResult, report.account.currency)} each
                        </p>
                        <a href={a.managerUrl} target="_blank" rel="noreferrer" className="mt-1 inline-flex items-center gap-1 text-brand hover:underline">
                          Ads Manager <ExternalLink className="size-3" />
                        </a>
                      </div>
                    </div>
                  </Card>
                ))}
              </div>
            </div>
          ) : null}
          <p className="text-xs text-subtle">From Meta, updated {new Date(report.updatedAt).toLocaleString("en-IN", { timeStyle: "short", dateStyle: "medium" })}. Results are what the Meta pixel reports.</p>
        </div>
      ) : null}
    </>
  );
}
