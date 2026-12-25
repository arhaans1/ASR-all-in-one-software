import {
  attributionModel,
  canManage,
  clientMetaAccess,
  configFromAccount,
  getMetaLink,
  listMetaAdAccounts,
  listMetaLaunches,
  MANAGED_META_DENIED,
  metaAdsLoginEnabled,
  metaConnectionStatus,
  selectionFrom,
} from "@asr/core";
import { Megaphone, Plus, Target } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { RowLink } from "@/components/row-link";
import { Suspense } from "react";
import { Badge, ButtonLink, cn, EmptyState, PageHeader, table } from "@/components/ui";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { zoneTime } from "@/lib/zone-time";
import { LAUNCH_STATUS } from "./launch/status";
import { AccountFilter } from "./account-filter";
import { AdsDashboard, DashboardSkeleton } from "./dashboard";
import { MetaSettings } from "./settings";
import { PillTabs } from "@/components/pill-tabs";
import { AdsDatePicker } from "@/components/ads-funnel/controls";
import { refreshMetaInsights } from "@/lib/ads-funnel";
import { BreakdownSkeleton, BreakdownTabs, breakdownHref, breakdownParams, MetaBreakdownView } from "@/components/meta-breakdown/view";
import { FunnelSkeleton, MetaFunnelView } from "@/components/meta-breakdown/funnel";
import { loadMetaView, MetaViews } from "@/components/meta-breakdown/views";

export const metadata = { title: "Meta Ads" };

const AGENCY_LEVELS = ["platform_admin", "agency_owner", "agency_staff"];

export default async function MetaAdsPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ range?: string; since?: string; until?: string; tab?: string; connect?: string; msg?: string; accounts?: string; account?: string; touch?: string; level?: string; campaign?: string; adset?: string; ad?: string; pipeline?: string; q?: string; status?: string; sort?: string; view?: string; cards?: string; cols?: string }> }) {
  const { subAccountId } = await params;
  const sp = await searchParams;
  // The account's Meta link: started while the access check runs (RLS applies).
  const linkLoad = startLoading(asUser((tx) => Promise.all([getMetaLink(tx, subAccountId), listMetaAdAccounts(tx, subAccountId), clientMetaAccess(tx, subAccountId)])));
  const ctx = await requireModule(subAccountId, "meta_ads");
  const team = canManage(ctx.level);
  const agencyMember = AGENCY_LEVELS.includes(ctx.level);
  const selection = selectionFrom(sp);
  const base = `/s/${subAccountId}/meta-ads`;
  const [link, accounts, access] = await linkLoad();
  // Meta Ads → Settings (connect Meta, link ad accounts): on an account the agency manages only the agency's Meta
  // people; on a self-managed one its admins too (app.can_client_meta; docs/META_ADS.md "Managed accounts").
  const admin = access.allowed;
  const waitForAgency = access.managed ? MANAGED_META_DENIED : "Your agency will link your Meta ad account here.";
  const showSettings = admin && sp.tab === "settings";
  const canLaunch = ctx.level === "platform_admin" || ctx.permissions.includes("meta_ads.launch");
  const showCampaigns = sp.tab === "campaigns";

  const linked = accounts.length > 0;
  const accountName = (a: { accountName: string | null; adAccountId: string }) => a.accountName ?? a.adAccountId;
  // Only the settings view needs this (a database read). The report comes from Meta and is streamed below,
  // so the page shows at once instead of waiting for Meta (often several seconds).
  const agencyConnected = admin && (showSettings || !linked) ? await asUser((tx) => metaConnectionStatus(tx, ctx.agency.id)).then(Boolean).catch(() => false) : false;

  const tabs = admin || linked ? (
    <PillTabs
      label="Meta Ads"
      tabs={[
        { href: base, label: "Dashboard", on: !showSettings && !showCampaigns },
        { href: `${base}?tab=campaigns`, label: "Campaigns", on: showCampaigns },
        ...(admin ? [{ href: `${base}?tab=settings`, label: "Settings", on: showSettings }] : []),
      ]}
    />
  ) : null;

  if (showCampaigns && !linked) {
    return (
      <>
        <PageHeader title="Meta Ads" description="Campaigns made from the app show here." actions={tabs} />
        <EmptyState icon={Megaphone} title="Link an ad account first">
          {admin ? (
            <>
              Campaigns are created in a linked ad account.{" "}
              <Link href={`${base}?tab=settings`} className="font-medium text-brand hover:underline">
                Link one in Settings
              </Link>
              .
            </>
          ) : (
            waitForAgency
          )}
        </EmptyState>
      </>
    );
  }

  if (showCampaigns) {
    const launches = await asUser((tx) => listMetaLaunches(tx, subAccountId));
    return (
      <>
        <PageHeader
          title="Meta Ads"
          description={`Campaigns made here for ${accounts.map(accountName).join(", ")}. They're created paused; nothing spends until someone activates it.`}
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
                  <tr data-click-row="" key={l.id} className={table.row}>
                    <td className={table.td}>
                      <RowLink href={`${base}/launch/${l.id}`} className="font-medium text-ink hover:text-brand">
                        {l.name}
                      </RowLink>
                      {l.error ? <span className="block max-w-md truncate text-xs text-danger">{l.error}</span> : null}
                    </td>
                    <td className={table.td}>
                      <Badge tone={LAUNCH_STATUS[l.status].tone}>{LAUNCH_STATUS[l.status].label}</Badge>
                    </td>
                    <td className={`${table.td} text-muted`}>{String(l.payload.campaign?.objective ?? "").replace("OUTCOME_", "").toLowerCase()}</td>
                    <td className={`${table.td} text-muted`}>{zoneTime(l.updatedAt, ctx.subAccount.timezone)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </>
    );
  }

  if (showSettings || !linked) {
    const notice =
      sp.connect === "ok"
        ? { tone: "success", text: `Connected with Facebook. Meta shows ${sp.accounts ?? "0"} ad account(s) for it${linked ? "." : "; add the ones to show below."}` }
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
          <MetaSettings subAccountId={subAccountId} link={link} accounts={accounts} selected={sp.account ?? null} agencyConnected={agencyConnected} agencyMember={agencyMember} loginEnabled={metaAdsLoginEnabled()} justConnected={sp.connect === "ok"} />
        ) : (
          <EmptyState icon={Target} title="No ad account linked yet">{waitForAgency}</EmptyState>
        )}
      </>
    );
  }

  // The dashboard: every linked ad account added up ("All accounts"), or the one picked.
  const picked = accounts.find((a) => a.id === sp.account) ?? null;
  const shown = (picked ? [picked] : accounts).map((a) => ({ id: a.id, source: a.source, name: accountName(a), config: configFromAccount(a) }));
  const touch = attributionModel(sp.touch);
  const q = (o: { account?: string | null }) => {
    const u = new URLSearchParams();
    if (selection.preset !== "custom") u.set("range", selection.preset);
    else u.set("since", selection.since), u.set("until", selection.until);
    const account = o.account === undefined ? picked?.id : o.account;
    if (account) u.set("account", account);
    if (touch !== "first") u.set("touch", touch);
    // The drill-down's view stays; a campaign or ad set of another account doesn't.
    if (bp.level) u.set("level", bp.level);
    if (bp.status === "active") u.set("status", "active");
    if (bp.sort !== "spend") u.set("sort", bp.sort);
    // The view (preset or saved, and unsaved cards / columns) stays too.
    if (bp.view) u.set("view", bp.view);
    if (bp.cards) u.set("cards", bp.cards);
    if (bp.cols) u.set("cols", bp.cols);
    if (bp.pipeline) u.set("pipeline", bp.pipeline);
    return `${base}?${u.toString()}`;
  };
  const bp = breakdownParams(sp);
  const keep = { range: selection.preset !== "custom" ? selection.preset : null, since: selection.preset === "custom" ? selection.since : null, until: selection.preset === "custom" ? selection.until : null, account: picked?.id ?? null, touch: touch !== "first" ? touch : null };
  const drillHref = breakdownHref(base, keep, bp);
  // Meta's stored daily numbers for these accounts are refreshed after the page is sent, if they're stale.
  refreshMetaInsights((picked ? [picked] : accounts).map((a) => a.id));
  // The KPI cards and table columns: a preset, a saved view (RLS: the team's and the person's own) or unsaved changes.
  const metaView = await loadMetaView(subAccountId, bp);
  const { views, choice } = metaView;
  const canShareViews = ctx.level === "platform_admin" || ctx.permissions.includes("meta_ads.manage");

  return (
    <>
      <PageHeader title="Meta Ads" description={picked ? accountName(picked) : accounts.length > 1 ? `${accounts.length} ad accounts` : accountName(accounts[0]!)} actions={tabs} />
      <AccountFilter accounts={accounts.map((a) => ({ id: a.id, name: accountName(a) }))} selected={picked?.id ?? null} href={(account) => q({ account })} />
      <div className="mb-4">
        <AdsDatePicker selection={selection} />
      </div>
      <div className="mb-3">
        <BreakdownTabs level={bp.level} href={drillHref} />
      </div>
      {bp.level !== "creative" && bp.level !== "funnel" ? (
        <div className="mb-5">
          <MetaViews
            subAccountId={subAccountId}
            views={views}
            choice={choice}
            canShare={canShareViews}
            focus={bp.level ? "columns" : "cards"}
            custom={metaView.custom}
            stages={metaView.stages}
            preview={{ since: selection.since, until: selection.until, touch, adAccountIds: shown.map((a) => a.config.accountId) }}
          />
        </div>
      ) : null}
      {bp.level === "funnel" ? (
        <Suspense key={`funnel:${picked?.id ?? "all"}:${touch}:${JSON.stringify(selection)}:${JSON.stringify(bp)}`} fallback={<FunnelSkeleton />}>
          <MetaFunnelView subAccountId={subAccountId} adAccountIds={shown.map((a) => a.config.accountId)} matchedOnly={!!picked && accounts.length > 1} range={selection} touch={touch} params={bp} />
        </Suspense>
      ) : bp.level ? (
        <Suspense key={`${picked?.id ?? "all"}:${touch}:${JSON.stringify(selection)}:${JSON.stringify(bp)}:${choice.layout.columns.join()}`} fallback={<BreakdownSkeleton />}>
          <MetaBreakdownView subAccountId={subAccountId} adAccountIds={shown.map((a) => a.config.accountId)} range={selection} touch={touch} params={{ ...bp, level: bp.level }} href={drillHref} columns={choice.layout.columns} custom={metaView.custom} />
        </Suspense>
      ) : (
        <Suspense key={`${picked?.id ?? "all"}:${touch}:${JSON.stringify(selection)}:${choice.layout.cards.join()}`} fallback={<DashboardSkeleton />}>
          <AdsDashboard subAccountId={subAccountId} accounts={shown} selection={selection} audience={team ? "team" : "client"} timeZone={ctx.subAccount.timezone} touch={touch} cards={choice.layout.cards} viewName={choice.name} custom={metaView.custom} />
        </Suspense>
      )}
    </>
  );
}
