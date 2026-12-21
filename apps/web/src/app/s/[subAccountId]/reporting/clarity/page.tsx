import {
  canManage,
  clarityHeatmapsUrl,
  clarityProjectUrl,
  clarityRecordingsUrl,
  clarityReport,
  formatCount,
  formatDuration,
  getClaritySettings,
  type ClarityIssue,
  type ClarityMetrics,
} from "@asr/core";
import { ExternalLink, Flame, MousePointerClick, PlayCircle } from "lucide-react";
import { ClarityDisconnectButton, ClarityRefreshButton, ClaritySetupForm } from "@/components/clarity/controls";
import { DailyBars, RankedBars, StatTile } from "@/components/charts";
import { FormDialog } from "@/components/form-dialog";
import { PrintReportButton } from "@/components/print-report-button";
import { ReportingTabs } from "@/components/reporting-tabs";
import { Badge, buttonClass, Card, CardBody, CardHeader, EmptyState, PageHeader, table } from "@/components/ui";
import { refreshClarityDaily } from "@/lib/clarity";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { disconnectClarityAction, refreshClarityAction, saveClarityAction } from "./actions";

export const metadata = { title: "Microsoft Clarity" };

const num = (v: number) => formatCount(v);
const pct = (v: number | null) => (v == null ? "—" : `${v.toFixed(v >= 10 ? 0 : 1)}%`);
const ago = (d: Date) => {
  const m = Math.round((Date.now() - d.getTime()) / 60_000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};
const DAY_MS = 86_400_000;

/**
 * Reporting → Microsoft Clarity (docs/CLARITY.md): the account's Clarity project (its script on published pages), and
 * the UX numbers the export API returned, stored once a day (RLS: Reporting). Reading Clarity is limited to 10 requests a
 * day per project, so the page never waits on it: a day-old snapshot is refreshed after the page is sent.
 */
export default async function ClarityPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const load = startLoading(asUser((tx) => getClaritySettings(tx, subAccountId)));
  const ctx = await requireModule(subAccountId, "reporting");
  const settings = await load();
  const report = settings ? await asUser((tx) => clarityReport(tx, subAccountId, settings.projectId, { days: 30 })) : null;
  const canEdit = canManage(ctx.level);
  // Stale-while-revalidate, once a day at most (the person's own read returned the settings; the claim checks again).
  if (settings?.enabled && settings.tokenHint && (!settings.syncedAt || Date.now() - settings.syncedAt.getTime() > 23 * 3_600_000) && !(settings.retryAt && settings.retryAt > new Date())) {
    refreshClarityDaily(subAccountId);
  }
  const save = saveClarityAction.bind(null, subAccountId);
  const latest = report?.latest ?? null;
  const previous = report?.previous && latest && Date.parse(latest.day) - Date.parse(report.previous.day) <= 2 * DAY_MS ? report.previous : null;

  return (
    <>
      <PageHeader
        title="Microsoft Clarity"
        description="How visitors use your pages: scroll depth, dead and rage clicks, quick backs and errors, with heatmaps and session recordings in Clarity."
        actions={latest ? <PrintReportButton /> : undefined}
      />
      <ReportingTabs subAccountId={subAccountId} current="clarity" />

      {!settings ? (
        canEdit ? (
          <Card className="mb-6" data-clarity-setup="">
            <CardHeader title="Connect Microsoft Clarity" description="Free heatmaps and session recordings from Microsoft. Its script is added to your published pages for you: no code to paste." />
            <CardBody className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
              <ClaritySetupForm action={save} submitLabel="Save & test connection" />
              <aside className="rounded-lg bg-surface-muted p-4 text-sm text-muted">
                <p className="font-medium text-ink">No Clarity project yet?</p>
                <p className="mt-1">
                  Create one for free at{" "}
                  <a href="https://clarity.microsoft.com/" target="_blank" rel="noreferrer" className="font-medium text-brand hover:underline">
                    clarity.microsoft.com
                  </a>{" "}
                  with your website&apos;s address, then copy its Project ID here. The API token is optional: without it the script still records your visitors in Clarity, but its numbers don&apos;t show here.
                </p>
              </aside>
            </CardBody>
          </Card>
        ) : (
          <EmptyState icon={MousePointerClick} title="Microsoft Clarity isn't connected" className="mb-6">
            <p>Ask an admin of this account to connect Microsoft Clarity (free heatmaps and session recordings).</p>
          </EmptyState>
        )
      ) : (
        <Card className="mb-6" data-clarity-connection="">
          <CardBody className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 text-sm">
              <p className="font-medium text-ink">
                Clarity project <span className="font-mono">{settings.projectId}</span>
              </p>
              <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
                <Badge tone={settings.enabled ? "success" : "neutral"}>{settings.enabled ? "Script on your pages" : "Turned off"}</Badge>
                {settings.tokenHint ? <span>API token ••••{settings.tokenHint}</span> : <span>No API token: numbers don&apos;t show here</span>}
                {settings.syncedAt ? <span>· updated {ago(settings.syncedAt)}</span> : settings.tokenHint && settings.enabled ? <span>· first read pending</span> : null}
              </p>
              {settings.error ? (
                <p className="mt-1 text-xs text-danger" data-clarity-error="">
                  {settings.error}
                </p>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-2 print:hidden">
              {settings.tokenHint && settings.enabled ? <ClarityRefreshButton run={refreshClarityAction.bind(null, subAccountId)} label={settings.syncedAt ? "Refresh" : "Test & sync now"} /> : null}
              {canEdit ? (
                <FormDialog trigger="Settings" triggerVariant="secondary" triggerSize="sm" plusIcon={false} title="Microsoft Clarity settings" action={save} submitLabel="Save" keepOpenOnSuccess={false}>
                  <ClarityFormFields projectId={settings.projectId} tokenHint={settings.tokenHint} enabled={settings.enabled} />
                </FormDialog>
              ) : null}
              <a href={clarityProjectUrl(settings.projectId)} target="_blank" rel="noreferrer" className={buttonClass("secondary", "sm")} data-clarity-open="">
                Open in Microsoft Clarity <ExternalLink aria-hidden className="size-3.5" />
              </a>
              {canEdit ? <ClarityDisconnectButton run={disconnectClarityAction.bind(null, subAccountId)} /> : null}
            </div>
          </CardBody>
        </Card>
      )}

      {settings ? (
        <Card className="mb-6 border-brand/30 bg-brand-soft/40" data-clarity-cta="">
          <CardBody className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="text-sm">
              <p className="font-semibold text-ink">See exactly what visitors do</p>
              <p className="mt-0.5 text-muted">Heatmaps show where people click and how far they scroll; session recordings replay real visits, rage clicks included.</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <a href={clarityHeatmapsUrl(settings.projectId)} target="_blank" rel="noreferrer" className={buttonClass("primary", "sm")} data-clarity-heatmaps="">
                <Flame aria-hidden className="size-4" /> Open heatmaps
              </a>
              <a href={clarityRecordingsUrl(settings.projectId)} target="_blank" rel="noreferrer" className={buttonClass("secondary", "sm")} data-clarity-recordings="">
                <PlayCircle aria-hidden className="size-4" /> Watch recordings
              </a>
            </div>
          </CardBody>
        </Card>
      ) : null}

      {settings && !latest ? (
        <EmptyState icon={MousePointerClick} title={settings.tokenHint ? "No numbers yet" : "Add an API token to see the numbers here"} className="mb-6">
          <p>
            {settings.tokenHint
              ? "Clarity's numbers for the last 24 hours are read once a day. Press Test & sync now to read them now."
              : "The script already records your visitors in Clarity. To see sessions, scroll depth and rage clicks here too, add a Data Export API token in Settings."}
          </p>
        </EmptyState>
      ) : null}

      {latest ? (
        <>
          <p className="mb-3 text-xs text-muted" data-clarity-period="">
            Last 24 hours, read {ago(latest.syncedAt)}
            {previous ? " · compared with the day before" : ""}
          </p>
          <Kpis m={latest.metrics} p={previous?.metrics ?? null} />
          <h2 className="mt-6 text-sm font-semibold text-ink">UX issues</h2>
          <p className="mb-3 text-xs text-muted">Share of sessions with each problem. Lower is better; open the recordings to see why.</p>
          <Issues m={latest.metrics} />
          {report && report.history.length > 1 ? (
            <Card className="mt-6" data-clarity-history="">
              <CardHeader title="Sessions per day" description="One reading a day (the 24 hours before it)" />
              <CardBody>
                <DailyBars points={report.history.map((h) => ({ day: h.day, value: h.sessions }))} format={num} label="Clarity sessions per day" />
              </CardBody>
            </Card>
          ) : null}
          <div className="mt-6 grid gap-6 lg:grid-cols-3">
            <Card className="lg:col-span-2" data-clarity-pages="">
              <CardHeader title="Top pages" description="Visits per page" />
              <CardBody>
                <Pages rows={latest.metrics.pages} />
              </CardBody>
            </Card>
            <Card data-clarity-devices="">
              <CardHeader title="Devices" description="Sessions by device" />
              <CardBody>
                <RankedBars rows={latest.metrics.devices.map((d) => ({ label: d.name, value: d.sessions }))} format={num} />
              </CardBody>
            </Card>
          </div>
          <div className="mt-6 grid gap-6 lg:grid-cols-3">
            <Card data-clarity-browsers="">
              <CardHeader title="Browsers" />
              <CardBody>
                <RankedBars rows={latest.metrics.browsers.slice(0, 8).map((d) => ({ label: d.name, value: d.sessions }))} format={num} />
              </CardBody>
            </Card>
            <Card data-clarity-os="">
              <CardHeader title="Operating systems" />
              <CardBody>
                <RankedBars rows={latest.metrics.os.slice(0, 8).map((d) => ({ label: d.name, value: d.sessions }))} format={num} />
              </CardBody>
            </Card>
            <Card data-clarity-countries="">
              <CardHeader title="Countries" />
              <CardBody>
                <RankedBars rows={latest.metrics.countries.slice(0, 8).map((d) => ({ label: d.name, value: d.sessions }))} format={num} />
              </CardBody>
            </Card>
          </div>
          <p className="mt-4 text-xs text-muted">
            From Microsoft Clarity&apos;s Data Export API, read once a day. Clarity allows 10 requests a day per project: this app uses at most 8, and a refresh at most once an hour. For heatmaps, recordings and other dates, open Clarity.
          </p>
        </>
      ) : null}
    </>
  );
}

/** The settings dialog's fields (the same form as the setup card, without its own submit). */
function ClarityFormFields({ projectId, tokenHint, enabled }: { projectId: string; tokenHint: string | null; enabled: boolean }) {
  return (
    <div className="space-y-4">
      <label className="block text-sm">
        <span className="mb-1 block font-medium text-ink">Clarity Project ID</span>
        <input name="projectId" defaultValue={projectId} required autoComplete="off" spellCheck={false} pattern="[A-Za-z0-9]{6,24}" className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm" />
        <span className="mt-1 block text-xs text-muted">In Clarity: Settings → Overview → Project ID.</span>
      </label>
      <label className="block text-sm">
        <span className="mb-1 block font-medium text-ink">{tokenHint ? `New API token (saved: ••••${tokenHint})` : "Data Export API token"}</span>
        <input name="token" type="password" autoComplete="off" spellCheck={false} placeholder={tokenHint ? "Leave blank to keep the saved token" : "Paste the token"} className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm" />
        <span className="mt-1 block text-xs text-muted">In Clarity: Settings → Data Export → Generate new API token.</span>
      </label>
      <label className="flex items-center gap-2 text-sm text-ink">
        <input type="checkbox" name="enabled" defaultChecked={enabled} className="size-4 rounded border-line-strong accent-[var(--brand)]" />
        Load the Clarity script on my published pages (own domains)
      </label>
    </div>
  );
}

function Kpis({ m, p }: { m: ClarityMetrics; p: ClarityMetrics | null }) {
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-clarity-kpis="">
      <StatTile label="Sessions" value={num(m.sessions)} current={m.sessions} previous={p?.sessions} hint={m.botSessions ? `${num(m.botSessions)} bot sessions left out` : undefined} />
      <StatTile label="Distinct users" value={num(m.users)} current={m.users} previous={p?.users} />
      <StatTile label="Pages per session" value={m.pagesPerSession == null ? "—" : m.pagesPerSession.toFixed(2)} hint={p?.pagesPerSession != null ? `Day before: ${p.pagesPerSession.toFixed(2)}` : undefined} />
      <StatTile
        label="Scroll depth"
        value={m.scrollDepth == null ? "—" : `${Math.round(m.scrollDepth)}%`}
        hint={m.activeTime != null ? `Active time ${formatDuration(m.activeTime)} per session` : p?.scrollDepth != null ? `Day before: ${Math.round(p.scrollDepth)}%` : "average, of the page"}
      />
    </div>
  );
}

const ISSUES: { key: keyof Pick<ClarityMetrics, "deadClicks" | "rageClicks" | "quickBacks" | "excessiveScroll" | "scriptErrors" | "errorClicks">; label: string; what: string }[] = [
  { key: "deadClicks", label: "Dead clicks", what: "clicks that did nothing" },
  { key: "rageClicks", label: "Rage clicks", what: "rapid repeated clicks" },
  { key: "quickBacks", label: "Quick backs", what: "left a page right away" },
  { key: "excessiveScroll", label: "Excessive scrolling", what: "scrolled more than read" },
  { key: "scriptErrors", label: "Script errors", what: "JavaScript errors" },
  { key: "errorClicks", label: "Error clicks", what: "clicks that caused an error" },
];

function Issues({ m }: { m: ClarityMetrics }) {
  const hint = (i: ClarityIssue, what: string) => `${i.count ? `${num(i.count)} ` : ""}${what}${i.sessions ? ` in ${num(i.sessions)} sessions` : ""}`;
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6" data-clarity-issues="">
      {ISSUES.map((x) => (
        <StatTile key={x.key} label={x.label} value={pct(m[x.key].percent)} hint={hint(m[x.key], x.what)} />
      ))}
    </div>
  );
}

function Pages({ rows }: { rows: ClarityMetrics["pages"] }) {
  if (!rows.length) return <p className="text-sm text-muted">No page visits in this reading.</p>;
  return (
    <div className="-mx-1">
      {/* Fixed columns: a long address is cut short, so the visits stay in view on a phone. */}
      <table className={`${table.table} table-fixed`}>
        <thead className={table.head}>
          <tr>
            <th className={table.th}>Page</th>
            <th className={`${table.th} w-20 text-right sm:w-28`}>Visits</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.url} className={table.row}>
              <td className={table.td}>
                <span className="block truncate text-ink" title={r.url}>
                  {r.url}
                </span>
              </td>
              <td className={`${table.td} text-right tabular-nums`}>{num(r.visits)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
