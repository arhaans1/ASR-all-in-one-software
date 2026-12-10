/**
 * Composio (free tier): connects a person's own Zoom or Google Calendar through Composio's managed
 * apps, so people never make a Composio account and we never hold those tokens (Composio does).
 * Off until COMPOSIO_API_KEY is set. Used by zoom.ts and calendar-sync.ts (Google Calendar while
 * ASR's own Google OAuth app waits for Google's verification).
 */
import { UserFacingError } from "./errors";

export type Fetch = typeof fetch;
const BASE = "https://backend.composio.dev";

/** The id we give Composio for one of our users. */
export const composioUserId = (userId: string) => `asr-${userId}`;

/**
 * A Composio call that failed. `kind` says why, so the page can tell people something useful and logs name the fix:
 * "key" (COMPOSIO_API_KEY rejected: it must be a project API key from the Composio dashboard), "config" (the
 * toolkit's auth config is missing or turned off), or "other".
 */
export class ComposioError extends Error {
  constructor(
    message: string,
    readonly status = 0,
    readonly kind: "key" | "config" | "other" = "other",
  ) {
    super(message);
  }
}

export async function composio<T>(method: "GET" | "POST" | "DELETE", path: string, body: unknown, f: Fetch, off = "This connection isn't switched on yet."): Promise<T> {
  const key = process.env.COMPOSIO_API_KEY;
  if (!key) throw new UserFacingError(off);
  const res = await f(`${BASE}${path}`, {
    method,
    headers: { "x-api-key": key, "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    // not JSON
  }
  if (!res.ok) {
    const msg = (json as { error?: { message?: string }; message?: string } | null)?.error?.message ?? (json as { message?: string } | null)?.message ?? `HTTP ${res.status}`;
    const kind = res.status === 401 || res.status === 403 || /api key/i.test(String(msg)) ? "key" : /auth[_ ]?config/i.test(String(msg)) ? "config" : "other";
    throw new ComposioError(`Composio: ${String(msg).slice(0, 200)}`, res.status, kind);
  }
  return json as T;
}

const authConfigs = new Map<string, string>();
/**
 * The Composio-managed auth config for a toolkit (from `envId`, found, or created once). Only an ENABLED one is
 * used: a turned-off config makes every "Connect" fail.
 */
export async function managedAuthConfigId(toolkit: string, envId: string | undefined, f: Fetch, off?: string): Promise<string> {
  if (envId) return envId;
  const cached = authConfigs.get(toolkit);
  if (cached) return cached;
  const list = await composio<{ items?: { id: string; status?: string; is_composio_managed?: boolean }[] }>(
    "GET",
    `/api/v3.1/auth_configs?toolkit_slug=${encodeURIComponent(toolkit)}&is_composio_managed=true`,
    undefined,
    f,
    off,
  );
  const id =
    list.items?.find((c) => (c.status ?? "ENABLED").toUpperCase() === "ENABLED" && c.is_composio_managed !== false)?.id ??
    (await composio<{ auth_config: { id: string } }>("POST", "/api/v3.1/auth_configs", { toolkit: { slug: toolkit }, auth_config: { type: "use_composio_managed_auth" } }, f, off)).auth_config.id;
  authConfigs.set(toolkit, id);
  return id;
}

export const resetComposioAuthConfigCache = () => authConfigs.clear();

/** Why a "Connect" failed, for the page's message: "setup" (fix on our side) or "retry". */
export function composioFailureReason(error: unknown): "setup" | "retry" {
  return error instanceof ComposioError && (error.kind === "key" || error.kind === "config") ? "setup" : "retry";
}

/** Starts connecting a toolkit for one of our users: Composio's link to the provider's approval page. */
export async function composioLink(authConfigId: string, userId: string, callbackUrl: string, f: Fetch, off?: string) {
  const link = await composio<{ redirect_url: string; connected_account_id: string }>(
    "POST",
    "/api/v3.1/connected_accounts/link",
    { auth_config_id: authConfigId, user_id: composioUserId(userId), callback_url: callbackUrl },
    f,
    off,
  );
  if (!link.redirect_url?.startsWith("https://") || !link.connected_account_id) throw new UserFacingError("Couldn't start connecting. Please try again.");
  return link;
}

/** A connected account's state: "active", "pending", or "failed" (also when it belongs to someone else). */
export async function composioAccountState(accountId: string, userId: string, f: Fetch): Promise<"active" | "pending" | "failed"> {
  const acc = await composio<{ status: string; user_id: string }>("GET", `/api/v3.1/connected_accounts/${encodeURIComponent(accountId)}`, undefined, f);
  if (acc.user_id !== composioUserId(userId)) return "failed"; // never accept someone else's connection
  if (acc.status === "ACTIVE") return "active";
  return acc.status === "INITIATED" || acc.status === "INITIALIZING" ? "pending" : "failed";
}

export async function deleteComposioAccount(accountId: string, f: Fetch) {
  await composio("DELETE", `/api/v3.1/connected_accounts/${encodeURIComponent(accountId)}`, undefined, f).catch((e) => console.error("disconnect at Composio failed", e instanceof Error ? e.message : e));
}

/**
 * A raw call to the provider's own API through a connected account (Composio adds the credentials). Returns the
 * provider's HTTP status and body; only Composio's own failures throw.
 */
export async function composioProxy(
  account: { accountId: string; composioUserId: string },
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  endpoint: string,
  body: unknown,
  f: Fetch,
): Promise<{ status: number; data: unknown }> {
  const res = await composio<{ status?: number; data?: unknown }>(
    "POST",
    "/api/v3.1/tools/execute/proxy",
    { endpoint, method, connected_account_id: account.accountId, user_id: account.composioUserId, ...(body === undefined ? {} : { body }) },
    f,
  );
  return { status: typeof res?.status === "number" ? res.status : 200, data: res?.data ?? null };
}
