import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { decryptSecret, encryptSecret } from "./ai";
import { applyWhatsAppEvents, saveMessagingChannel, type ChannelRow } from "./conversations";
import { UserFacingError } from "./errors";
import { ChannelError, parseWhatsAppWebhook, verifyMetaSignature, verifyWhatsApp } from "./messaging-providers";
import { graphVersion } from "./meta-capi";

/**
 * WhatsApp Cloud API onboarding (docs/WHATSAPP.md).
 *
 * Two routes to the same channel (messaging_channels kind "whatsapp"):
 * - Manual: the client makes their own Meta app and pastes the phone number ID, a system user token and the
 *   app secret. `whatsappSetupChecks` shows which of the guide's steps are done.
 * - Embedded Signup (behind WHATSAPP_EMBEDDED_SIGNUP_ENABLED): the client clicks "Connect with Facebook" and
 *   picks or creates their business, WhatsApp Business Account and number in Meta's own window. The number is
 *   connected to ASR's one Meta app; its events come to the app-level webhook /api/channels/whatsapp and are
 *   routed to the channel by phone number id (template reviews by WhatsApp Business Account id).
 *
 * Tokens are never logged or returned: Meta's errors are reduced to their message.
 */

type Fetch = typeof fetch;
type Scope = { agencyId: string; subAccountId: string; userId: string };

const graph = () => `https://graph.facebook.com/${graphVersion()}`;
const on = (v: string | undefined) => v === "1" || v === "true";

export type EmbeddedSignupConfig = { appId: string; configId: string; graphVersion: string };

/** The Embedded Signup settings when the flag and ASR's Meta app are set up; null hides the button. */
export function embeddedSignupConfig(env: Record<string, string | undefined> = process.env): EmbeddedSignupConfig | null {
  if (!on(env.WHATSAPP_EMBEDDED_SIGNUP_ENABLED)) return null;
  const appId = env.META_APP_ID ?? "";
  const configId = env.META_ES_CONFIG_ID ?? "";
  if (!/^\d{5,25}$/.test(appId) || !/^\d{5,25}$/.test(configId) || !env.META_APP_SECRET) return null;
  return { appId, configId, graphVersion: graphVersion(env) };
}

/** Meta's one-time check of the app-level webhook (verify token META_WEBHOOK_VERIFY_TOKEN). */
export function whatsappAppChallenge(mode: string | null, token: string | null, env: Record<string, string | undefined> = process.env): boolean {
  const expected = env.META_WEBHOOK_VERIFY_TOKEN ?? "";
  if (mode !== "subscribe" || !token || expected.length < 8 || token.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(token), Buffer.from(expected));
}

async function metaJson<T>(res: Response): Promise<T & { error?: { message?: string; error_user_msg?: string; code?: number } }> {
  return (await res.json().catch(() => ({}))) as T & { error?: { message?: string; error_user_msg?: string; code?: number } };
}

const metaMessage = (json: { error?: { message?: string; error_user_msg?: string } }, status: number) =>
  (json.error?.error_user_msg ?? json.error?.message ?? `Meta returned ${status}`).replace(/EAA[A-Za-z0-9]{10,}/g, "[token]").slice(0, 300);

// ── Embedded Signup ─────────────────────────────────────────────────────────────────────

export const embeddedSignupInput = z.object({
  code: z.string().trim().min(10, "Meta didn't return a sign-in code. Try again.").max(2000),
  wabaId: z.string().trim().regex(/^\d{5,30}$/, "Meta didn't return the WhatsApp Business Account. Try again."),
  phoneNumberId: z.string().trim().regex(/^\d{5,30}$/, "Meta didn't return the phone number. Try again, and pick a number in the last step."),
  /** The number keeps working in the WhatsApp Business app too (coexistence): it's already registered. */
  coexistence: z.boolean().default(false),
  /** The number's two-step verification PIN, if it already has one; otherwise a new one is set. */
  pin: z.union([z.literal(""), z.string().trim().regex(/^\d{6}$/, "The PIN is 6 digits")]).optional(),
});

/** Swaps Embedded Signup's code for a business token (server side, with ASR's app secret). */
export async function exchangeEmbeddedCode(code: string, cfg: EmbeddedSignupConfig, f: Fetch = fetch, secret = process.env.META_APP_SECRET ?? ""): Promise<string> {
  const q = new URLSearchParams({ client_id: cfg.appId, client_secret: secret, code });
  const res = await f(`${graph()}/oauth/access_token?${q}`, { signal: AbortSignal.timeout(15_000) });
  const json = await metaJson<{ access_token?: string }>(res);
  if (!res.ok || !json.access_token) throw new ChannelError(metaMessage(json, res.status));
  return json.access_token;
}

/**
 * Finishes Embedded Signup for a sub-account (as the signed-in admin): swaps the code for a token,
 * subscribes ASR's app to the WhatsApp Business Account (so its webhooks come to us), registers the
 * number for the Cloud API (not for coexistence numbers, which stay on the app), checks it and saves
 * the channel with the token encrypted. `numberTaken` says whether another account already uses it.
 */
export async function completeEmbeddedSignup(
  tx: UserTx,
  scope: Scope,
  input: z.input<typeof embeddedSignupInput>,
  deps: { numberTaken: (phoneNumberId: string) => Promise<boolean>; fetch?: Fetch; env?: Record<string, string | undefined> },
): Promise<{ address: string }> {
  const env = deps.env ?? process.env;
  const cfg = embeddedSignupConfig(env);
  if (!cfg) throw new UserFacingError("Connecting with Facebook isn't switched on for this app yet. Use the manual setup.");
  const d = embeddedSignupInput.parse(input);
  if (await deps.numberTaken(d.phoneNumberId)) throw new UserFacingError("This WhatsApp number is already connected to another account here. Disconnect it there first.");
  const f = deps.fetch ?? fetch;
  const step = async <T>(what: string, run: () => Promise<T>): Promise<T> => {
    try {
      return await run();
    } catch (error) {
      if (error instanceof ChannelError) throw new UserFacingError(`${what}: ${error.message}`);
      if (error instanceof UserFacingError) throw error;
      throw new UserFacingError("Couldn't reach Meta. Try again in a minute.");
    }
  };
  const token = await step("Meta didn't accept the sign-in", () => exchangeEmbeddedCode(d.code, cfg, f, env.META_APP_SECRET ?? ""));
  await step("Couldn't subscribe to the WhatsApp Business Account", async () => {
    const res = await f(`${graph()}/${d.wabaId}/subscribed_apps`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) });
    const json = await metaJson<{ success?: boolean }>(res);
    if (!res.ok || !json.success) throw new ChannelError(metaMessage(json, res.status));
  });
  const pin = d.pin || String(randomInt(0, 1_000_000)).padStart(6, "0");
  if (!d.coexistence) {
    await step("Couldn't register the number with WhatsApp", async () => {
      const res = await f(`${graph()}/${d.phoneNumberId}/register`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ messaging_product: "whatsapp", pin }),
        signal: AbortSignal.timeout(20_000),
      });
      const json = await metaJson<{ success?: boolean }>(res);
      if (!res.ok || !json.success) throw new ChannelError(metaMessage(json, res.status));
    });
  }
  const address = await step("WhatsApp rejected the number", () => verifyWhatsApp(d.phoneNumberId, token, f));
  await saveMessagingChannel(tx, scope, "whatsapp", {
    address,
    displayName: null,
    settings: { phoneNumberId: d.phoneNumberId, wabaId: d.wabaId, mode: "embedded", coexistence: d.coexistence, connectedAt: new Date().toISOString() },
    encryptedSecret: encryptSecret(JSON.stringify({ accessToken: token, ...(d.coexistence ? {} : { pin }) })),
    verifyToken: null,
  });
  return { address };
}

/** Whether a number connected with Embedded Signup belongs to another sub-account (run withService). */
export async function embeddedNumberTaken(serviceTx: UserTx, subAccountId: string, phoneNumberId: string): Promise<boolean> {
  const rows = await serviceTx.execute<{ sub_account_id: string }>(sql`select sub_account_id from app.whatsapp_embedded_channels(${phoneNumberId}, null)`);
  return rows.some((r) => r.sub_account_id !== subAccountId);
}

/**
 * Before an Embedded Signup number is disconnected: stops ASR's app receiving that WhatsApp Business
 * Account's webhooks (run withService, after the admin check). Best effort; never throws. The number
 * itself stays registered with WhatsApp, so the client can connect it elsewhere.
 */
export async function releaseEmbeddedChannel(serviceTx: UserTx, subAccountId: string, f: Fetch = fetch): Promise<void> {
  try {
    const [ch] = await serviceTx.execute<ChannelRow>(sql`select * from app.get_messaging_channel(null, ${subAccountId}::uuid, 'whatsapp')`);
    if (!ch || ch.settings.mode !== "embedded" || !ch.settings.wabaId) return;
    // Other accounts here may use other numbers of the same business account: keep the subscription then.
    const shared = await serviceTx.execute<{ id: string }>(sql`select id from app.whatsapp_embedded_channels(null, ${String(ch.settings.wabaId)})`);
    if (shared.some((r) => r.id !== ch.id)) return;
    const { accessToken } = JSON.parse(decryptSecret(ch.encrypted_secret)) as { accessToken: string };
    await f(`${graph()}/${String(ch.settings.wabaId)}/subscribed_apps`, { method: "DELETE", headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(10_000) });
  } catch (error) {
    console.error("whatsapp unsubscribe failed", (error as Error).message);
  }
}

/**
 * The app-level webhook (/api/channels/whatsapp) for numbers connected with Embedded Signup: checks
 * Meta's signature with ASR's app secret, then hands each change to the channel it's for. False when the
 * signature doesn't check out.
 */
export async function handleWhatsAppAppWebhook(serviceTx: UserTx, rawBody: string, signature: string | null, env: Record<string, string | undefined> = process.env): Promise<boolean> {
  const secret = env.META_APP_SECRET;
  if (!secret) return false;
  try {
    verifyMetaSignature(secret, rawBody, signature);
  } catch {
    return false;
  }
  let body: { entry?: { id?: string; changes?: { field?: string; value?: { metadata?: { phone_number_id?: string } } }[] }[] };
  try {
    body = JSON.parse(rawBody);
  } catch {
    return false;
  }
  for (const entry of body.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const parsed = parseWhatsAppWebhook(JSON.stringify({ entry: [{ id: entry.id, changes: [change] }] }));
      if (!parsed.messages.length && !parsed.statuses.length && !parsed.templates.length) continue;
      const phone = change.value?.metadata?.phone_number_id ?? null;
      const channels = await serviceTx.execute<ChannelRow>(sql`select * from app.whatsapp_embedded_channels(${phone}, ${entry.id ?? null})`);
      for (const ch of channels) await applyWhatsAppEvents(serviceTx, ch, parsed);
    }
  }
  return true;
}

// ── Setup guide: live checks ────────────────────────────────────────────────────────────

export const WHATSAPP_SETUP_STEPS = ["business", "app", "number", "payment", "token", "secret", "ids", "webhook", "live"] as const;
export type WhatsAppSetupStep = (typeof WHATSAPP_SETUP_STEPS)[number];
export type SetupCheck = { step: WhatsAppSetupStep; status: "done" | "todo" | "unknown"; detail: string };

const REQUIRED_SCOPES = ["whatsapp_business_messaging", "whatsapp_business_management"];

/**
 * Which steps of the WhatsApp (Cloud API) setup are done for a sub-account, checked live with Meta
 * using the saved token (run withService, after the admin check). Without a connection, every step that
 * needs one is "todo". Never throws: a check Meta won't answer is "unknown".
 */
export async function whatsappSetupChecks(serviceTx: UserTx, subAccountId: string, f: Fetch = fetch): Promise<SetupCheck[]> {
  const [ch] = await serviceTx.execute<ChannelRow>(sql`select * from app.get_messaging_channel(null, ${subAccountId}::uuid, 'whatsapp')`);
  const out = new Map<WhatsAppSetupStep, SetupCheck>();
  const set = (step: WhatsAppSetupStep, status: SetupCheck["status"], detail: string) => out.set(step, { step, status, detail });
  if (!ch) {
    for (const s of WHATSAPP_SETUP_STEPS) set(s, "todo", "Not connected yet.");
    return WHATSAPP_SETUP_STEPS.map((s) => out.get(s)!);
  }
  const settings = ch.settings as { phoneNumberId?: string; wabaId?: string; mode?: string; lastWebhookAt?: string; lastInboundAt?: string };
  const embedded = settings.mode === "embedded";
  let secret: { accessToken?: string; appSecret?: string } = {};
  try {
    secret = JSON.parse(decryptSecret(ch.encrypted_secret));
  } catch {
    /* unreadable: every Meta check is unknown */
  }
  const token = secret.accessToken ?? "";
  const get = async <T>(path: string, extra: Record<string, string> = {}): Promise<(T & { error?: { message?: string } }) | null> => {
    if (!token) return null;
    try {
      const q = new URLSearchParams(extra);
      const res = await f(`${graph()}/${path}${q.size ? `${path.includes("?") ? "&" : "?"}${q}` : ""}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8_000) });
      const json = await metaJson<T>(res);
      return res.ok ? json : { ...json, error: { message: metaMessage(json, res.status) } };
    } catch {
      return null;
    }
  };

  const [phone, waba, debug, subscribed, proof] = await Promise.all([
    settings.phoneNumberId ? get<{ display_phone_number?: string; verified_name?: string; code_verification_status?: string; name_status?: string; status?: string }>(`${settings.phoneNumberId}?fields=display_phone_number,verified_name,code_verification_status,name_status,status`) : null,
    settings.wabaId ? get<{ name?: string; owner_business_info?: { name?: string; id?: string }; primary_funding_id?: string }>(`${settings.wabaId}?fields=name,owner_business_info,primary_funding_id`) : null,
    get<{ data?: { app_id?: string; application?: string; is_valid?: boolean; expires_at?: number; scopes?: string[]; type?: string } }>("debug_token", { input_token: token }),
    settings.wabaId ? get<{ data?: { whatsapp_business_api_data?: { id?: string; name?: string }; id?: string }[] }>(`${settings.wabaId}/subscribed_apps`) : null,
    // A wrong app secret makes Meta refuse the call with an appsecret_proof.
    !embedded && secret.appSecret && token ? get<{ id?: string }>("me?fields=id", { appsecret_proof: createHmac("sha256", secret.appSecret).update(token).digest("hex") }) : null,
  ]);

  // 1. Business portfolio (Meta Business Suite).
  if (!settings.wabaId) set("business", "unknown", "Add the WhatsApp Business Account ID to check the business.");
  else if (waba?.owner_business_info?.name) set("business", "done", `Business: ${waba.owner_business_info.name}`);
  else set("business", waba?.error ? "todo" : "unknown", waba?.error?.message ?? "Couldn't check the business with Meta.");

  // 2. Meta app with WhatsApp.
  const d = debug?.data;
  if (embedded) set("app", "done", "Connected through ASR's Meta app.");
  else if (d?.is_valid) set("app", "done", `App: ${d.application ?? d.app_id ?? "connected"}`);
  else set("app", debug ? "todo" : "unknown", debug?.error?.message ?? (debug ? "The token isn't valid for any app." : "Couldn't check the app with Meta."));

  // 3. Number added and verified, display name approved.
  if (phone?.display_phone_number) {
    const verified = phone.code_verification_status !== "NOT_VERIFIED" && phone.code_verification_status !== "EXPIRED";
    const nameOk = !phone.name_status || ["APPROVED", "AVAILABLE_WITHOUT_REVIEW"].includes(phone.name_status);
    const detail = `${phone.display_phone_number}${phone.verified_name ? ` (${phone.verified_name})` : ""}: number ${verified ? "verified" : "not verified"}, display name ${phone.name_status ? phone.name_status.toLowerCase().replace(/_/g, " ") : "unknown"}`;
    set("number", verified && nameOk ? "done" : "todo", detail);
  } else set("number", phone ? "todo" : "unknown", phone?.error?.message ?? "Couldn't check the number with Meta.");

  // 4. Payment method on the WhatsApp Business Account.
  if (!settings.wabaId) set("payment", "unknown", "Add the WhatsApp Business Account ID to check the payment method.");
  else if (waba?.primary_funding_id) set("payment", "done", "A payment method is added.");
  else if (waba && !waba.error) set("payment", "todo", "No payment method yet: add one in WhatsApp Manager → Payment methods (needed beyond the free service conversations).");
  else set("payment", "unknown", "Couldn't check the payment method with Meta.");

  // 5. Permanent token with both permissions.
  if (d?.is_valid) {
    const missing = REQUIRED_SCOPES.filter((s) => !(d.scopes ?? []).includes(s));
    const expires = d.expires_at && d.expires_at > 0 ? new Date(d.expires_at * 1000) : null;
    if (missing.length) set("token", "todo", `The token is missing ${missing.join(" and ")}.`);
    else if (expires) set("token", "todo", `The token expires on ${expires.toISOString().slice(0, 10)}: generate a permanent system user token.`);
    else set("token", "done", embedded ? "Business token from Embedded Signup." : "Permanent token with both WhatsApp permissions.");
  } else set("token", debug ? "todo" : "unknown", debug?.error?.message ?? "Couldn't check the token with Meta.");

  // 6. App secret (signs the webhooks).
  if (embedded) set("secret", "done", "ASR's app signs the webhooks.");
  else if (!secret.appSecret) set("secret", "todo", "No app secret saved.");
  else if (proof && !proof.error) set("secret", "done", "The app secret matches the token's app.");
  else if (proof?.error && /appsecret/i.test(proof.error.message ?? "")) set("secret", "todo", "The app secret doesn't match the token's app: copy it again from App settings → Basic.");
  else set("secret", "unknown", "Couldn't check the app secret with Meta.");

  // 7. Phone number ID and WhatsApp Business Account ID.
  set("ids", settings.phoneNumberId && settings.wabaId ? "done" : "todo", settings.wabaId ? "Both IDs are saved." : "Add the WhatsApp Business Account ID (needed for templates).");

  // 8. Webhook: our app subscribed to the business account, and events arriving.
  const subscribedApps = subscribed?.data ?? [];
  const appSubscribed = subscribedApps.length > 0 && (!d?.app_id || subscribedApps.some((a) => (a.whatsapp_business_api_data?.id ?? a.id) === d.app_id));
  if (settings.lastWebhookAt) set("webhook", "done", `Last webhook ${new Date(settings.lastWebhookAt).toISOString().slice(0, 16).replace("T", " ")} UTC.`);
  else if (appSubscribed) set("webhook", "unknown", "The app is subscribed; waiting for the first webhook (send a message to the number).");
  else set("webhook", subscribed ? "todo" : "unknown", "No webhooks received yet: add the callback URL and verify token, and subscribe to messages and message_template_status_update.");

  // 9. Live mode: real customers' messages only arrive once the app is Live.
  if (embedded) set("live", "done", "ASR's app is Live.");
  else if (settings.lastInboundAt) set("live", "done", "Incoming messages are arriving.");
  else set("live", "unknown", "Shows as done once a real incoming message arrives (apps in Development mode only get test webhooks).");

  return WHATSAPP_SETUP_STEPS.map((s) => out.get(s)!);
}
