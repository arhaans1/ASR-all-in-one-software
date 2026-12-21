import "server-only";
import { googleAdsCrm, googleAdsFunnel, googleAdsTotals, listGoogleAdsLinkedAccounts, runGoogleAdsInsightsSync, type AttributionModel } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { after } from "next/server";
import { asUser } from "@/lib/session";

/**
 * Stale-while-revalidate (docs/GOOGLE_ADS.md "Daily insights"): once the page is sent, Google's daily numbers for these
 * linked accounts are refreshed if they're older than 15 minutes. `accountIds` must come from the person's own read of
 * the linked accounts (RLS); the sync itself writes with the service role, like the jobs tick (CLAUDE.md).
 */
export function refreshGoogleAdsInsights(accountIds: string[]) {
  if (!accountIds.length) return;
  after(() =>
    runGoogleAdsInsightsSync((fn) => withService(getDatabase(), fn), { accountIds, limit: 3, minAgeMinutes: 15, deadline: Date.now() + 25_000 })
      .then(() => undefined)
      .catch((error) => console.error("google ads insights refresh failed", error instanceof Error ? error.message : "error")),
  );
}

/**
 * Google's part of Reporting → Ads to revenue (docs/GOOGLE_ADS.md "Ads to revenue"), read as the person (RLS): Google and
 * YouTube spend per currency, and the leads, bookings and sales whose ad touch was Google's, in the orders' currency.
 */
export async function loadGoogleAdsFunnel(subAccountId: string, range: { since: string; until: string }, touch: AttributionModel, currency: string) {
  const [crm, totals, accounts] = await asUser((tx) =>
    Promise.all([googleAdsCrm(tx, subAccountId, range, touch, currency), googleAdsTotals(tx, subAccountId, range), listGoogleAdsLinkedAccounts(tx, subAccountId).catch(() => [])]),
  );
  return { funnel: googleAdsFunnel(crm, totals.groups), syncedAt: totals.syncedAt, syncErrors: totals.errors.map((e) => e.error), accountIds: accounts.map((a) => a.id), linked: accounts.length > 0 };
}
