/**
 * A person's Dashboard numbers, kept for a moment on this server instance (docs/REPORTING.md "Dashboard", "Speed"), so
 * going back to the Dashboard or switching tabs doesn't read everything again. Only what was read as that person (RLS) is
 * kept, under a key with the person, the account and everything that decides what they see; the caller checks their access
 * on every visit before asking here, so someone who lost it gets nothing. An action done in the account forgets its entries.
 */
const DEFAULT_TTL_S = 30;
const MAX_ENTRIES = 500;

type Entry = { value: unknown; expires: number };
const accounts = new Map<string, Map<string, Entry>>();
/** Goes up when anything is forgotten: a load that began before then may be out of date, so it isn't kept. */
let generation = 0;
let size = 0;

/** DASHBOARD_CACHE_SECONDS (0-60) changes how long; 0 turns it off. */
function ttl(env: string | undefined = process.env.DASHBOARD_CACHE_SECONDS): number {
  const n = Number.parseInt(env ?? "", 10);
  return (Number.isFinite(n) && n >= 0 && n <= 60 ? n : DEFAULT_TTL_S) * 1000;
}

export async function rememberDashboard<T>(subAccountId: string, key: readonly unknown[], load: () => Promise<T>): Promise<T> {
  const ms = ttl();
  if (!ms) return load();
  const account = subAccountId.toLowerCase();
  const k = JSON.stringify(key);
  const hit = accounts.get(account)?.get(k);
  if (hit && hit.expires > Date.now()) return hit.value as T;
  const began = generation;
  const value = await load();
  if (began === generation) {
    if (size >= MAX_ENTRIES) {
      accounts.clear();
      size = 0;
    }
    const entries = accounts.get(account) ?? new Map<string, Entry>();
    if (!entries.has(k)) size++;
    entries.set(k, { value, expires: Date.now() + ms });
    accounts.set(account, entries);
  }
  return value;
}

/** Forgets everyone's entries for the account an address is about (/s/<account>/…); other addresses change nothing. */
export function forgetDashboards(path: string | null): void {
  const account = /^\/s\/([0-9a-f-]{36})(?:[/?]|$)/i.exec(path ?? "")?.[1]?.toLowerCase();
  if (!account) return;
  generation++;
  size -= accounts.get(account)?.size ?? 0;
  accounts.delete(account);
}
