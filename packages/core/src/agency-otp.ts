/**
 * An agency's own WhatsApp number for sign-in codes (docs/ARCHITECTURE.md "An agency's own WhatsApp number for codes").
 * This file: which number a code goes from, sending it, and Meta's code template. Connecting a number is in
 * agency-otp-connect.ts.
 *
 * A code goes from the agency's number only while that number is connected and its template APPROVED; in every other
 * case, and when that send fails, from the platform's (OTP_WHATSAPP_CHANNEL_ID, login-otp.ts). Reading the sealed token
 * is server only (withService: app.agency_otp_sender); tokens and codes are never logged or returned.
 */
import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { decryptSecret } from "./ai";
import { postWhatsAppOtp, sendWhatsAppOtp, whatsAppSignInEnabled } from "./login-otp";
import { ChannelError, createMetaTemplate, listMetaTemplates, type MetaTemplate, type WhatsAppWebhook } from "./messaging-providers";

type Env = Record<string, string | undefined>;
type Fetch = typeof fetch;
/** Runs a step in its own transaction, so none stays open while Meta answers. */
export type OtpRun = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;

export type OtpTemplateStatus = "PENDING" | "APPROVED" | "REJECTED" | "PAUSED" | "DISABLED";

/** One agency's number with its sealed token (server only). `connected`: it can send at all. */
export type AgencyOtpSenderRow = {
  id: string;
  agency_id: string;
  source: "own" | "channel";
  channel_id: string | null;
  phone_number_id: string | null;
  waba_id: string;
  address: string | null;
  mode: "manual" | "embedded";
  subscribed: boolean;
  registration: "done" | "pending";
  registration_tries: number;
  template_name: string | null;
  template_lang: string | null;
  template_id: string | null;
  template_status: OtpTemplateStatus | null;
  last_error: string | null;
  encrypted_secret: string | null;
  connected: boolean;
};

/** Whose sign-in page the code is for: an agency's own address, or one of its client accounts' member portals. */
export type OtpPlace = { agencyId: string } | { subAccountId: string };

/** The number of an agency, or of the agency a client account belongs to (withService). */
export async function agencyOtpSender(tx: UserTx, place: OtpPlace): Promise<AgencyOtpSenderRow | null> {
  const [r] = await tx.execute<AgencyOtpSenderRow>(sql`select * from app.agency_otp_sender(${"agencyId" in place ? place.agencyId : null}::uuid, ${"subAccountId" in place ? place.subAccountId : null}::uuid)`);
  return r ?? null;
}

export const otpSenderReady = (s: AgencyOtpSenderRow | null): s is AgencyOtpSenderRow => !!s && s.connected && !!s.encrypted_secret && s.template_status === "APPROVED" && !!s.template_name && !!s.template_lang;

/**
 * Whether WhatsApp codes can be offered on a sign-in page: the platform's number is on (no question asked), or this
 * agency's own is ready.
 */
export async function whatsAppOtpAvailable(run: OtpRun, place: OtpPlace | null, env?: Env): Promise<boolean> {
  if (whatsAppSignInEnabled(env)) return true;
  if (!place) return false;
  try {
    return otpSenderReady(await run((tx) => agencyOtpSender(tx, place)));
  } catch (error) {
    console.error("agency otp: sender not read", error instanceof Error ? error.message : "error");
    return false;
  }
}

/**
 * Where a code goes. `userId`: the app account it signs in to, or null for a portal member. On an agency's own address
 * the agency's number is used only for people who work there and nowhere else (app.agency_otp_user_ok).
 */
export type OtpRoute = { agencyId: string; userId: string | null } | { subAccountId: string };

/** The agency's number for this code when it's ready and allowed; null: the platform's. Never throws. */
async function senderFor(run: OtpRun, route: OtpRoute | null): Promise<AgencyOtpSenderRow | null> {
  if (!route) return null;
  try {
    return await run(async (tx) => {
      const s = await agencyOtpSender(tx, route);
      if (!otpSenderReady(s)) return null;
      if ("agencyId" in route) {
        const [r] = await tx.execute<{ ok: boolean }>(sql`select app.agency_otp_user_ok(${route.agencyId}::uuid, ${route.userId}::uuid) as ok`);
        if (!r?.ok) return null;
      }
      return s;
    });
  } catch (error) {
    console.error("agency otp: sender not read", error instanceof Error ? error.message : "error");
    return null;
  }
}

/** Sends one code from this agency's number (it must be connected with an approved template). */
export async function sendFromAgency(s: AgencyOtpSenderRow, to: string, code: string, f?: Fetch): Promise<string> {
  if (!otpSenderReady(s)) throw new ChannelError("This agency's WhatsApp number isn't ready to send codes");
  return postWhatsAppOtp(s.phone_number_id!, otpToken(s), to, code, { templateName: s.template_name!, templateLang: s.template_lang!, copyButton: true }, f);
}

/** The number's token, for calls to Meta on the server only. */
export function otpToken(s: Pick<AgencyOtpSenderRow, "encrypted_secret">): string {
  if (!s.encrypted_secret) throw new ChannelError("The WhatsApp number isn't connected any more");
  return (JSON.parse(decryptSecret(s.encrypted_secret)) as { accessToken: string }).accessToken;
}

/** Meta's message without anything that looks like a token. */
export const safeMetaError = (error: unknown) => (error instanceof ChannelError ? error.message : "Couldn't reach Meta.").replace(/EAA[A-Za-z0-9]{10,}/g, "[token]").slice(0, 300);

/**
 * Sends a sign-in code on WhatsApp: from the agency's own number when it's ready, else (or if that fails) from the
 * platform's. Throws only when neither could send it.
 */
export async function sendRoutedOtp(run: OtpRun, route: OtpRoute | null, to: string, code: string, deps: { env?: Env; fetch?: Fetch } = {}): Promise<{ via: "agency" | "platform"; messageId: string }> {
  const sender = await senderFor(run, route);
  if (sender) {
    const log = { agencyId: sender.agency_id, senderId: sender.id, phoneNumberId: sender.phone_number_id };
    try {
      const messageId = await sendFromAgency(sender, to, code, deps.fetch);
      console.info("whatsapp sign-in code sent", JSON.stringify({ via: "agency", ...log, messageId }));
      if (sender.last_error) await run((tx) => setOtpState(tx, sender.id, { last_error: null })).catch(() => undefined);
      return { via: "agency", messageId };
    } catch (error) {
      const why = safeMetaError(error);
      console.error("whatsapp sign-in code: the agency's number failed, using the platform's", JSON.stringify({ ...log, error: why }));
      await run((tx) => setOtpState(tx, sender.id, { last_error: why })).catch(() => undefined);
      if (!whatsAppSignInEnabled(deps.env)) throw error;
    }
  }
  const messageId = await run((tx) => sendWhatsAppOtp(tx, to, code, deps));
  console.info("whatsapp sign-in code sent", JSON.stringify({ via: "platform", messageId }));
  return { via: "platform", messageId };
}

export type OtpStatePatch = Partial<{
  phone_number_id: string;
  address: string | null;
  verified_name: string | null;
  subscribed: boolean;
  registration: "done" | "pending";
  registration_tries: number;
  registration_error: string | null;
  template_name: string | null;
  template_lang: string | null;
  template_id: string | null;
  template_status: OtpTemplateStatus | null;
  template_reason: string | null;
  template_submitted_at: string | null;
  checked_at: string;
  next_check_at: string | null;
  last_error: string | null;
}>;

/** What Meta said about a number (withService). Only the keys given change; a replaced number's id matches nothing. */
export async function setOtpState(tx: UserTx, senderId: string, patch: OtpStatePatch, encryptedSecret: string | null = null): Promise<void> {
  await tx.execute(sql`select app.agency_otp_set_state(${senderId}::uuid, ${JSON.stringify(patch)}::jsonb, ${encryptedSecret})`);
}

// ── The code template ───────────────────────────────────────────────────────────────

/** Meta's Authentication template for a 6-digit code: Meta writes the text ("{{1}} is your verification code…"). */
export const OTP_TEMPLATE = {
  name: "login_code_otp",
  language: "en_US",
  category: "AUTHENTICATION",
  components: [
    { type: "BODY", add_security_recommendation: true },
    { type: "FOOTER", code_expiration_minutes: 10 },
    { type: "BUTTONS", buttons: [{ type: "OTP", otp_type: "COPY_CODE", text: "Copy code" }] },
  ],
} as const;

/** The names to try: Meta doesn't take a name again for weeks after it was rejected and deleted. */
export const OTP_TEMPLATE_NAMES = [OTP_TEMPLATE.name, ...[2, 3, 4, 5].map((n) => `${OTP_TEMPLATE.name}_${n}`)];
/** Templates already on the account that do the same job: ours, and the platform's own name. */
const ADOPTABLE = new Set<string>([...OTP_TEMPLATE_NAMES, "asr_login_otp"]);

/** Meta's template states and webhook events as ours; null for events that change nothing (FLAGGED and the like). */
export function otpTemplateStatus(raw: string | null | undefined): OtpTemplateStatus | null {
  switch ((raw ?? "").toUpperCase()) {
    case "APPROVED":
    case "REINSTATED":
      return "APPROVED";
    case "PENDING":
    case "IN_REVIEW":
    case "IN_APPEAL":
    case "PENDING_REVIEW":
      return "PENDING";
    case "REJECTED":
      return "REJECTED";
    case "PAUSED":
      return "PAUSED";
    case "DISABLED":
    case "DELETED":
    case "PENDING_DELETION":
    case "LIMIT_EXCEEDED":
    case "ARCHIVED":
      return "DISABLED";
    default:
      return null;
  }
}

/** Whether a template on the account takes our message: an Authentication one with a code and a "Copy code" button. */
export function isOtpTemplate(t: MetaTemplate): boolean {
  if (t.category !== "AUTHENTICATION" || !/^en(_|$)/i.test(t.language)) return false;
  const buttons = t.components?.find((c) => c.type?.toUpperCase() === "BUTTONS")?.buttons as { type?: string; otp_type?: string; url?: string }[] | undefined;
  // Meta gives a copy-code button back as a URL button whose address says otp_type=COPY_CODE.
  return buttons?.length === 1 && (buttons[0]!.otp_type?.toUpperCase() === "COPY_CODE" || /[?&]otp_type=COPY_CODE\b/i.test(buttons[0]!.url ?? ""));
}

/** The template to use of those on the account: an approved one first, then one in review. */
export function pickOtpTemplate(list: MetaTemplate[], current?: { name: string | null; lang: string | null }): MetaTemplate | null {
  const usable = list.filter((t) => ADOPTABLE.has(t.name) && isOtpTemplate(t));
  const isCurrent = (t: MetaTemplate) => t.name === current?.name && t.language === current?.lang;
  for (const want of ["APPROVED", "PENDING"] as const) {
    const found = usable.filter((t) => otpTemplateStatus(t.status) === want);
    if (found.length) return found.find(isCurrent) ?? found[0]!;
  }
  return list.find(isCurrent) ?? null;
}

const inMs = (ms: number, now = Date.now()) => new Date(now + ms).toISOString();
/** When to ask Meta again on our own: soon while it's in review, daily to notice a paused or deleted template. */
const nextTemplateCheck = (status: OtpTemplateStatus | null) => (status === "PENDING" ? inMs(30 * 60_000) : status ? inMs(24 * 3_600_000) : null);

export function templatePatch(t: MetaTemplate | null): OtpStatePatch {
  if (!t) return { template_name: null, template_lang: null, template_id: null, template_status: null, template_reason: null, checked_at: new Date().toISOString(), next_check_at: null };
  const status = otpTemplateStatus(t.status) ?? "DISABLED";
  const reason = t.rejected_reason && t.rejected_reason !== "NONE" ? t.rejected_reason : null;
  return { template_name: t.name, template_lang: t.language, template_id: t.id, template_status: status, template_reason: reason, checked_at: new Date().toISOString(), next_check_at: nextTemplateCheck(status) };
}

/** While the number itself is still being registered, that decides when to ask Meta next, not the template. */
const keepCheck = (patch: OtpStatePatch, pending: boolean): OtpStatePatch => {
  if (!pending) return patch;
  const { next_check_at: _, ...rest } = patch;
  return rest;
};

/** Reads the template's state from Meta and saves it. Throws Meta's error (ChannelError). */
export async function syncOtpTemplate(run: OtpRun, s: AgencyOtpSenderRow, f?: Fetch, pending = s.registration === "pending"): Promise<OtpTemplateStatus | null> {
  const list = await listMetaTemplates(s.waba_id, otpToken(s), f);
  const patch = templatePatch(pickOtpTemplate(list, { name: s.template_name, lang: s.template_lang }));
  await run((tx) => setOtpState(tx, s.id, keepCheck(patch, pending)));
  return patch.template_status ?? null;
}

const NAME_TAKEN = /already exists|being deleted|was deleted|can't be (added|created)|cannot be (added|created)|new template name/i;

/**
 * Submits the code template to the number's WhatsApp Business Account, or takes the one that's already there (approved
 * or in review). Throws Meta's error (ChannelError).
 */
export async function submitOtpTemplate(run: OtpRun, s: AgencyOtpSenderRow, f?: Fetch): Promise<{ status: OtpTemplateStatus; submitted: boolean }> {
  const token = otpToken(s);
  const pending = s.registration === "pending";
  const list = await listMetaTemplates(s.waba_id, token, f);
  const existing = pickOtpTemplate(list);
  if (existing) {
    const patch = templatePatch(existing);
    await run((tx) => setOtpState(tx, s.id, keepCheck(patch, pending)));
    return { status: patch.template_status!, submitted: false };
  }
  const used = new Set(list.map((t) => t.name));
  let last: unknown = new ChannelError("Every name we use for this template is taken on this WhatsApp Business Account. Delete an old one in WhatsApp Manager and try again.");
  for (const name of OTP_TEMPLATE_NAMES) {
    if (used.has(name)) continue;
    try {
      const made = await createMetaTemplate(s.waba_id, token, { ...OTP_TEMPLATE, name, components: [...OTP_TEMPLATE.components] }, f);
      const status = otpTemplateStatus(made.status) ?? "PENDING";
      await run((tx) =>
        setOtpState(tx, s.id, keepCheck({ template_name: name, template_lang: OTP_TEMPLATE.language, template_id: made.id, template_status: status, template_reason: null, template_submitted_at: new Date().toISOString(), checked_at: new Date().toISOString(), next_check_at: nextTemplateCheck(status) }, pending)),
      );
      return { status, submitted: true };
    } catch (error) {
      last = error;
      if (!(error instanceof ChannelError) || !NAME_TAKEN.test(error.message)) break;
    }
  }
  throw last;
}

// ── Webhooks ────────────────────────────────────────────────────────────────────────

export type OtpSenderRef = { id: string; agency_id: string; source: "own" | "channel"; channel_id: string | null; mode: string; registration: string };

/** The agencies whose codes go from this number, or (no number) from this WhatsApp Business Account (withService). */
export async function agencyOtpSendersFor(tx: UserTx, phoneNumberId: string | null, wabaId: string | null): Promise<OtpSenderRef[]> {
  if (!phoneNumberId && !wabaId) return [];
  return [...(await tx.execute<OtpSenderRef>(sql`select * from app.agency_otp_senders_for(${phoneNumberId}, ${wabaId})`))];
}

/**
 * Meta's review decisions for agencies' code templates, after the webhook's signature checked out. ASR's own webhook
 * speaks for a WhatsApp Business Account; a client's own Meta app only for its own channel.
 */
export async function applyOtpTemplateEvents(tx: UserTx, from: { wabaId: string | null; channelId: string | null }, events: WhatsAppWebhook["templates"]): Promise<void> {
  if (!from.wabaId && !from.channelId) return;
  for (const e of events) {
    const status = otpTemplateStatus(e.event);
    if (!status) continue;
    await tx.execute(sql`select app.agency_otp_template_event(${from.wabaId}, ${from.channelId}::uuid, ${e.metaId}, ${e.name}, ${e.language}, ${status}, ${e.reason})`);
  }
}
