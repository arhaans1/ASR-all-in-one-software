/**
 * Connecting an agency's own WhatsApp number for sign-in codes (Agency settings → WhatsApp OTP; docs/ARCHITECTURE.md
 * "An agency's own WhatsApp number for codes"): with Facebook (Embedded Signup), with the agency's own Meta app's
 * details, or by picking the WhatsApp (API) number of one of its client accounts. Then its template, a test code, the
 * jobs tick's checks, and going back to the platform's number.
 *
 * The person's rights are checked by the database in their own transaction (asUser) before anything is read with
 * withService. A number that also runs in the WhatsApp Business app (coexistence) is refused everywhere: every code
 * would show in that phone's chats, so whoever holds it could sign in as others.
 */
import { agencyOtpSenders, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { randomInt } from "node:crypto";
import { z } from "zod";
import { decryptSecret, encryptSecret } from "./ai";
import { agencyOtpSender, agencyOtpSendersFor, otpSenderReady, otpToken, safeMetaError, sendFromAgency, setOtpState, submitOtpTemplate, syncOtpTemplate, type AgencyOtpSenderRow, type OtpRun, type OtpStatePatch, type OtpTemplateStatus } from "./agency-otp";
import { UserFacingError } from "./errors";
import { generateOtp, otpWhatsAppConfig } from "./login-otp";
import { ChannelError, WHATSAPP_GRAPH } from "./messaging-providers";
import { DEFAULT_COUNTRY, isCountryCode, normalizePhone, type CountryCode } from "./phone";
import { advanceEmbedded, embeddedSignupConfig, embeddedSignupInput, exchangeEmbeddedCode, findWabaNumber, pendingReason, retryDelayMinutes } from "./whatsapp-onboarding";

type Env = Record<string, string | undefined>;
type Fetch = typeof fetch;
/** asUser: a transaction as the signed-in person (RLS); service: the server's own steps. */
export type OtpDb = { asUser: OtpRun; service: OtpRun };
type Deps = { fetch?: Fetch; env?: Env };

const COEXISTENCE = "This number is also used in the WhatsApp Business app, so every sign-in code would show on that phone. Use a number that's only on the API.";
const NOT_CONNECTED = "Connect a WhatsApp number first.";

// ── What the settings show ──────────────────────────────────────────────────────────

export type OtpChannelChoice = { id: string; subAccountId: string; accountName: string; address: string; verifiedName: string | null; usable: boolean; reason: "coexistence" | "pending" | "no_waba" | null };

/** The WhatsApp (API) numbers of the agency's client accounts (as the person; no tokens). */
export async function listOtpChannelChoices(tx: UserTx, agencyId: string): Promise<OtpChannelChoice[]> {
  const rows = await tx.execute<{ id: string; sub_account_id: string; account_name: string; address: string; verified_name: string | null; usable: boolean; reason: OtpChannelChoice["reason"] }>(sql`select * from app.agency_otp_channels(${agencyId}::uuid)`);
  return rows.map((r) => ({ id: r.id, subAccountId: r.sub_account_id, accountName: r.account_name, address: r.address, verifiedName: r.verified_name, usable: r.usable, reason: r.reason }));
}

export type AgencyOtpSettings = {
  source: "own" | "channel";
  mode: "manual" | "embedded";
  address: string | null;
  verifiedName: string | null;
  phoneNumberId: string | null;
  wabaId: string;
  /** The client account whose number it is (picked numbers). */
  accountName: string | null;
  status: "connected" | "pending" | "unavailable";
  registrationError: string | null;
  templateName: string | null;
  templateLang: string | null;
  templateStatus: OtpTemplateStatus | null;
  templateReason: string | null;
  checkedAt: Date | null;
  lastError: string | null;
  lastErrorAt: Date | null;
  /** Codes go from this number now. */
  ready: boolean;
};

/** The agency's number and its picker, as the person (RLS, no token). `sender` null: codes go from the platform's number. */
export async function getAgencyOtpSettings(tx: UserTx, agencyId: string): Promise<{ sender: AgencyOtpSettings | null; channels: OtpChannelChoice[] }> {
  const s = agencyOtpSenders;
  const [row] = await tx
    .select({ source: s.source, mode: s.mode, address: s.address, verifiedName: s.verifiedName, phoneNumberId: s.phoneNumberId, wabaId: s.wabaId, channelId: s.channelId, registration: s.registration, registrationError: s.registrationError, templateName: s.templateName, templateLang: s.templateLang, templateStatus: s.templateStatus, templateReason: s.templateReason, checkedAt: s.checkedAt, lastError: s.lastError, lastErrorAt: s.lastErrorAt })
    .from(s)
    .where(eq(s.agencyId, agencyId));
  const channels = await listOtpChannelChoices(tx, agencyId);
  if (!row) return { sender: null, channels };
  const channel = row.source === "channel" ? channels.find((c) => c.id === row.channelId) : undefined;
  // A picked number whose account now uses another one can't send codes any more (app.agency_otp_sender checks its ids too).
  const status = row.source === "own" ? (row.registration === "done" && row.phoneNumberId ? "connected" : "pending") : channel?.usable && channel.address === row.address ? "connected" : "unavailable";
  const { channelId: _, registration: __, ...rest } = row;
  const templateStatus = row.templateStatus as OtpTemplateStatus | null;
  return {
    sender: { ...rest, source: row.source as "own" | "channel", mode: row.mode as "manual" | "embedded", templateStatus, accountName: channel?.accountName ?? null, status, ready: status === "connected" && templateStatus === "APPROVED" },
    channels,
  };
}

/** Refuses anyone who can't change this agency's number (the database decides), before a withService read. */
async function assertCanManage(db: OtpDb, agencyId: string): Promise<OtpChannelChoice[]> {
  return db.asUser((tx) => listOtpChannelChoices(tx, agencyId)).catch((error: unknown) => {
    if (/not allowed/.test(String((error as { cause?: Error })?.cause?.message ?? (error as Error)?.message))) throw new UserFacingError("Only agency owners and admins can change the WhatsApp number for sign-in codes.");
    throw error;
  });
}

async function managedSender(db: OtpDb, agencyId: string): Promise<AgencyOtpSenderRow> {
  await assertCanManage(db, agencyId);
  const s = await db.service((tx) => agencyOtpSender(tx, { agencyId }));
  if (!s) throw new UserFacingError(NOT_CONNECTED);
  return s;
}

const metaFailed = (what: string, error: unknown): never => {
  if (error instanceof UserFacingError) throw error;
  throw new UserFacingError(`${what}: ${safeMetaError(error)}`);
};

type Saved = { source: "own" | "channel"; channelId?: string; secret?: { accessToken: string; pin?: string }; phoneNumberId?: string | null; wabaId?: string; address?: string | null; verifiedName?: string | null; mode?: "manual" | "embedded"; registration?: "done" | "pending" };

/** Saves the number as the person, then lets go of the one it replaced. */
async function saveSender(db: OtpDb, agencyId: string, v: Saved, f: Fetch, env: Env): Promise<string> {
  const old = await db.service((tx) => agencyOtpSender(tx, { agencyId }));
  const [r] = await db.asUser((tx) =>
    tx.execute<{ id: string }>(
      sql`select app.save_agency_otp_sender(${agencyId}::uuid, ${v.source}, ${v.channelId ?? null}::uuid, ${v.secret ? encryptSecret(JSON.stringify(v.secret)) : null}, ${v.phoneNumberId ?? null}, ${v.wabaId ?? null}, ${v.address ?? null}, ${v.verifiedName ?? null}, ${v.mode ?? "manual"}, ${v.registration ?? "done"}) as id`,
    ),
  );
  if (old && old.waba_id !== v.wabaId) await release(db.service, old, f, env);
  return r!.id;
}

/**
 * A number connected with Facebook was dropped: stops ASR's app receiving its WhatsApp Business Account's webhooks,
 * unless something else here still uses that account. Best effort; never throws.
 */
async function release(run: OtpRun, old: AgencyOtpSenderRow, f: Fetch, env: Env): Promise<void> {
  if (old.source !== "own" || old.mode !== "embedded") return;
  try {
    const shared = await run(async (tx) => {
      const others = (await agencyOtpSendersFor(tx, null, old.waba_id)).some((o) => o.id !== old.id);
      const channels = await tx.execute<{ id: string }>(sql`select id from app.whatsapp_embedded_channels(null, ${old.waba_id})`);
      const platform = otpWhatsAppConfig(env);
      const [own] = platform ? await tx.execute<{ waba: string | null }>(sql`select settings ->> 'wabaId' as waba from app.get_messaging_channel(${platform.channelId}::uuid, null, null)`) : [];
      return others || channels.length > 0 || own?.waba === old.waba_id;
    });
    if (shared) return;
    await f(`${WHATSAPP_GRAPH}/${old.waba_id}/subscribed_apps`, { method: "DELETE", headers: { Authorization: `Bearer ${otpToken(old)}` }, signal: AbortSignal.timeout(10_000) });
  } catch (error) {
    console.error("agency otp: unsubscribe failed", safeMetaError(error));
  }
}

/** Whether Meta says the number also runs in the WhatsApp Business app. Not answering isn't a yes. */
async function onBusinessApp(phoneNumberId: string, token: string, f: Fetch): Promise<boolean> {
  try {
    const res = await f(`${WHATSAPP_GRAPH}/${encodeURIComponent(phoneNumberId)}?fields=is_on_biz_app,platform_type`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) });
    const json = (await res.json()) as { is_on_biz_app?: boolean };
    return res.ok && json.is_on_biz_app === true;
  } catch {
    return false;
  }
}

/** Right after connecting: takes a code template that's already on the account. The person can submit one either way. */
async function adoptTemplate(db: OtpDb, agencyId: string, f: Fetch): Promise<OtpTemplateStatus | null> {
  try {
    const s = await db.service((tx) => agencyOtpSender(tx, { agencyId }));
    return s ? await syncOtpTemplate(db.service, s, f) : null;
  } catch (error) {
    console.warn("agency otp: templates not read", JSON.stringify({ agencyId, error: safeMetaError(error) }));
    return null;
  }
}

export type OtpConnected = { address: string | null; registered: boolean; pendingReason: string | null; templateStatus: OtpTemplateStatus | null };

// ── Connecting ──────────────────────────────────────────────────────────────────────

const metaId = (what: string) => z.string().trim().regex(/^\d{5,30}$/, what);
export const manualOtpInput = z.object({
  wabaId: metaId("The WhatsApp Business Account ID is a number (Meta: WhatsApp → API Setup)."),
  phoneNumberId: metaId("The phone number ID is a number (Meta: WhatsApp → API Setup), not the phone number itself."),
  accessToken: z.string().trim().min(20, "Paste the access token (a permanent System User token).").max(1000).regex(/^\S+$/, "The access token can't have spaces in it."),
});

/** Connects a number with the agency's own Meta app's details. The token must be able to see that number on that account. */
export async function connectOtpManually(db: OtpDb, agencyId: string, input: z.input<typeof manualOtpInput>, deps: Deps = {}): Promise<OtpConnected> {
  const d = manualOtpInput.parse(input);
  const f = deps.fetch ?? fetch;
  await assertCanManage(db, agencyId);
  const n = await findWabaNumber(d.wabaId, d.accessToken, f, d.phoneNumberId).catch((error: unknown) => metaFailed("Meta didn't accept these details", error));
  if (n?.id !== d.phoneNumberId) throw new UserFacingError("That phone number ID isn't on this WhatsApp Business Account. Check both IDs in Meta (WhatsApp → API Setup).");
  if (n.platform_type && n.platform_type !== "CLOUD_API") throw new UserFacingError("This number isn't registered on the WhatsApp Cloud API yet. Register it in Meta (WhatsApp → API Setup) and try again.");
  if (await onBusinessApp(d.phoneNumberId, d.accessToken, f)) throw new UserFacingError(COEXISTENCE);
  await saveSender(db, agencyId, { source: "own", secret: { accessToken: d.accessToken }, phoneNumberId: d.phoneNumberId, wabaId: d.wabaId, address: n.display_phone_number ?? null, verifiedName: n.verified_name ?? null, mode: "manual" }, f, deps.env ?? process.env);
  return { address: n.display_phone_number ?? null, registered: true, pendingReason: null, templateStatus: await adoptTemplate(db, agencyId, f) };
}

/** Uses the WhatsApp (API) number of one of the agency's client accounts. Its token stays on that account's channel. */
export async function pickOtpChannel(db: OtpDb, agencyId: string, channelId: string, deps: Deps = {}): Promise<OtpConnected> {
  const f = deps.fetch ?? fetch;
  const choice = (await assertCanManage(db, agencyId)).find((c) => c.id === channelId);
  if (!choice) throw new UserFacingError("Pick one of your client accounts' WhatsApp numbers.");
  if (choice.reason === "coexistence") throw new UserFacingError(COEXISTENCE);
  if (choice.reason === "no_waba") throw new UserFacingError(`Add the WhatsApp Business Account ID to ${choice.accountName}'s number first (Conversations → Channels).`);
  if (!choice.usable) throw new UserFacingError(`${choice.accountName}'s number isn't registered with WhatsApp yet.`);
  const [ch] = await db.service((tx) => tx.execute<{ phone: string; encrypted_secret: string }>(sql`select settings ->> 'phoneNumberId' as phone, encrypted_secret from app.get_messaging_channel(${choice.id}::uuid, null, null)`));
  if (!ch) throw new UserFacingError("That number isn't connected any more.");
  if (await onBusinessApp(ch.phone, otpToken(ch), f)) throw new UserFacingError(COEXISTENCE);
  await saveSender(db, agencyId, { source: "channel", channelId: choice.id }, f, deps.env ?? process.env);
  return { address: choice.address, registered: true, pendingReason: null, templateStatus: await adoptTemplate(db, agencyId, f) };
}

/**
 * Finishes "Connect with Facebook" for the agency's number: swaps the code for a token and saves it as pending at once
 * (so it's never lost), then subscribes ASR's app and registers the number, like a client account's
 * (completeEmbeddedSignup). What's left is tried again by Refresh status and the jobs tick.
 */
export async function connectOtpEmbedded(db: OtpDb, agencyId: string, input: z.input<typeof embeddedSignupInput>, deps: Deps = {}): Promise<OtpConnected> {
  const env = deps.env ?? process.env;
  const f = deps.fetch ?? fetch;
  const cfg = embeddedSignupConfig(env);
  if (!cfg) throw new UserFacingError("Connecting with Facebook isn't switched on for this app yet. Use the manual setup.");
  const d = embeddedSignupInput.parse(input);
  if (d.coexistence) throw new UserFacingError(COEXISTENCE);
  await assertCanManage(db, agencyId);
  if (d.phoneNumberId) await assertNumberFree(db.service, agencyId, d.phoneNumberId);
  const token = await exchangeEmbeddedCode(d.code, cfg, f, env.META_APP_SECRET ?? "").catch((error: unknown) => metaFailed("Meta didn't accept the sign-in", error));
  let phoneNumberId = d.phoneNumberId || null;
  if (!phoneNumberId) {
    phoneNumberId = (await findWabaNumber(d.wabaId, token, f).catch(() => null))?.id ?? null;
    if (phoneNumberId) await assertNumberFree(db.service, agencyId, phoneNumberId);
  }
  if (phoneNumberId && (await onBusinessApp(phoneNumberId, token, f))) throw new UserFacingError(COEXISTENCE);
  const pin = d.pin || String(randomInt(0, 1_000_000)).padStart(6, "0");
  await saveSender(db, agencyId, { source: "own", secret: { accessToken: token, pin }, phoneNumberId, wabaId: d.wabaId, mode: "embedded", registration: "pending" }, f, env);
  const s = await db.service((tx) => agencyOtpSender(tx, { agencyId }));
  if (!s) throw new Error("the saved number wasn't found");
  const r = await finishRegistration(db.service, s, f, "connect");
  return { address: r.address, registered: r.registered, pendingReason: r.reason, templateStatus: await adoptTemplate(db, agencyId, f) };
}

/** Refuses a number that's already connected here: to a client account (pick it instead) or another agency. */
async function assertNumberFree(run: OtpRun, agencyId: string, phoneNumberId: string): Promise<void> {
  const [channels, senders] = await run(async (tx) => [
    await tx.execute<{ agency_id: string }>(sql`select agency_id from app.whatsapp_embedded_channels(${phoneNumberId}, null)`),
    await agencyOtpSendersFor(tx, phoneNumberId, null),
  ] as const);
  if (channels.some((c) => c.agency_id === agencyId)) throw new UserFacingError("This number is already connected to one of your client accounts. Pick it from the list instead.");
  if (channels.length || senders.some((s) => s.agency_id !== agencyId)) throw new UserFacingError("This WhatsApp number is already connected to another account here. Disconnect it there first.");
}

async function finishRegistration(run: OtpRun, s: AgencyOtpSenderRow, f: Fetch, reason: string): Promise<{ registered: boolean; reason: string | null; address: string | null }> {
  const secret = JSON.parse(decryptSecret(s.encrypted_secret!)) as { accessToken: string; pin?: string };
  const pin = secret.pin ?? String(randomInt(0, 1_000_000)).padStart(6, "0");
  const p = await advanceEmbedded(
    { token: secret.accessToken, wabaId: s.waba_id, phoneNumberId: s.phone_number_id, coexistence: false, pin, subscribed: s.subscribed },
    f,
    (id) => assertNumberFree(run, s.agency_id, id).then(() => false, () => true),
    { agencyId: s.agency_id, otpSenderId: s.id, retry: reason },
  );
  const registered = p.subscribed && p.registered && !!p.phoneNumberId;
  const tries = registered ? 0 : s.registration_tries + 1;
  const why = registered ? null : pendingReason(p);
  const patch: OtpStatePatch = {
    subscribed: p.subscribed,
    registration: registered ? "done" : "pending",
    registration_tries: tries,
    registration_error: why,
    ...(p.phoneNumberId ? { phone_number_id: p.phoneNumberId } : {}),
    ...(p.address ? { address: p.address } : {}),
    ...(p.verifiedName ? { verified_name: p.verifiedName } : {}),
    next_check_at: registered ? null : tries >= 60 ? null : new Date(Date.now() + retryDelayMinutes(tries) * 60_000).toISOString(),
  };
  await run((tx) => setOtpState(tx, s.id, patch, pin === secret.pin ? null : encryptSecret(JSON.stringify({ ...secret, pin }))));
  return { registered, reason: why, address: p.address ?? s.address };
}

// ── The template, a test, checks and going back ─────────────────────────────────────

/** Submits the code template for the agency's number (or takes the one already there). */
export async function submitAgencyOtpTemplate(db: OtpDb, agencyId: string, deps: Deps = {}): Promise<{ status: OtpTemplateStatus; submitted: boolean }> {
  const s = await managedSender(db, agencyId);
  if (!s.encrypted_secret) throw new UserFacingError("The number you picked isn't connected any more. Pick or connect another one.");
  return submitOtpTemplate(db.service, s, deps.fetch).catch((error: unknown) => metaFailed("Meta didn't take the template", error));
}

/** Refresh status: finishes a pending registration and reads the template's review from Meta. */
export async function refreshAgencyOtp(db: OtpDb, agencyId: string, deps: Deps = {}): Promise<{ registered: boolean; reason: string | null; templateStatus: OtpTemplateStatus | null }> {
  const s = await managedSender(db, agencyId);
  if (!s.encrypted_secret) throw new UserFacingError("The number you picked isn't connected any more. Pick or connect another one.");
  return checkSender(db.service, s, deps.fetch ?? fetch, "button").catch((error: unknown) => metaFailed("Couldn't check with Meta", error));
}

async function checkSender(run: OtpRun, s: AgencyOtpSenderRow, f: Fetch, reason: string) {
  const pending = s.source === "own" && s.mode === "embedded" && s.registration === "pending";
  const r = pending ? await finishRegistration(run, s, f, reason) : { registered: true, reason: null };
  const templateStatus = await syncOtpTemplate(run, s, f, !r.registered);
  if (s.last_error) await run((tx) => setOtpState(tx, s.id, { last_error: null }));
  return { registered: r.registered, reason: r.reason, templateStatus };
}

/** The jobs tick: numbers still being registered, templates in review, and approved ones once a day. */
export async function runAgencyOtpChecks(run: OtpRun, opts: { fetch?: Fetch; limit?: number } = {}): Promise<{ checked: number; failed: number }> {
  const due = await run((tx) => tx.execute<{ agency_id: string }>(sql`select * from app.agency_otp_claim_checks(${opts.limit ?? 5})`));
  let failed = 0;
  for (const { agency_id } of due) {
    let id: string | null = null;
    try {
      const s = await run((tx) => agencyOtpSender(tx, { agencyId: agency_id }));
      id = s?.id ?? null;
      if (s?.encrypted_secret) await checkSender(run, s, opts.fetch ?? fetch, "tick");
    } catch (error) {
      failed++;
      // Shown in Agency settings (an expired token, for example), and asked again in a few hours.
      if (id) await run((tx) => setOtpState(tx, id!, { last_error: safeMetaError(error), next_check_at: new Date(Date.now() + 6 * 3_600_000).toISOString() })).catch(() => undefined);
      console.error("agency otp check failed", JSON.stringify({ agencyId: agency_id, error: safeMetaError(error) }));
    }
  }
  return { checked: due.length, failed };
}

/**
 * "Send test OTP": a made-up code (it opens nothing) from the agency's own number, never the platform's, so what
 * arrives shows the agency's setup works. One every 30 seconds.
 */
export async function sendAgencyOtpTest(db: OtpDb, agencyId: string, rawPhone: string, country?: string | null, deps: Deps = {}): Promise<{ to: string }> {
  const phone = normalizePhone(String(rawPhone ?? "").slice(0, 40), isCountryCode(country) ? (country.toUpperCase() as CountryCode) : DEFAULT_COUNTRY);
  if (!phone.ok) throw new UserFacingError(phone.error);
  const s = await managedSender(db, agencyId);
  if (!s.connected) throw new UserFacingError("The number isn't ready yet. Press Refresh status, or connect another one.");
  if (!otpSenderReady(s)) throw new UserFacingError("Meta hasn't approved the code template yet. You can send a test once it's approved.");
  const [claim] = await db.asUser((tx) => tx.execute<{ wait: number }>(sql`select app.agency_otp_test_claim(${agencyId}::uuid) as wait`));
  if (claim?.wait) throw new UserFacingError(`Please wait ${claim.wait} second${claim.wait === 1 ? "" : "s"} before sending another test.`);
  try {
    const messageId = await sendFromAgency(s, phone.e164, generateOtp(), deps.fetch);
    console.info("whatsapp test code sent", JSON.stringify({ agencyId, phoneNumberId: s.phone_number_id, messageId }));
    if (s.last_error) await db.service((tx) => setOtpState(tx, s.id, { last_error: null }));
    return { to: phone.e164 };
  } catch (error) {
    if (!(error instanceof ChannelError)) console.error("whatsapp test code failed", error instanceof Error ? error.message : "error");
    await db.service((tx) => setOtpState(tx, s.id, { last_error: safeMetaError(error) }));
    return metaFailed("WhatsApp didn't take the test code", error);
  }
}

/** Disconnect: codes go from the platform's number again. Its template stays on the agency's WhatsApp account. */
export async function removeAgencyOtpSender(db: OtpDb, agencyId: string, deps: Deps = {}): Promise<void> {
  await assertCanManage(db, agencyId);
  const old = await db.service((tx) => agencyOtpSender(tx, { agencyId }));
  await db.asUser((tx) => tx.execute(sql`select app.remove_agency_otp_sender(${agencyId}::uuid)`));
  if (old) await release(db.service, old, deps.fetch ?? fetch, deps.env ?? process.env);
}
