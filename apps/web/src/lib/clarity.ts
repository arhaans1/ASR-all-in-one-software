import "server-only";
import { syncClarityAccount, type ClarityRefresh } from "@asr/core";
import { getDatabase, withService, type UserTx } from "@asr/db";
import { after } from "next/server";

const run = <T,>(fn: (tx: UserTx) => Promise<T>) => withService(getDatabase(), fn);

/**
 * Microsoft Clarity's daily read for one client account (docs/CLARITY.md "Daily snapshots"), once the page is sent, when
 * its numbers are a day old. `subAccountId` must come from the person's own read of the settings (RLS); the call itself
 * is claimed and written by the service role (app.clarity_sync_claim allows it at most once a day this way).
 */
export function refreshClarityDaily(subAccountId: string) {
  after(() =>
    syncClarityAccount(run, subAccountId)
      .then(() => undefined)
      .catch((error) => console.error("clarity refresh failed", error instanceof Error ? error.message : "error")),
  );
}

/** A person's "Refresh" / "Test & sync now", after their own read of the settings: one call, within the cap and cooldown. */
export function refreshClarityNow(subAccountId: string): Promise<ClarityRefresh> {
  return syncClarityAccount(run, subAccountId, { manual: true });
}

/** What to tell the person after a refresh. `ok` is false for anything but fresh numbers. */
export function clarityRefreshMessage(r: ClarityRefresh): { ok: boolean; message: string } {
  const mins = (s: number) => Math.max(1, Math.ceil(s / 60));
  switch (r.status) {
    case "ok":
      return { ok: true, message: "Connected. Clarity's numbers for the last 24 hours are in." };
    case "cooldown":
      return { ok: false, message: `Refreshed less than an hour ago. Try again in ${mins(r.waitSeconds)} min (Clarity allows only 10 requests a day).` };
    case "quota":
      return { ok: false, message: `Today's Clarity requests are used up (Clarity allows 10 a day per project). Try again in ${Math.ceil(r.waitSeconds / 3600)} h, after midnight UTC.` };
    case "error":
      return { ok: false, message: r.message };
    default:
      return { ok: false, message: "Add your Clarity API token (and keep the project turned on) to read its numbers." };
  }
}
