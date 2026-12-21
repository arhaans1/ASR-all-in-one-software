import "server-only";
import { runGaSync } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { after } from "next/server";

/**
 * Stale-while-revalidate for GA4 (docs/GOOGLE_ANALYTICS.md "Daily snapshots"): once the page is sent, these client
 * accounts' linked properties are refreshed if their numbers are older than 15 minutes. `subAccountIds` must come from the
 * person's own read of the link (RLS); the sync itself writes with the service role, like the jobs tick (CLAUDE.md).
 */
export function refreshGaSync(subAccountIds: string[]) {
  if (!subAccountIds.length) return;
  after(() =>
    runGaSync((fn) => withService(getDatabase(), fn), { subAccountIds, limit: 3, minAgeMinutes: 15, deadline: Date.now() + 25_000 })
      .then(() => undefined)
      .catch((error) => console.error("ga refresh failed", error instanceof Error ? error.message : "error")),
  );
}
