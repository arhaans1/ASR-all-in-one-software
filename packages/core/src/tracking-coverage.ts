import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { accountTimeZone } from "./community-events";
import { META_SOURCE } from "./tracking-fields";

/**
 * Tracking coverage (tracking audit P2; MCP `get_tracking_coverage`): of the contacts added each day, how many carry the
 * campaign, ad set and ad (names and ids), Meta's click and browser cookies (fbc, fbp), an email and a phone, so gaps show
 * before (and while) ads run. Days are in the client account's time zone; read as the person (RLS).
 */
export type TrackingCoverageCounts = {
  leads: number;
  fromMeta: number;
  campaign: number;
  adset: number;
  ad: number;
  campaignId: number;
  adsetId: number;
  adId: number;
  placement: number;
  fbc: number;
  fbp: number;
  email: number;
  phone: number;
};
export type TrackingCoverageDay = TrackingCoverageCounts & { day: string };
export type TrackingCoverage = { timeZone: string; days: TrackingCoverageDay[]; totals: TrackingCoverageCounts };

const COUNT_KEYS = ["leads", "fromMeta", "campaign", "adset", "ad", "campaignId", "adsetId", "adId", "placement", "fbc", "fbp", "email", "phone"] as const;

export async function trackingCoverage(tx: UserTx, subAccountId: string, days = 14): Promise<TrackingCoverage> {
  const span = Math.max(1, Math.min(90, Math.floor(days)));
  const tz = await accountTimeZone(tx, subAccountId);
  const meta = META_SOURCE.source;
  const has = (k: string) => sql`coalesce(c.custom_fields ->> ${k}, '') <> ''`;
  const rows = await tx.execute<Record<string, number | string>>(sql`
    select to_char((c.created_at at time zone ${tz})::date, 'YYYY-MM-DD') as day,
      count(*)::int as "leads",
      count(*) filter (where coalesce(c.custom_fields ->> 'utm_source', '') ~* ${meta} or coalesce(c.custom_fields ->> 'first_utm_source', '') ~* ${meta}
        or coalesce(c.custom_fields ->> 'site_source_name', '') ~* '^(fb|ig|msg|an)$')::int as "fromMeta",
      count(*) filter (where ${has("utm_campaign")})::int as "campaign",
      count(*) filter (where ${has("utm_adset")})::int as "adset",
      count(*) filter (where ${has("utm_ad")})::int as "ad",
      count(*) filter (where ${has("utm_campaign_id")} or ${has("utm_id")})::int as "campaignId",
      count(*) filter (where ${has("utm_adset_id")})::int as "adsetId",
      count(*) filter (where ${has("utm_ad_id")})::int as "adId",
      count(*) filter (where ${has("placement")})::int as "placement",
      count(*) filter (where ${has("fbc")})::int as "fbc",
      count(*) filter (where ${has("fbp")})::int as "fbp",
      count(*) filter (where coalesce(c.email, '') <> '')::int as "email",
      count(*) filter (where coalesce(c.phone, '') <> '')::int as "phone"
    from public.contacts c
    where c.sub_account_id = ${subAccountId}::uuid
      and c.created_at >= (date_trunc('day', now() at time zone ${tz}) - make_interval(days => ${span - 1})) at time zone ${tz}
      and c.team_user_id is null and c.wa_group_jid is null
    group by 1
    order by 1 desc`);
  const list: TrackingCoverageDay[] = rows.map((r) => {
    const d = { day: String(r.day) } as TrackingCoverageDay;
    for (const k of COUNT_KEYS) d[k] = Number(r[k] ?? 0);
    return d;
  });
  const totals = Object.fromEntries(COUNT_KEYS.map((k) => [k, list.reduce((n, d) => n + d[k], 0)])) as TrackingCoverageCounts;
  return { timeZone: tz, days: list, totals };
}
