import {
  canManage,
  clientMetaAccess,
  configFromAccount,
  getMetaLink,
  listMetaAdAccounts,
  listMetaLaunches,
  MANAGED_META_DENIED,
  metaAdsLoginEnabled,
  metaConnectionStatus,
  PRESETS,
  selectionFrom,
} from "@asr/core";
import { Megaphone, Plus, Target } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { Suspense } from "react";
import { Badge, ButtonLink, cn, EmptyState, PageHeader, table } from "@/components/ui";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { zoneTime } from "@/lib/zone-time";
import { LAUNCH_STATUS } from "./launch/status";
import { AccountFilter } from "./account-filter";
import { AdsDashboard, DashboardSkeleton } from "./dashboard";
import { MetaSettings } from "./settings";
import { PillTabs } from "@/components/pill-tabs";

export const metadata = { title: "Meta Ads" };

const AGENCY_LEVELS = ["platform_admin", "agency_owner", "agency_staff"];

export default async function MetaAdsPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ range?: string; since?: string; until?: string; tab?: string; connect?: string; msg?: string; accounts?: string; account?: string }> }) {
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
  const q = (o: { range?: string; account?: string | null }) => {
    const u = new URLSearchParams();
    const range = o.range ?? (selection.preset !== "custom" ? selection.preset : null);
    if (range) u.set("range", range);
    else u.set("since", selection.since), u.set("until", selection.until);
    const account = o.account === undefined ? picked?.id : o.account;
    if (account) u.set("account", account);
    return `${base}?${u.toString()}`;
  };

  return (
    <>
      <PageHeader title="Meta Ads" description={picked ? accountName(picked) : accounts.length > 1 ? `${accounts.length} ad accounts` : accountName(accounts[0]!)} actions={tabs} />
      <AccountFilter accounts={accounts.map((a) => ({ id: a.id, name: accountName(a) }))} selected={picked?.id ?? null} href={(account) => q({ account })} />
      <nav className="mb-5 flex flex-wrap gap-1.5" aria-label="Date range">
        {PRESETS.map((p) => (
          <Link key={p.id} href={q({ range: p.id })} aria-current={selection.preset === p.id ? "page" : undefined} className={cn("rounded-full border px-3 py-1 text-xs font-medium", selection.preset === p.id ? "border-brand bg-brand-soft text-brand" : "border-line text-muted hover:text-ink")}>
            {p.label}
          </Link>
        ))}
      </nav>
      <Suspense key={`${picked?.id ?? "all"}:${JSON.stringify(selection)}`} fallback={<DashboardSkeleton />}>
        <AdsDashboard subAccountId={subAccountId} accounts={shown} selection={selection} audience={team ? "team" : "client"} timeZone={ctx.subAccount.timezone} />
      </Suspense>
    </>
  );
}
