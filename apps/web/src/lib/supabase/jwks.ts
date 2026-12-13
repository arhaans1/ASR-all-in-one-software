import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseEnv } from "./env";

type Auth = SupabaseClient["auth"];
type Keys = NonNullable<NonNullable<Parameters<Auth["getClaims"]>[1]>["keys"]>;

/** Same lifetime as Supabase's own cache (auth-js JWKS_TTL). */
const FRESH_MS = 10 * 60_000;

/**
 * The public keys that sign Supabase access tokens (`/auth/v1/.well-known/jwks.json`), kept per server instance.
 *
 * Supabase's client keeps them too, but when its copy is 10 minutes old the next request waits for a new one (~350 ms
 * from the server; hundreds of requests a day). Here an old copy is still used while a new one is fetched in the
 * background. A fresh instance starts from the copy fetched at build time (`SUPABASE_JWKS_BUILT`, next.config.ts) or
 * `SUPABASE_JWKS` (the same public JSON, if set), so not even its first request waits; that copy is replaced by a fresh
 * one in the background.
 *
 * A token signed with a key that isn't in the copy (a key just rotated in) still verifies: Supabase's client then
 * fetches the keys itself.
 */
let cache: { keys: Keys; at: number } | null = fromEnv();
let inflight: Promise<void> | null = null;

function fromEnv(): { keys: Keys; at: number } | null {
  // Written out in full: Next builds SUPABASE_JWKS_BUILT in by replacing this exact expression.
  const raw = process.env.SUPABASE_JWKS || process.env.SUPABASE_JWKS_BUILT;
  if (!raw) return null;
  try {
    const keys = (JSON.parse(raw) as { keys?: unknown }).keys;
    return Array.isArray(keys) && keys.length ? { keys: keys as Keys, at: 0 } : null;
  } catch {
    return null;
  }
}

function refresh(): Promise<void> {
  inflight ??= (async () => {
    try {
      const { url, key } = supabaseEnv();
      const res = await fetch(`${url}/auth/v1/.well-known/jwks.json`, { headers: { apikey: key }, cache: "no-store", signal: AbortSignal.timeout(5_000) });
      if (!res.ok) return;
      const keys = ((await res.json()) as { keys?: unknown }).keys;
      if (Array.isArray(keys) && keys.length) cache = { keys: keys as Keys, at: Date.now() };
    } catch {
      // Keep the copy we have; Supabase's client fetches the keys itself if a token's key isn't in it.
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

async function signingKeys(): Promise<Keys | undefined> {
  if (!cache) await refresh();
  else if (Date.now() - cache.at > FRESH_MS) void refresh();
  return cache?.keys;
}

/** `auth.getClaims()` (verifies the session's access token, refreshing the session first if it expired) with the kept keys. */
export async function getClaimsFast(auth: Auth) {
  const keys = await signingKeys();
  return auth.getClaims(undefined, keys ? { keys } : undefined);
}

/** For tests. */
export function resetSigningKeys(keys: Keys | null = null, at = Date.now()) {
  cache = keys ? { keys, at } : fromEnv();
  inflight = null;
}
