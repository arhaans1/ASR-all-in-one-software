import {
  clientGoogleAdsAccess,
  formatCustomerId,
  getAgencyGoogleAdsConnection,
  getClientGoogleAdsConnection,
  GOOGLE_ADS_CHANNELS,
  googleAdsChannel,
  googleAdsEnabled,
  googleAdsLevel,
  listGoogleAdsLinkedAccounts,
  MANAGED_GOOGLE_ADS_DENIED,
  selectionFrom,
} from "@asr/core";
import { MousePointerClick } from "lucide-react";
import { Suspense } from "react";
import { IntentLink as Link } from "@/components/intent-link";
import { PillTabs } from "@/components/pill-tabs";
import { AdsDatePicker } from "@/components/ads-funnel/controls";
import { cn, EmptyState, PageHeader } from "@/components/ui";
import { refreshGoogleAdsInsights } from "@/lib/google-ads";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { AccountFilter } from "../meta-ads/account-filter";
import { GoogleAdsDashboard, GoogleAdsSkeleton, type GoogleDrill } from "./dashboard";
import { GoogleAdsSettings } from "./settings";

export const metadata = { title: "Google Ads" };

const AGENCY_LEVELS = ["platform_admin", "agency_owner", "agency_staff"];
const pill = (on: boolean) => cn("rounded-full border px-3 py-1 text-xs font-medium", on ? "border-brand bg-brand-soft text-brand" : "border-line text-muted hover:text-ink");
const ID = /^[0-9]{1,30}$/;

type Search = { range?: string; since?: string; until?: string; tab?: string; connect?: string; msg?: string; accounts?: string; account?: string; channel?: string; level?: string; campaign?: string; adgroup?: string };

/**
 * Google Ads (docs/GOOGLE_ADS.md): Search, Display, Performance Max, Demand Gen and YouTube results from the stored daily
 * numbers, with the campaign → ad group → ad drill-down and a YouTube / Video view. Settings: link accounts (through the
 * agency's manager account, or the account's own Google sign-in).
 */
export default async function GoogleAdsPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<Search> }) {
  const { subAccountId } = await params;
  const sp = await searchParams;
  // Started while the access check runs (RLS applies).
  const load = startLoading(asUser((tx) => Promise.all([listGoogleAdsLinkedAccounts(tx, subAccountId), getClientGoogleAdsConnection(tx, subAccountId), clientGoogleAdsAccess(tx, subAccountId)])));
  const ctx = await requireModule(subAccountId, "google_ads");
  const [accounts, connection, access] = await load();
  const agencyMember = AGENCY_LEVELS.includes(ctx.level);
  const admin = access.allowed;
  const base = `/s/${subAccountId}/google-ads`;
  const linked = accounts.length > 0;
  const showSettings = admin && (sp.tab === "settings" || !linked);
  const waitForAgency = access.managed ? MANAGED_GOOGLE_ADS_DENIED : "Your agency will link your Google Ads account here.";

  const tabs = admin ? (
    <PillTabs
      label="Google Ads"
      tabs={[
        { href: base, label: "Dashboard", on: !showSettings },
        { href: `${base}?tab=settings`, label: "Settings", on: showSettings },
      ]}
    />
  ) : null;

  if (showSettings || !linked) {
    const agencyConnected = admin && agencyMember ? await asUser((tx) => getAgencyGoogleAdsConnection(tx, ctx.agency.id)).then((c) => !!c?.loginCustomerId).catch(() => false) : false;
    const notice =
      sp.connect === "ok"
        ? { tone: "success", text: `Connected with Google. It can see ${sp.accounts ?? "0"} Google Ads account(s); link the ones to show below.` }
        : sp.connect === "error"
          ? { tone: "danger", text: sp.msg ? sp.msg.slice(0, 200) : "Couldn't connect with Google. Try again." }
          : sp.connect === "cancelled"
            ? { tone: "warning", text: "Google sign-in was cancelled." }
            : null;
    return (
      <>
        <PageHeader title="Google Ads" description="Search, Display, Performance Max and YouTube results from Google Ads." actions={tabs} />
        {notice ? <p className={cn("mb-4 rounded-lg p-3 text-sm", notice.tone === "success" ? "bg-success/10 text-success" : notice.tone === "danger" ? "bg-danger/10 text-danger" : "bg-warning/10 text-warning")}>{notice.text}</p> : null}
        {admin ? (
          <GoogleAdsSettings subAccountId={subAccountId} connection={connection} accounts={accounts} agencyConnected={agencyConnected} agencyMember={agencyMember} enabled={googleAdsEnabled()} />
        ) : (
          <EmptyState icon={MousePointerClick} title="No Google Ads account linked yet">
            {waitForAgency}
          </EmptyState>
        )}
      </>
    );
  }

  const selection = selectionFrom(sp);
  const picked = accounts.find((a) => a.id === sp.account) ?? null;
  const shown = picked ? [picked] : accounts;
  const channel = googleAdsChannel(sp.channel);
  const level = googleAdsLevel(sp.level);
  const campaignId = sp.campaign && ID.test(sp.campaign) ? sp.campaign : null;
  const adGroupId = sp.adgroup != null && (sp.adgroup === "" || ID.test(sp.adgroup)) ? sp.adgroup : null;
  // An ad group list needs its campaign, and ads need their ad group: otherwise back to campaigns.
  const drill: GoogleDrill = level === "ad" && campaignId && adGroupId != null ? { level, campaignId, adGroupId } : level !== "campaign" && campaignId ? { level: "ad_group", campaignId, adGroupId: null } : { level: "campaign", campaignId: null, adGroupId: null };
  const q = (o: { account?: string | null; channel?: string; drill?: GoogleDrill }) => {
    const u = new URLSearchParams();
    if (selection.preset !== "custom") u.set("range", selection.preset);
    else u.set("since", selection.since), u.set("until", selection.until);
    const account = o.account === undefined ? picked?.id : o.account;
    if (account) u.set("account", account);
    const ch = o.channel ?? channel;
    if (ch !== "all") u.set("channel", ch);
    // Another account or campaign type starts the drill-down over.
    const d = o.drill ?? (o.account === undefined && o.channel === undefined ? drill : null);
    if (d && d.level !== "campaign") {
      u.set("level", d.level);
      if (d.campaignId) u.set("campaign", d.campaignId);
      if (d.level === "ad" && d.adGroupId != null) u.set("adgroup", d.adGroupId);
    }
    return `${base}?${u.toString()}`;
  };
  // Google's stored numbers for these accounts are refreshed after the page is sent, if they're stale.
  refreshGoogleAdsInsights(shown.map((a) => a.id));
  const name = (a: (typeof accounts)[number]) => a.accountName ?? formatCustomerId(a.customerId);

  return (
    <>
      <PageHeader title="Google Ads" description={picked ? name(picked) : accounts.length > 1 ? `${accounts.length} Google Ads accounts` : name(accounts[0]!)} actions={tabs} />
      <AccountFilter accounts={accounts.map((a) => ({ id: a.id, name: name(a) }))} selected={picked?.id ?? null} href={(account) => q({ account })} />
      <div className="mb-4">
        <AdsDatePicker selection={selection} />
      </div>
      <nav className="mb-5 flex flex-wrap gap-1.5" aria-label="Campaign type">
        {GOOGLE_ADS_CHANNELS.map((c) => (
          <Link key={c.id} href={q({ channel: c.id })} aria-current={channel === c.id ? "page" : undefined} className={pill(channel === c.id)}>
            {c.label}
          </Link>
        ))}
      </nav>
      <Suspense key={`${picked?.id ?? "all"}:${channel}:${JSON.stringify(selection)}:${JSON.stringify(drill)}`} fallback={<GoogleAdsSkeleton />}>
        <GoogleAdsDashboard
          subAccountId={subAccountId}
          customerIds={shown.map((a) => a.customerId)}
          range={selection}
          channel={channel}
          drill={drill}
          href={(d) => q({ drill: d })}
          timeZone={ctx.subAccount.timezone}
        />
      </Suspense>
    </>
  );
}
