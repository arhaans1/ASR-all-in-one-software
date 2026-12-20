import "server-only";
import { adsFunnel, adsFunnelCrm, metaInsightsTotals, runMetaInsightsSync, type AttributionModel, type MetaSpendGroup } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { after } from "next/server";
import { asUser } from "@/lib/session";

/**
 * The unified strip's numbers for a client account (docs/META_ADS.md "Ads to revenue"), read as the person (RLS): the
 * app's leads, appointments and sales, and Meta's stored daily spend. `live` (the Meta Ads dashboard, which has just
 * read Meta) replaces the stored spend per currency; `adAccountIds` (act_…) narrows the stored numbers.
 */
export async function loadAdsFunnel(subAccountId: string, range: { since: string; until: string }, touch: AttributionModel, opts: { adAccountIds?: string[]; live?: { currency: string; spend: number }[]; stages?: boolean } = {}) {
  const [crm, stored] = await asUser((tx) => Promise.all([adsFunnelCrm(tx, subAccountId, range, touch, { stages: opts.stages }), metaInsightsTotals(tx, subAccountId, range, opts.adAccountIds)]));
  const live = opts.live?.filter((g) => g.spend > 0) ?? [];
  const groups: MetaSpendGroup[] = live.length
    ? live.map((l) => {
        const currency = l.currency.toUpperCase();
        const s = stored.groups.find((g) => g.currency.toUpperCase() === currency);
        return { currency, impressions: 0, clicks: 0, linkClicks: 0, metaLeads: 0, metaPurchases: 0, metaPurchaseValue: 0, ...s, spend: l.spend };
      })
    : stored.groups;
  return { funnel: adsFunnel(crm, groups), syncedAt: stored.syncedAt, live: live.length > 0, syncErrors: stored.errors.map((e) => e.error) };
}

/**
 * Stale-while-revalidate: once the page is sent, Meta's daily numbers for these linked ad accounts are refreshed if
 * they're older than 15 minutes. `accountIds` must come from the person's own read of the accounts (RLS); the sync
 * itself writes with the service role, like the jobs tick (CLAUDE.md).
 */
export function refreshMetaInsights(accountIds: string[]) {
  if (!accountIds.length) return;
  after(() =>
    runMetaInsightsSync((fn) => withService(getDatabase(), fn), { accountIds, limit: 3, minAgeMinutes: 15, deadline: Date.now() + 25_000 })
      .then(() => undefined)
      .catch((error) => console.error("meta insights refresh failed", error instanceof Error ? error.message : "error")),
  );
}
