import {
  canConnectAgencyAnalytics,
  formatCount,
  formatDuration,
  formatRange,
  GA_CREATE_URL,
  GA_PRESETS,
  gaClientAccess,
  gaReport,
  gaSelection,
  getAgencyAccess,
  getAgencyGaConnection,
  getGaLink,
  googleAnalyticsEnabled,
  type GaBreakdownRow,
  type GaRates,
} from "@asr/core";
import { BarChart3 } from "lucide-react";
import type { ReactNode } from "react";
import { AdsRangeNav } from "@/components/ads-funnel/controls";
import { DailyBars, RankedBars, StatTile } from "@/components/charts";
import { GaActionButton, GaPropertyPicker } from "@/components/google-analytics/property-picker";
import { IntentLink as Link } from "@/components/intent-link";
import { PillTabs } from "@/components/pill-tabs";
import { PrintReportButton } from "@/components/print-report-button";
import { Badge, buttonClass, Card, CardBody, CardHeader, EmptyState, PageHeader, table } from "@/components/ui";
import { refreshGaSync } from "@/lib/google-analytics";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { disconnectGaAction, gaPropertiesAction, linkGaPropertyAction, unlinkGaPropertyAction } from "./actions";

export const metadata = { title: "Google Analytics" };

const pct = (v: number | null) => (v == null ? "—" : `${(v * 100).toFixed(1)}%`);
const num = (v: number) => formatCount(v);
const ago = (d: Date) => {
  const m = Math.round((Date.now() - d.getTime()) / 60_000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};
type Loc = "country" | "region" | "city";
const LOCATIONS: Record<Loc, string> = { country: "Country", region: "Region", city: "City" };

/**
 * Reporting → Google Analytics (docs/GOOGLE_ANALYTICS.md): the linked GA4 property's stored daily numbers (RLS:
 * Reporting), refreshed after the page is sent when they're older than 15 minutes, plus connecting and linking a property.
 */
export default async function GoogleAnalyticsPage({
  params,
  searchParams,
}: {
  params: Promise<{ subAccountId: string }>;
  searchParams: Promise<{ range?: string; since?: string; until?: string; loc?: string; connect?: string; msg?: string; properties?: string }>;
}) {
  const { subAccountId } = await params;
  const sp = await searchParams;
  const range = gaSelection(sp);
  const loc: Loc = sp.loc === "region" || sp.loc === "city" ? sp.loc : "country";
  const load = startLoading(asUser(async (tx) => ({ link: await getGaLink(tx, subAccountId), access: await gaClientAccess(tx, subAccountId) })));
  const ctx = await requireModule(subAccountId, "reporting");
  const { link, access } = await load();
  const linked = link?.propertyId ? link : null;
  const [report, agency] = await Promise.all([
    linked ? asUser((tx) => gaReport(tx, subAccountId, linked.propertyId!, range)) : null,
    // The agency's Google Analytics people can also link with the agency's Google account.
    access.allowed
      ? asUser(async (tx, user) => {
          const a = await getAgencyAccess(tx, user.sub, ctx.agency.id);
          return a && canConnectAgencyAnalytics(a) ? await getAgencyGaConnection(tx, ctx.agency.id) : null;
        }).catch(() => null)
      : null,
  ]);
  // Stale-while-revalidate: the person's own read returned the link.
  if (linked) refreshGaSync([subAccountId]);

  const enabled = googleAnalyticsEnabled();
  const connectHref = `/api/google-analytics/start?sub=${subAccountId}`;
  const clientConnected = link?.source === "client";
  const canPick = access.allowed && (clientConnected || !!agency);
  const picker = (label?: string, variant?: "primary" | "secondary") =>
    canPick ? <GaPropertyPicker load={gaPropertiesAction.bind(null, subAccountId)} link={linkGaPropertyAction.bind(null, subAccountId)} current={link?.propertyId} label={label} variant={variant} /> : null;

  return (
    <>
      <PageHeader
        title="Google Analytics"
        description="Website traffic from your GA4 property: visitors, where they came from, what they did and which pages they landed on."
        eyebrow={<Link href={`/s/${subAccountId}/reporting`} className="hover:text-ink">← Reporting</Link>}
        actions={linked ? <PrintReportButton /> : undefined}
      />
      <ConnectNotice connect={sp.connect} msg={sp.msg} properties={sp.properties} />

      {!linked ? (
        <EmptyState
          icon={BarChart3}
          title={clientConnected ? "Pick your GA4 property" : "Connect Google Analytics"}
          className="mb-6"
          action={
            access.allowed ? (
              <div className="flex w-full flex-col items-center gap-3">
                {clientConnected || agency ? picker() : null}
                {enabled && !clientConnected ? (
                  <a href={connectHref} className={buttonClass(agency ? "secondary" : "primary", "md")} data-ga-connect="">
                    Connect Google Analytics
                  </a>
                ) : null}
                {!enabled ? <p className="text-xs text-muted">Google Analytics isn&apos;t set up on this app yet.</p> : null}
              </div>
            ) : undefined
          }
        >
          {access.allowed ? (
            <>
              <p>Sign in with the Google account that can see your GA4 property (read-only access), then pick it. Nothing is changed in your Google Analytics.</p>
              <p className="mt-3 rounded-lg bg-surface-muted px-3 py-2 text-left text-xs" data-ga-create-hint="">
                <b className="text-ink">No GA4 property yet?</b> Create a free one at{" "}
                <a href={GA_CREATE_URL} target="_blank" rel="noreferrer" className="font-medium text-brand hover:underline">
                  analytics.google.com
                </a>{" "}
                (Admin → Create → Property), add your website as a <i>Web</i> data stream, then come back and connect it here. Its tag is added to your funnel pages for you.
              </p>
            </>
          ) : (
            <p>{access.managed ? "Your agency manages Google Analytics for this account. Ask them to link your GA4 property." : "Ask an admin of this account to connect Google Analytics."}</p>
          )}
        </EmptyState>
      ) : null}

      {link && (linked || clientConnected) ? (
        <Card className="mb-6" data-ga-connection="">
          <CardBody className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 text-sm">
              {linked ? (
                <p className="font-medium text-ink">
                  {linked.propertyName ?? linked.propertyId} <span className="font-normal text-muted">· {linked.accountName ? `${linked.accountName} · ` : ""}property {linked.propertyId}</span>
                </p>
              ) : (
                <p className="font-medium text-ink">Google connected — no property linked yet</p>
              )}
              <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
                <Badge tone={link.source === "agency" ? "neutral" : "success"}>{link.source === "agency" ? "Agency's Google account" : link.googleEmail ?? "Your Google account"}</Badge>
                {linked ? (
                  linked.measurementId ? (
                    <span>Tag {linked.measurementId} on your domain&apos;s pages</span>
                  ) : (
                    <span>No web data stream: add one in GA4 to tag your pages</span>
                  )
                ) : null}
                {report?.sync.syncedAt ? <span>· updated {ago(report.sync.syncedAt)}</span> : linked ? <span>· first sync in progress</span> : null}
              </p>
              {report?.sync.error ? <p className="mt-1 text-xs text-danger">{report.sync.error}</p> : null}
            </div>
            {access.allowed ? (
              <div className="flex flex-wrap gap-2 print:hidden">
                {picker(linked ? "Change property" : "Choose GA4 property", linked ? "secondary" : "primary")}
                {linked ? <GaActionButton run={unlinkGaPropertyAction.bind(null, subAccountId)} confirm="Unlink this GA4 property? Its stored numbers are removed here (nothing changes in Google Analytics)." done="Unlinked.">Unlink</GaActionButton> : null}
                {clientConnected ? <GaActionButton run={disconnectGaAction.bind(null, subAccountId)} confirm="Disconnect your Google account? The property is unlinked and its stored numbers are removed here." done="Disconnected.">Disconnect Google</GaActionButton> : null}
              </div>
            ) : null}
          </CardBody>
        </Card>
      ) : null}

      {report ? (
        <>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <AdsRangeNav presets={[...GA_PRESETS]} selection={range} label="Google Analytics dates" />
            <span className="text-xs text-muted">{formatRange(range.since, range.until)}</span>
          </div>
          <Kpis t={report.totals} p={report.previous} />
          <div className="mt-6 grid gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader title="Sessions per day" />
              <CardBody>
                <DailyBars points={report.days.map((d) => ({ day: d.day, value: d.sessions }))} format={num} label="Sessions per day" />
              </CardBody>
            </Card>
            <Card>
              <CardHeader title="Users per day" />
              <CardBody>
                <DailyBars points={report.days.map((d) => ({ day: d.day, value: d.users }))} format={num} label="Users per day" />
              </CardBody>
            </Card>
          </div>

          <div className="mt-6 grid gap-6 lg:grid-cols-3">
            <Card className="lg:col-span-2" data-ga-location="">
              <CardHeader
                title="Where visitors are"
                actions={
                  <PillTabs
                    label="Location"
                    tabs={(Object.keys(LOCATIONS) as Loc[]).map((l) => ({ href: `?${new URLSearchParams({ ...pickRange(sp), loc: l })}`, label: LOCATIONS[l], on: l === loc }))}
                  />
                }
              />
              <CardBody>
                <MetricTable
                  rows={loc === "country" ? report.countries : loc === "region" ? report.regions : report.cities}
                  name={loc === "country" ? "Country" : loc === "region" ? "Region" : "City"}
                  label={(r) => (loc === "country" ? r.dim1 : loc === "region" ? `${r.dim2}, ${r.dim1}` : `${r.dim3}, ${r.dim2 || r.dim1}`)}
                />
              </CardBody>
            </Card>
            <Card data-ga-devices="">
              <CardHeader title="Devices" description="Sessions by device" />
              <CardBody>
                <RankedBars rows={report.devices.map((d) => ({ label: cap(d.dim1 || "(not set)"), value: d.sessions, note: pct(d.engagementRate) + " engaged" }))} format={num} />
              </CardBody>
            </Card>
          </div>

          <div className="mt-6 grid gap-6 lg:grid-cols-2">
            <Card data-ga-sources="">
              <CardHeader title="Traffic sources" description="Session source / medium" />
              <CardBody>
                <MetricTable rows={report.sources} name="Source / medium" label={(r) => `${r.dim1 || "(not set)"} / ${r.dim2 || "(not set)"}`} />
              </CardBody>
            </Card>
            <Card data-ga-campaigns="">
              <CardHeader title="UTM campaigns" description="Session campaign (utm_campaign) with its source / medium" />
              <CardBody>
                <MetricTable rows={report.campaigns} name="Campaign" label={(r) => r.dim3} sub={(r) => `${r.dim1} / ${r.dim2}`} empty="No tagged campaigns in these dates. Add utm_campaign to your ad and email links." />
              </CardBody>
            </Card>
          </div>

          <Card className="mt-6" data-ga-landing="">
            <CardHeader title="Top landing pages" description="The page each session started on (your funnel pages included)" />
            <CardBody>
              <MetricTable rows={report.landingPages} name="Landing page" label={(r) => r.dim1 || "(not set)"} wide />
            </CardBody>
          </Card>
          <p className="mt-4 text-xs text-muted">
            From Google Analytics, stored daily and refreshed about once an hour. Users are added up day by day, so someone who visited on two days counts twice (GA&apos;s own report for the whole range can show fewer).
          </p>
        </>
      ) : null}
    </>
  );
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const pickRange = (sp: { range?: string; since?: string; until?: string }) =>
  Object.fromEntries(Object.entries({ range: sp.range, since: sp.since, until: sp.until }).filter(([, v]) => v)) as Record<string, string>;

function ConnectNotice({ connect, msg, properties }: { connect?: string; msg?: string; properties?: string }) {
  if (!connect) return null;
  const text =
    connect === "ok"
      ? `Google connected.${properties ? ` It can see ${properties} GA4 propert${properties === "1" ? "y" : "ies"}.` : ""} ${properties === "0" ? "" : "Pick yours below."}`
      : connect === "cancelled"
        ? "Connecting was cancelled."
        : msg || "Couldn't connect Google Analytics. Please try again.";
  return (
    <p role="status" className={`mb-4 rounded-lg px-3 py-2 text-sm ${connect === "error" ? "bg-danger/10 text-danger" : "bg-brand-soft text-ink"}`}>
      {text}
    </p>
  );
}

function Kpis({ t, p }: { t: GaRates; p: GaRates }) {
  const ratePrev = (v: number | null) => (v == null ? undefined : `Previous period: ${pct(v)}`);
  const tiles: ReactNode[] = [
    <StatTile key="s" label="Sessions" value={num(t.sessions)} current={t.sessions} previous={p.sessions} />,
    <StatTile key="u" label="Total users" value={num(t.totalUsers)} current={t.totalUsers} previous={p.totalUsers} />,
    <StatTile key="n" label="New users" value={num(t.newUsers)} current={t.newUsers} previous={p.newUsers} />,
    <StatTile key="k" label="Conversions (key events)" value={num(t.keyEvents)} current={t.keyEvents} previous={p.keyEvents} />,
    <StatTile key="e" label="Engagement rate" value={pct(t.engagementRate)} hint={ratePrev(p.engagementRate)} />,
    <StatTile key="b" label="Bounce rate" value={pct(t.bounceRate)} hint={ratePrev(p.bounceRate)} />,
    <StatTile key="t" label="Avg. engagement time" value={formatDuration(t.avgEngagementSeconds)} hint={p.avgEngagementSeconds == null ? "per active user" : `Previous period: ${formatDuration(p.avgEngagementSeconds)}`} />,
    <StatTile key="es" label="Engaged sessions" value={num(t.engagedSessions)} current={t.engagedSessions} previous={p.engagedSessions} />,
  ];
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-ga-kpis="">
      {tiles}
    </div>
  );
}

function MetricTable({ rows, name, label, sub, empty = "No data in these dates yet.", wide }: { rows: GaBreakdownRow[]; name: string; label: (r: GaBreakdownRow) => string; sub?: (r: GaBreakdownRow) => string; empty?: string; wide?: boolean }) {
  if (!rows.length) return <p className="text-sm text-muted">{empty}</p>;
  return (
    <div className="-mx-1 overflow-x-auto">
      <table className={`${table.table} min-w-[520px]`}>
        <thead className={table.head}>
          <tr>
            <th className={`${table.th} ${wide ? "w-1/2" : ""}`}>{name}</th>
            <th className={`${table.th} text-right`}>Sessions</th>
            <th className={`${table.th} text-right`}>Users</th>
            <th className={`${table.th} text-right`}>New</th>
            <th className={`${table.th} text-right`}>Engaged</th>
            <th className={`${table.th} text-right`}>Key events</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const l = label(r);
            return (
              <tr key={`${r.dim1}|${r.dim2}|${r.dim3}`} className={table.row}>
                <td className={`${table.td} max-w-xs`}>
                  <span className="block truncate text-ink" title={l}>{l}</span>
                  {sub ? <span className="block truncate text-xs text-muted">{sub(r)}</span> : null}
                </td>
                <td className={`${table.td} text-right tabular-nums`}>{num(r.sessions)}</td>
                <td className={`${table.td} text-right tabular-nums`}>{num(r.totalUsers)}</td>
                <td className={`${table.td} text-right tabular-nums`}>{num(r.newUsers)}</td>
                <td className={`${table.td} text-right tabular-nums`}>{pct(r.engagementRate)}</td>
                <td className={`${table.td} text-right tabular-nums`}>{num(r.keyEvents)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
