import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { decryptSecret, encryptSecret } from "./ai";
import { applyWhatsAppEvents, saveMessagingChannel, type ChannelRow } from "./conversations";
import { UserFacingError } from "./errors";
import { otpWhatsAppConfig } from "./login-otp";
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

type MetaErrorBody = {
  message?: string;
  type?: string;
  code?: number;
  error_subcode?: number;
  error_user_title?: string;
  error_user_msg?: string;
  error_data?: unknown;
  fbtrace_id?: string;
};

async function metaJson<T>(res: Response): Promise<T & { error?: MetaErrorBody }> {
  return (await res.json().catch(() => ({}))) as T & { error?: MetaErrorBody };
}

const redact = (s: string) => s.replace(/EAA[A-Za-z0-9]{10,}/g, "[token]");

const metaMessage = (json: { error?: { message?: string; error_user_msg?: string } }, status: number) =>
  redact(json.error?.error_user_msg ?? json.error?.message ?? `Meta returned ${status}`).slice(0, 300);

/** Everything Meta said about a failed call that helps support (code, subcode, error_data, fbtrace_id); never a token. */
export type GraphErrorDetail = {
  status: number;
  message: string;
  type: string | null;
  code: number | null;
  subcode: number | null;
  userTitle: string | null;
  userMessage: string | null;
  errorData: string | null;
  fbtraceId: string | null;
};

export function graphErrorDetail(json: { error?: MetaErrorBody }, status: number): GraphErrorDetail {
  const e = json.error ?? {};
  const data = e.error_data === undefined || e.error_data === null ? null : typeof e.error_data === "string" ? e.error_data : JSON.stringify(e.error_data);
  return {
    status,
    message: redact(e.message ?? `Meta returned ${status}`).slice(0, 300),
    type: e.type ?? null,
    code: typeof e.code === "number" ? e.code : null,
    subcode: typeof e.error_subcode === "number" ? e.error_subcode : null,
    userTitle: e.error_user_title ? redact(e.error_user_title).slice(0, 200) : null,
    userMessage: e.error_user_msg ? redact(e.error_user_msg).slice(0, 300) : null,
    errorData: data ? redact(data).slice(0, 600) : null,
    fbtraceId: e.fbtrace_id ? String(e.fbtrace_id).slice(0, 64) : null,
  };
}

/** A failed Graph call: the message people see, plus the full detail for the logs. */
export class MetaGraphError extends ChannelError {
  constructor(readonly detail: GraphErrorDetail) {
    const extra = [detail.subcode ? `subcode ${detail.subcode}` : null, detail.errorData && detail.errorData.length <= 160 ? detail.errorData : null].filter(Boolean).join(", ");
    super(`${detail.userMessage ?? detail.message}${extra ? ` (${extra})` : ""}`);
  }
}

async function graphCall<T>(f: Fetch, path: string, token: string, init: { method?: string; body?: unknown; timeoutMs?: number } = {}): Promise<T> {
  const res = await f(`${graph()}/${path}`, {
    method: init.method ?? "GET",
    headers: { Authorization: `Bearer ${token}`, ...(init.body ? { "Content-Type": "application/json" } : {}) },
    ...(init.body ? { body: JSON.stringify(init.body) } : {}),
    signal: AbortSignal.timeout(init.timeoutMs ?? 10_000),
  });
  const json = await metaJson<T>(res);
  if (!res.ok || json.error) throw new MetaGraphError(graphErrorDetail(json, res.status));
  return json;
}

// ── Embedded Signup ─────────────────────────────────────────────────────────────────────

const metaId = (what: string) => z.string().trim().regex(/^\d{5,30}$/, what);

export const embeddedSignupInput = z.object({
  code: z.string().trim().min(10, "Meta didn't return a sign-in code. Try again.").max(2000),
  wabaId: metaId("Meta didn't return the WhatsApp Business Account. Try again."),
  /**
   * The chosen number. Meta leaves it out for some flows (a number added later, a Meta virtual number while its
   * display name is in review): it's then looked up on the WhatsApp Business Account.
   */
  phoneNumberId: z.union([z.literal(""), metaId("Meta returned an unexpected phone number ID. Try again.")]).nullish(),
  /** The number keeps working in the WhatsApp Business app too (coexistence): it's already registered. */
  coexistence: z.boolean().default(false),
  /** The number's two-step verification PIN, if it already has one; otherwise a new one is set. */
  pin: z.union([z.literal(""), z.string().trim().regex(/^\d{6}$/, "The PIN is 6 digits")]).optional(),
  /** What Meta's window reported (event + ids), kept for support. Never contains a token. */
  session: z.record(z.string().max(40), z.union([z.string().max(200), z.number(), z.boolean(), z.null()])).optional(),
});

/** Swaps Embedded Signup's code for a business token (server side, with ASR's app secret). */
export async function exchangeEmbeddedCode(code: string, cfg: EmbeddedSignupConfig, f: Fetch = fetch, secret = process.env.META_APP_SECRET ?? ""): Promise<string> {
  const q = new URLSearchParams({ client_id: cfg.appId, client_secret: secret, code });
  const res = await f(`${graph()}/oauth/access_token?${q}`, { signal: AbortSignal.timeout(10_000) });
  const json = await metaJson<{ access_token?: string }>(res);
  if (!res.ok || !json.access_token) throw new MetaGraphError(graphErrorDetail(json, res.status));
  return json.access_token;
}

type WabaNumber = { id: string; display_phone_number?: string; verified_name?: string; name_status?: string; code_verification_status?: string; platform_type?: string; status?: string };
const NUMBER_FIELDS = "id,display_phone_number,verified_name,name_status,code_verification_status,platform_type,status";

/**
 * The number to use on a WhatsApp Business Account when Meta's window didn't say: the wanted one if it's there,
 * else one not yet on the Cloud API, else the first.
 */
export async function findWabaNumber(wabaId: string, token: string, f: Fetch = fetch, prefer?: string | null): Promise<WabaNumber | null> {
  const json = await graphCall<{ data?: WabaNumber[] }>(f, `${wabaId}/phone_numbers?fields=${NUMBER_FIELDS}&limit=50`, token);
  const list = (json.data ?? []).filter((n) => n.id);
  return list.find((n) => n.id === prefer) ?? list.find((n) => n.platform_type !== "CLOUD_API") ?? list[0] ?? null;
}

/** Where an Embedded Signup number is: what's done, what isn't yet (kept flat in the channel's settings). */
type EmbeddedState = {
  token: string;
  wabaId: string;
  phoneNumberId: string | null;
  coexistence: boolean;
  pin: string;
  subscribed: boolean;
};
export type EmbeddedProgress = {
  phoneNumberId: string | null;
  address: string | null;
  verifiedName: string | null;
  nameStatus: string | null;
  subscribed: boolean;
  registered: boolean;
  /** The first step that failed, with Meta's full error. */
  failure: { step: "subscribe" | "number" | "register"; message: string; detail: GraphErrorDetail | null } | null;
};

const NAME_PENDING = ["PENDING_REVIEW", "PENDING", "NONE", "IN_REVIEW"];

/** Plain words for a number that isn't registered yet. */
export function pendingReason(p: Pick<EmbeddedProgress, "failure" | "nameStatus" | "phoneNumberId">): string {
  if (!p.phoneNumberId) return "Meta hasn't added a phone number to the WhatsApp Business Account yet.";
  if (p.nameStatus && NAME_PENDING.includes(p.nameStatus.toUpperCase())) return "The display name is in Meta's review (up to 5 working days). We finish registering the number automatically once it's approved.";
  if (p.failure) return `${p.failure.step === "subscribe" ? "Couldn't subscribe to the WhatsApp Business Account" : p.failure.step === "number" ? "Couldn't read the number" : "Couldn't register the number with WhatsApp"}: ${p.failure.message}`;
  return "Registration isn't finished yet.";
}

/**
 * Runs whatever is still missing for an Embedded Signup number: find the number, subscribe ASR's app to the
 * WhatsApp Business Account, register the number for the Cloud API (not coexistence numbers). Never throws for
 * Meta's answers; the first failure is returned (and logged in full, without the token). `numberTaken` refuses a
 * number another account here already uses.
 */
async function advanceEmbedded(s: EmbeddedState, f: Fetch, numberTaken: (phoneNumberId: string) => Promise<boolean>, log: Record<string, unknown>): Promise<EmbeddedProgress> {
  const p: EmbeddedProgress = { phoneNumberId: s.phoneNumberId, address: null, verifiedName: null, nameStatus: null, subscribed: s.subscribed, registered: false, failure: null };
  let started = Date.now();
  const done = (step: string, extra: Record<string, unknown> = {}) => stepLog({ ...log, wabaId: s.wabaId, phoneNumberId: p.phoneNumberId }, step, true, started, extra);
  const fail = (step: "subscribe" | "number" | "register", error: unknown) => {
    const detail = error instanceof MetaGraphError ? error.detail : null;
    const message = error instanceof ChannelError ? error.message : "Couldn't reach Meta.";
    p.failure ??= { step, message, detail };
    console.error(`whatsapp embedded ${step} failed`, JSON.stringify({ ...log, wabaId: s.wabaId, phoneNumberId: p.phoneNumberId, nameStatus: p.nameStatus, graphError: detail ?? message }));
  };

  if (!p.subscribed) {
    try {
      const r = await graphCall<{ success?: boolean }>(f, `${s.wabaId}/subscribed_apps`, s.token, { method: "POST" });
      if (!r.success) throw new ChannelError("Meta didn't confirm the subscription.");
      p.subscribed = true;
      done("subscribe");
    } catch (error) {
      fail("subscribe", error);
    }
  }

  started = Date.now();
  try {
    let n: WabaNumber | null = null;
    if (p.phoneNumberId) n = await graphCall<WabaNumber>(f, `${p.phoneNumberId}?fields=${NUMBER_FIELDS}`, s.token);
    else {
      n = await findWabaNumber(s.wabaId, s.token, f);
      if (n) {
        if (await numberTaken(n.id)) throw new UserFacingError("This WhatsApp number is already connected to another account here. Disconnect it there first.");
        p.phoneNumberId = n.id;
      }
    }
    if (n) {
      p.address = n.display_phone_number ?? null;
      p.verifiedName = n.verified_name ?? null;
      p.nameStatus = n.name_status ?? null;
    }
    done("number", { found: !!n, nameStatus: p.nameStatus, platform: n?.platform_type ?? null, status: n?.status ?? null });
  } catch (error) {
    if (error instanceof UserFacingError) throw error;
    fail("number", error);
  }

  if (s.coexistence) p.registered = true; // already registered on the WhatsApp Business app
  else if (p.phoneNumberId) {
    started = Date.now();
    try {
      const r = await graphCall<{ success?: boolean }>(f, `${p.phoneNumberId}/register`, s.token, { method: "POST", body: { messaging_product: "whatsapp", pin: s.pin }, timeoutMs: 20_000 });
      if (!r.success) throw new ChannelError("Meta didn't confirm the registration.");
      p.registered = true;
      done("register");
    } catch (error) {
      fail("register", error);
    }
  }
  return p;
}

/** How long to wait before the next automatic try (the display name review takes up to 5 working days). */
const retryDelayMinutes = (tries: number) => [15, 60, 180, 360][tries - 1] ?? 720;
const MAX_TRIES = 60;

/** The channel settings for a number's progress (flat: messaging_channels.settings holds plain values). */
function progressSettings(p: EmbeddedProgress, tries: number, now = new Date()): Record<string, string | number | boolean> {
  const ready = p.subscribed && p.registered && !!p.phoneNumberId;
  const out: Record<string, string | number | boolean> = {
    subscribed: p.subscribed,
    registration: ready ? "done" : "pending",
    registrationTries: ready ? 0 : tries,
    registrationTriedAt: now.toISOString(),
    registrationError: ready ? "" : pendingReason(p),
    registrationErrorDetail: ready || !p.failure?.detail ? "" : JSON.stringify(p.failure.detail).slice(0, 1500),
    registrationNextAt: ready || tries >= MAX_TRIES ? "" : new Date(now.getTime() + retryDelayMinutes(tries) * 60_000).toISOString(),
  };
  if (p.phoneNumberId) out.phoneNumberId = p.phoneNumberId;
  if (p.nameStatus) out.nameStatus = p.nameStatus;
  if (p.verifiedName) out.verifiedName = p.verifiedName;
  return out;
}

/** Where an Embedded Signup log line comes from: one line per step, never a token. */
function stepLog(log: Record<string, unknown>, step: string, ok: boolean, started: number, extra: Record<string, unknown> = {}) {
  const line = JSON.stringify({ ...log, step, ok, ms: Date.now() - started, ...extra });
  if (ok) console.info("whatsapp embedded step", line);
  else console.error("whatsapp embedded step", line);
}

/** Runs a database step as the signed-in admin (asUser) or as the server (withService); each call is its own transaction. */
export type EmbeddedSignupDb = {
  asUser: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
  service: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
};

/**
 * Finishes Embedded Signup for a sub-account (the signed-in admin): swaps the code for a token, saves the channel
 * straight away as "pending registration" (its own transaction, committed before anything else talks to Meta),
 * then subscribes ASR's app to the WhatsApp Business Account, reads the number and registers it for the Cloud
 * API (not coexistence numbers). Each of those steps saves its progress.
 *
 * Once Meta gave us a token it is never thrown away: if the function is cut off, or a later step fails (a Meta
 * virtual number whose display name is still in review answers /register with "(#100) Invalid parameter"), the
 * saved channel is finished later by the webhook, the jobs tick or the Retry registration button. Every step is
 * logged ("whatsapp embedded step"), with Meta's full error on failure.
 */
export async function completeEmbeddedSignup(
  db: EmbeddedSignupDb,
  scope: Scope,
  input: z.input<typeof embeddedSignupInput>,
  deps: { fetch?: Fetch; env?: Record<string, string | undefined> } = {},
): Promise<{ address: string; registered: boolean; pendingReason: string | null }> {
  const env = deps.env ?? process.env;
  const cfg = embeddedSignupConfig(env);
  if (!cfg) throw new UserFacingError("Connecting with Facebook isn't switched on for this app yet. Use the manual setup.");
  const d = embeddedSignupInput.parse(input);
  let phoneNumberId = d.phoneNumberId || null;
  const log = { subAccountId: scope.subAccountId, wabaId: d.wabaId, phoneNumberId };
  console.info("whatsapp embedded signup", JSON.stringify({ ...log, coexistence: d.coexistence, session: d.session ?? null }));
  const f = deps.fetch ?? fetch;

  const checkNumber = async (id: string) => {
    const t0 = Date.now();
    const taken = await db.service((s) => embeddedNumberTaken(s, scope.subAccountId, id)).catch((error: unknown) => {
      stepLog({ ...log, phoneNumberId: id }, "number_check", false, t0, { error: (error as Error).message });
      throw new UserFacingError("Couldn't check the number. Try again in a minute.");
    });
    stepLog({ ...log, phoneNumberId: id }, "number_check", true, t0, { taken });
    if (taken) throw new UserFacingError("This WhatsApp number is already connected to another account here. Disconnect it there first.");
  };
  if (phoneNumberId) await checkNumber(phoneNumberId);
  let t = Date.now();

  t = Date.now();
  let token: string;
  try {
    token = await exchangeEmbeddedCode(d.code, cfg, f, env.META_APP_SECRET ?? "");
  } catch (error) {
    stepLog(log, "code_exchange", false, t, { graphError: error instanceof MetaGraphError ? error.detail : (error as Error).message });
    throw new UserFacingError(error instanceof ChannelError ? `Meta didn't accept the sign-in: ${error.message}` : "Couldn't reach Meta to finish the sign-in. Try again in a minute.");
  }
  stepLog(log, "code_exchange", true, t);

  // No number from Meta's window (FINISH_ONLY_WABA, some virtual-number flows): look it up now, so the number
  // check runs before anything is saved. If Meta doesn't answer, the channel is saved without it and the
  // retries look it up later.
  if (!phoneNumberId) {
    t = Date.now();
    const found = await findWabaNumber(d.wabaId, token, f).catch((error: unknown) => {
      stepLog(log, "number_lookup", false, t, { graphError: error instanceof MetaGraphError ? error.detail : (error as Error).message });
      return null;
    });
    if (found) stepLog(log, "number_lookup", true, t, { found: found.id });
    if (found) {
      await checkNumber(found.id);
      phoneNumberId = found.id;
    }
  }

  // Saved before anything else: from here on the token is kept even if the rest fails or the function is cut off.
  t = Date.now();
  const pin = d.pin || String(randomInt(0, 1_000_000)).padStart(6, "0");
  const session = d.session ? JSON.stringify(d.session).slice(0, 600) : "";
  const now = new Date();
  try {
    await db.asUser((tx) =>
      saveMessagingChannel(tx, scope, "whatsapp", {
        address: phoneNumberId ? `WhatsApp number ${phoneNumberId}` : "Number pending",
        displayName: null,
        settings: {
          wabaId: d.wabaId,
          mode: "embedded",
          coexistence: d.coexistence,
          connectedAt: now.toISOString(),
          ...(session ? { signupSession: session } : {}),
          ...(phoneNumberId ? { phoneNumberId } : {}),
          subscribed: false,
          registration: "pending",
          registrationTries: 0,
          registrationError: "Finishing the setup with Meta…",
          registrationErrorDetail: "",
          // If this request is cut off, the jobs tick picks the number up from here.
          registrationNextAt: new Date(now.getTime() + 2 * 60_000).toISOString(),
        },
        encryptedSecret: encryptSecret(JSON.stringify({ accessToken: token, ...(d.coexistence ? {} : { pin }) })),
        verifyToken: null,
      }),
    );
  } catch (error) {
    stepLog(log, "save_pending", false, t, { error: (error as Error).message });
    throw error;
  }
  stepLog(log, "save_pending", true, t);

  t = Date.now();
  try {
    const r = await db.service(async (s) => {
      const [ch] = await s.execute<ChannelRow>(sql`select * from app.get_messaging_channel(null, ${scope.subAccountId}::uuid, 'whatsapp')`);
      if (!ch) throw new Error("the saved channel wasn't found");
      const res = await retryEmbeddedRegistration(s, ch, { fetch: f, reason: "connect" });
      return { ...res, address: (await s.execute<{ address: string }>(sql`select address from app.get_messaging_channel(null, ${scope.subAccountId}::uuid, 'whatsapp')`))[0]?.address ?? ch.address };
    });
    stepLog(log, "finish", true, t, { registered: r.registered, reason: r.reason });
    return { address: r.address, registered: r.registered, pendingReason: r.registered ? null : r.reason };
  } catch (error) {
    stepLog(log, "finish", false, t, { error: (error as Error).message });
    return { address: phoneNumberId ? `WhatsApp number ${phoneNumberId}` : "Number pending", registered: false, pendingReason: "The number is saved; we'll finish registering it automatically in a few minutes." };
  }
}

/**
 * Tries again to finish a pending Embedded Signup number (run withService: after the admin check for the
 * Retry registration button, on Meta's account_update / phone_number_name_update webhooks, or from the jobs
 * tick). `pin` replaces the saved two-step verification PIN (when Meta says it doesn't match).
 */
export async function retryEmbeddedRegistration(serviceTx: UserTx, ch: ChannelRow, opts: { fetch?: Fetch; pin?: string | null; reason?: string } = {}): Promise<{ registered: boolean; reason: string | null }> {
  const settings = ch.settings as Record<string, string | number | boolean | undefined>;
  if (ch.kind !== "whatsapp" || settings.mode !== "embedded" || !settings.wabaId) return { registered: false, reason: "This number wasn't connected with Facebook." };
  const secret = JSON.parse(decryptSecret(ch.encrypted_secret)) as { accessToken: string; pin?: string };
  const pin = opts.pin && /^\d{6}$/.test(opts.pin) ? opts.pin : (secret.pin ?? String(randomInt(0, 1_000_000)).padStart(6, "0"));
  const tries = Number(settings.registrationTries ?? 0) + 1;
  const p = await advanceEmbedded(
    // The button subscribes ASR's app to the business account again (Meta treats a repeat as a no-op): a saved
    // "subscribed" can be stale if the subscription was removed on Meta's side.
    { token: secret.accessToken, wabaId: String(settings.wabaId), phoneNumberId: settings.phoneNumberId ? String(settings.phoneNumberId) : null, coexistence: settings.coexistence === true, pin, subscribed: opts.reason === "button" ? false : settings.subscribed === true },
    opts.fetch ?? fetch,
    (id) => embeddedNumberTaken(serviceTx, ch.sub_account_id, id),
    { subAccountId: ch.sub_account_id, channelId: ch.id, retry: opts.reason ?? "manual" },
  );
  const ready = p.subscribed && p.registered && !!p.phoneNumberId;
  const newSecret = pin !== secret.pin && !settings.coexistence ? encryptSecret(JSON.stringify({ ...secret, pin })) : null;
  await serviceTx.execute(sql`select app.whatsapp_set_registration(${ch.id}::uuid, ${JSON.stringify(progressSettings(p, ready ? 0 : tries))}::jsonb, ${p.address}, ${newSecret})`);
  return { registered: ready, reason: ready ? null : pendingReason(p) };
}

/** The Retry registration button: the sub-account's Embedded Signup number (run withService, after the admin check). */
export async function retrySubAccountRegistration(serviceTx: UserTx, subAccountId: string, opts: { fetch?: Fetch; pin?: string | null } = {}) {
  const [ch] = await serviceTx.execute<ChannelRow>(sql`select * from app.get_messaging_channel(null, ${subAccountId}::uuid, 'whatsapp')`);
  if (!ch) throw new UserFacingError("WhatsApp isn't connected on this account any more.");
  return retryEmbeddedRegistration(serviceTx, ch, { ...opts, reason: "button" });
}

/** Pending Embedded Signup numbers due for another automatic try (the jobs tick). */
export async function runWhatsAppRegistrations(run: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>, opts: { fetch?: Fetch; limit?: number } = {}): Promise<{ tried: number; registered: number }> {
  const due = await run((tx) => tx.execute<ChannelRow>(sql`select * from app.whatsapp_registrations_due(${opts.limit ?? 5})`));
  let registered = 0;
  for (const ch of due) {
    const r = await run((tx) => retryEmbeddedRegistration(tx, ch, { fetch: opts.fetch, reason: "tick" })).catch((error) => {
      console.error("whatsapp registration retry failed", error instanceof Error ? error.message : "error");
      return { registered: false };
    });
    if (r.registered) registered++;
  }
  return { tried: due.length, registered };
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

/** WhatsApp Business Account events that can unblock a pending registration (the app subscribes to these fields). */
const REGISTRATION_FIELDS = new Set(["account_update", "phone_number_name_update", "account_review_update"]);
type RegistrationEventValue = { event?: string; decision?: string; display_phone_number?: string; requested_verified_name?: string; rejection_reason?: string | null };

/**
 * A display name decision or account update for a WhatsApp Business Account: numbers on it still waiting to be
 * registered are tried again at once; a rejected display name is shown on the channel instead.
 */
async function onRegistrationEvent(serviceTx: UserTx, wabaId: string, field: string, value: RegistrationEventValue, f: Fetch): Promise<void> {
  const channels = (await serviceTx.execute<ChannelRow>(sql`select * from app.whatsapp_embedded_channels(null, ${wabaId})`)).filter((ch) => ch.settings.registration === "pending");
  for (const ch of channels) {
    console.info("whatsapp registration event", JSON.stringify({ channelId: ch.id, wabaId, field, event: value.event ?? null, decision: value.decision ?? null }));
    const decision = (value.decision ?? "").toUpperCase();
    if (field === "phone_number_name_update" && (decision === "REJECTED" || decision === "DEFERRED")) {
      const name = value.requested_verified_name ? ` “${value.requested_verified_name.slice(0, 80)}”` : "";
      const why = value.rejection_reason ? ` (${String(value.rejection_reason).slice(0, 120)})` : "";
      const patch = {
        nameStatus: decision === "REJECTED" ? "DECLINED" : "DEFERRED",
        registrationError: `Meta ${decision === "REJECTED" ? "rejected" : "deferred"} the display name${name}${why}. Change it in WhatsApp Manager → Phone numbers, then press Retry registration.`,
        registrationNextAt: "",
      };
      await serviceTx.execute(sql`select app.whatsapp_set_registration(${ch.id}::uuid, ${JSON.stringify(patch)}::jsonb, null, null)`);
      continue;
    }
    await retryEmbeddedRegistration(serviceTx, ch, { fetch: f, reason: field }).catch((error) => console.error("whatsapp registration retry failed", error instanceof Error ? error.message : "error"));
  }
}

/**
 * The sign-in code channel (OTP_WHATSAPP_CHANNEL_ID), when an app-level event is for its number (or, with no number,
 * its business account). It's on ASR's own Meta app but connected by hand, so it has no `mode: "embedded"`. Other
 * manual channels are never matched here: their settings are the client's own to edit, so they prove nothing.
 */
async function otpChannelFor(serviceTx: UserTx, phone: string | null, wabaId: string | null, env: Record<string, string | undefined>): Promise<ChannelRow[]> {
  const cfg = otpWhatsAppConfig(env);
  if (!cfg) return [];
  const rows = await serviceTx.execute<ChannelRow>(sql`select * from app.get_messaging_channel(${cfg.channelId}::uuid, null, null)`);
  return rows.filter((ch) => ch.kind === "whatsapp" && (phone ? ch.settings.phoneNumberId === phone : !!wabaId && ch.settings.wabaId === wabaId));
}

type RawStatus = {
  id?: string;
  status?: string;
  timestamp?: string;
  recipient_id?: string;
  errors?: { code?: number; title?: string; message?: string; error_data?: { details?: string } }[];
  pricing?: { category?: string };
  conversation?: { origin?: { type?: string } };
};

/** One log line per delivery status, with Meta's error codes; only the last 4 digits of the recipient's number. */
function logStatuses(phoneNumberId: string | null, statuses: RawStatus[] | undefined) {
  for (const s of statuses ?? []) {
    const line = JSON.stringify({
      phoneNumberId,
      id: s.id ?? null,
      status: s.status ?? null,
      timestamp: s.timestamp ?? null,
      recipientLast4: s.recipient_id ? String(s.recipient_id).slice(-4) : null,
      errors: (s.errors ?? []).map((e) => ({ code: e.code, title: e.title, message: e.message, details: e.error_data?.details })),
      pricing: s.pricing?.category ?? null,
      conversation: s.conversation?.origin?.type ?? null,
    });
    if (s.status === "failed" || s.errors?.length) console.warn("whatsapp message status", line);
    else console.info("whatsapp message status", line);
  }
}

/**
 * The app-level webhook (/api/channels/whatsapp) for numbers on ASR's own Meta app (Embedded Signup, and the
 * sign-in code channel): checks Meta's signature with ASR's app secret, then hands each change to the channel
 * it's for. False when the signature doesn't check out.
 */
export async function handleWhatsAppAppWebhook(serviceTx: UserTx, rawBody: string, signature: string | null, env: Record<string, string | undefined> = process.env, f: Fetch = fetch): Promise<boolean> {
  const secret = env.META_APP_SECRET;
  if (!secret) return false;
  try {
    verifyMetaSignature(secret, rawBody, signature);
  } catch {
    return false;
  }
  let body: { entry?: { id?: string; changes?: { field?: string; value?: RegistrationEventValue & { metadata?: { phone_number_id?: string }; statuses?: RawStatus[] } }[] }[] };
  try {
    body = JSON.parse(rawBody);
  } catch {
    return false;
  }
  for (const entry of body.entry ?? []) {
    for (const change of entry.changes ?? []) {
      if (REGISTRATION_FIELDS.has(change.field ?? "")) {
        if (entry.id) await onRegistrationEvent(serviceTx, entry.id, change.field!, change.value ?? {}, f);
        continue;
      }
      const phone = change.value?.metadata?.phone_number_id ?? null;
      logStatuses(phone, change.value?.statuses);
      const parsed = parseWhatsAppWebhook(JSON.stringify({ entry: [{ id: entry.id, changes: [change] }] }));
      if (!parsed.messages.length && !parsed.statuses.length && !parsed.templates.length) continue;
      let channels: ChannelRow[] = await serviceTx.execute<ChannelRow>(sql`select * from app.whatsapp_embedded_channels(${phone}, ${entry.id ?? null})`);
      if (!channels.length) channels = await otpChannelFor(serviceTx, phone, entry.id ?? null, env);
      // One line per change (ids and counts only, no message text or sender), so a missing message can be traced.
      const summary = JSON.stringify({ field: change.field ?? null, wabaId: entry.id ?? null, phoneNumberId: phone, messages: parsed.messages.length, statuses: parsed.statuses.length, templates: parsed.templates.length, channels: channels.map((c) => c.id) });
      if (channels.length) console.info("whatsapp app webhook", summary);
      else console.warn("whatsapp app webhook: no channel for this number", summary);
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
export async function whatsappSetupChecks(serviceTx: UserTx, subAccountId: string, f: Fetch = fetch, env: Record<string, string | undefined> = process.env): Promise<SetupCheck[]> {
  const [ch] = await serviceTx.execute<ChannelRow>(sql`select * from app.get_messaging_channel(null, ${subAccountId}::uuid, 'whatsapp')`);
  const out = new Map<WhatsAppSetupStep, SetupCheck>();
  const set = (step: WhatsAppSetupStep, status: SetupCheck["status"], detail: string) => out.set(step, { step, status, detail });
  if (!ch) {
    for (const s of WHATSAPP_SETUP_STEPS) set(s, "todo", "Not connected yet.");
    return WHATSAPP_SETUP_STEPS.map((s) => out.get(s)!);
  }
  const settings = ch.settings as { phoneNumberId?: string; wabaId?: string; mode?: string; lastWebhookAt?: string; lastInboundAt?: string; signupSession?: string };
  const embedded = settings.mode === "embedded";
  // Embedded Signup: ASR is a Tech Provider, not a BSP, so fields like owner_business_info and primary_funding_id
  // aren't readable with the business token, and debug_token needs ASR's app token (APP_ID|APP_SECRET).
  const appToken = embedded && env.META_APP_ID && env.META_APP_SECRET ? `${env.META_APP_ID}|${env.META_APP_SECRET}` : "";
  let businessId: string | null = null;
  try {
    // What Meta's window reported at connect (saved as JSON, possibly cut at 600 characters).
    const b = embedded && settings.signupSession ? (JSON.parse(settings.signupSession) as { business_id?: unknown }).business_id : null;
    if (typeof b === "string" && /^\d{5,25}$/.test(b)) businessId = b;
  } catch {
    /* cut off or not JSON: no business id */
  }
  let secret: { accessToken?: string; appSecret?: string } = {};
  try {
    secret = JSON.parse(decryptSecret(ch.encrypted_secret));
  } catch {
    /* unreadable: every Meta check is unknown */
  }
  const token = secret.accessToken ?? "";
  const get = async <T>(path: string, extra: Record<string, string> = {}, as = token): Promise<(T & { error?: { message?: string } }) | null> => {
    if (!token || !as) return null;
    try {
      const q = new URLSearchParams(extra);
      const res = await f(`${graph()}/${path}${q.size ? `${path.includes("?") ? "&" : "?"}${q}` : ""}`, { headers: { Authorization: `Bearer ${as}` }, signal: AbortSignal.timeout(8_000) });
      const json = await metaJson<T>(res);
      return res.ok ? json : { ...json, error: { message: metaMessage(json, res.status) } };
    } catch {
      return null;
    }
  };

  type Waba = { name?: string; owner_business_info?: { name?: string; id?: string }; primary_funding_id?: string };
  const [phone, waba, debug, subscribed, proof, business] = await Promise.all([
    settings.phoneNumberId ? get<{ display_phone_number?: string; verified_name?: string; code_verification_status?: string; name_status?: string; status?: string }>(`${settings.phoneNumberId}?fields=display_phone_number,verified_name,code_verification_status,name_status,status`) : null,
    settings.wabaId ? get<Waba>(`${settings.wabaId}?fields=${embedded ? "name" : "name,owner_business_info,primary_funding_id"}`) : null,
    embedded
      ? appToken
        ? get<{ data?: { app_id?: string; application?: string; is_valid?: boolean; expires_at?: number; scopes?: string[]; type?: string } }>("debug_token", { input_token: token }, appToken)
        : null
      : get<{ data?: { app_id?: string; application?: string; is_valid?: boolean; expires_at?: number; scopes?: string[]; type?: string } }>("debug_token", { input_token: token }),
    settings.wabaId ? get<{ data?: { whatsapp_business_api_data?: { id?: string; name?: string }; id?: string }[] }>(`${settings.wabaId}/subscribed_apps`) : null,
    // A wrong app secret makes Meta refuse the call with an appsecret_proof.
    !embedded && secret.appSecret && token ? get<{ id?: string }>("me?fields=id", { appsecret_proof: createHmac("sha256", secret.appSecret).update(token).digest("hex") }) : null,
    businessId ? get<{ name?: string }>(`${businessId}?fields=name`) : null,
  ]);

  // 1. Business portfolio (Meta Business Suite).
  if (!settings.wabaId) set("business", "unknown", "Add the WhatsApp Business Account ID to check the business.");
  else if (embedded) {
    const name = business?.name ?? null;
    if (name) set("business", "done", `Business: ${name}`);
    else if (businessId || (waba && !waba.error)) set("business", "done", `Business portfolio chosen in Meta's window${businessId ? ` (${businessId})` : ""}${waba?.name ? `, WhatsApp account ${waba.name}` : ""}.`);
    else set("business", "unknown", "Couldn't check the business with Meta.");
  } else if (waba?.owner_business_info?.name) set("business", "done", `Business: ${waba.owner_business_info.name}`);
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
  else if (embedded) set("payment", "unknown", "Meta doesn't share this with ASR: check WhatsApp Manager → Payment methods (a card is needed beyond the free service conversations).");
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
  } else if (embedded && !debug) set("token", phone?.display_phone_number ? "done" : "unknown", phone?.display_phone_number ? "Business token from Embedded Signup (it reads the number)." : "Couldn't check the token with Meta.");
  else set("token", debug ? "todo" : "unknown", debug?.error?.message ?? "Couldn't check the token with Meta.");

  // 6. App secret (signs the webhooks).
  if (embedded) set("secret", "done", "ASR's app signs the webhooks.");
  else if (!secret.appSecret) set("secret", "todo", "No app secret saved.");
  else if (proof && !proof.error) set("secret", "done", "The app secret matches the token's app.");
  else if (proof?.error && /appsecret/i.test(proof.error.message ?? "")) set("secret", "todo", "The app secret doesn't match the token's app: copy it again from App settings → Basic.");
  else set("secret", "unknown", "Couldn't check the app secret with Meta.");

  // 7. Phone number ID and WhatsApp Business Account ID.
  set("ids", settings.phoneNumberId && settings.wabaId ? "done" : "todo", settings.wabaId ? "Both IDs are saved." : "Add the WhatsApp Business Account ID (needed for templates).");

  // 8. Webhook: our app subscribed to the business account, and events arriving.
  const subscribedApps = subscribed && !subscribed.error ? (subscribed.data ?? []) : null;
  const ourAppId = embedded ? (env.META_APP_ID ?? null) : (d?.app_id ?? null);
  const appSubscribed = !!subscribedApps?.length && (!ourAppId || subscribedApps.some((a) => (a.whatsapp_business_api_data?.id ?? a.id) === ourAppId));
  const lastWebhook = settings.lastWebhookAt ? `Last webhook ${new Date(settings.lastWebhookAt).toISOString().slice(0, 16).replace("T", " ")} UTC.` : "";
  if (embedded && subscribedApps && !appSubscribed && settings.wabaId) {
    // Without this subscription Meta sends none of the number's messages to ASR (its dashboard's Test button still
    // works), e.g. after it was removed in Meta Business Suite. Subscribe again: same call as at connect.
    let again: { success?: boolean } | null = null;
    let why = "";
    try {
      again = await graphCall<{ success?: boolean }>(f, `${settings.wabaId}/subscribed_apps`, token, { method: "POST" });
    } catch (error) {
      why = error instanceof ChannelError ? error.message : "Couldn't reach Meta.";
    }
    console.warn("whatsapp setup check: app not subscribed to the business account", JSON.stringify({ subAccountId, channelId: ch.id, wabaId: settings.wabaId, resubscribed: again?.success === true, error: why || null }));
    if (again?.success) set("webhook", "done", `ASR's app wasn't subscribed to this WhatsApp Business Account, so Meta sent no messages; it's subscribed again now. ${lastWebhook}`.trim());
    else set("webhook", "todo", `ASR's app isn't subscribed to this WhatsApp Business Account, so Meta sends no messages, and subscribing again failed${why ? `: ${why}` : "."} Press Retry registration or connect the number again.`);
  } else if (embedded && subscribed?.error) set("webhook", lastWebhook ? "done" : "unknown", `${lastWebhook} Couldn't check the app subscription with Meta: ${subscribed.error.message ?? "error"}`.trim());
  else if (lastWebhook) set("webhook", "done", lastWebhook);
  else if (appSubscribed) set("webhook", "unknown", "The app is subscribed; waiting for the first webhook (send a message to the number).");
  else set("webhook", subscribed ? "todo" : "unknown", "No webhooks received yet: add the callback URL and verify token, and subscribe to messages and message_template_status_update.");

  // 9. Live mode: real customers' messages only arrive once the app is Live.
  if (settings.lastInboundAt) set("live", "done", "Incoming messages are arriving.");
  else if (embedded) set("live", "unknown", "Shows as done once a real incoming message arrives. ASR's Meta app must be Live (published): in Development mode Meta only sends its dashboard's test webhooks.");
  else set("live", "unknown", "Shows as done once a real incoming message arrives (apps in Development mode only get test webhooks).");

  return WHATSAPP_SETUP_STEPS.map((s) => out.get(s)!);
}
