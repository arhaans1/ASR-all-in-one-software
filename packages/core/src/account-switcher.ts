/**
 * The account switcher at the top of the sidebar (docs/HIERARCHY.md "Account switcher"): search every client account
 * the person can open, the ones they opened last and the ones they pinned. Pins and recents live in the person's own
 * preferences (user_preferences, RLS: only their row), so they follow them to every device and to the MCP connector.
 */
import { sql } from "drizzle-orm";
import type { UserTx } from "@asr/db";
import { UserFacingError } from "./errors";
import { savePreferences } from "./preferences";
export { matchAccounts, type SwitcherAccount } from "./account-match";

/** Most pinned accounts a person keeps. */
export const ACCOUNT_PINS_MAX = 100;
/** Accounts remembered as opened last (the switcher shows three). */
export const RECENT_ACCOUNTS_MAX = 5;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ids = (v: unknown, max: number): string[] => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string" && UUID.test(x)))].slice(0, max) : []);

/** The pinned and recently opened client account ids saved in the person's preferences (newest first). */
export function switcherPrefs(prefs: Record<string, unknown>): { pins: string[]; recent: string[] } {
  return { pins: ids(prefs.accountPins, ACCOUNT_PINS_MAX), recent: ids(prefs.recentAccounts, RECENT_ACCOUNTS_MAX) };
}

/** The person's saved preferences and whether the client account is one they can open (RLS), in one query. */
async function prefsAndAccount(tx: UserTx, userId: string, subAccountId: string) {
  if (!UUID.test(subAccountId)) return { prefs: {}, found: false };
  const [row] = await tx.execute<{ prefs: Record<string, unknown> | null; found: boolean }>(sql`
    select (select u.prefs from public.user_preferences u where u.user_id = ${userId}) as prefs,
      exists (select 1 from public.sub_accounts s where s.id = ${subAccountId} and s.deleted_at is null) as found`);
  return { prefs: row?.prefs ?? {}, found: row?.found === true };
}

/** Pins or unpins a client account in the person's switcher. Returns the pinned ids, newest pin last. */
export async function setAccountPin(tx: UserTx, userId: string, subAccountId: string, pinned: boolean): Promise<string[]> {
  const { prefs, found } = await prefsAndAccount(tx, userId, subAccountId);
  const { pins } = switcherPrefs(prefs);
  if (!pinned) {
    const next = pins.filter((id) => id !== subAccountId);
    if (next.length !== pins.length) await savePreferences(tx, userId, { accountPins: next });
    return next;
  }
  if (!found) throw new UserFacingError("That client account wasn't found.");
  if (pins.includes(subAccountId)) return pins;
  if (pins.length >= ACCOUNT_PINS_MAX) throw new UserFacingError(`You can pin up to ${ACCOUNT_PINS_MAX} accounts. Unpin one first.`);
  const next = [...pins, subAccountId];
  await savePreferences(tx, userId, { accountPins: next });
  return next;
}

/** Remembers that the person opened a client account (for the switcher's Recent list). No write when it's already first. */
export async function recordRecentAccount(tx: UserTx, userId: string, subAccountId: string): Promise<string[]> {
  const { prefs, found } = await prefsAndAccount(tx, userId, subAccountId);
  const { recent } = switcherPrefs(prefs);
  if (!found || recent[0] === subAccountId) return recent;
  const next = [subAccountId, ...recent.filter((id) => id !== subAccountId)].slice(0, RECENT_ACCOUNTS_MAX);
  await savePreferences(tx, userId, { recentAccounts: next });
  return next;
}
