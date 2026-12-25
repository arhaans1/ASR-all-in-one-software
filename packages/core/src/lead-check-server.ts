/**
 * Lead validation, server side (docs/FORMS.md "Lead validation"): the syntax check again, the
 * disposable-domain blocklist, a DNS MX lookup (the domain must receive mail), and, when the agency
 * set one up, a paid mailbox checker. Phone numbers: libphonenumber-js plus the junk check, then the
 * agency's paid line type check (Twilio Lookup), if any.
 */
import { resolveMx as dnsResolveMx } from "node:dns/promises";
import { agencyMailboxCheckers, agencyPhoneCheckers, subAccountLeadChecks, subAccounts, type UserTx } from "@asr/db";
import { isDisposableEmailDomain } from "disposable-email-domains-js";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { decryptSecret, encryptSecret } from "./ai";
import { guarded } from "./permissions";
import { checkEmailTypo, checkLeadPhone, isMainstreamEmailDomain, parseEmail, type CheckResult } from "./lead-check";
import { UserFacingError } from "./errors";
import { DEFAULT_COUNTRY, isCountryCode, type CountryCode } from "./phone";

export type MxRecord = { exchange: string; priority: number };
export type ResolveMx = (domain: string) => Promise<MxRecord[]>;

/** A paid mailbox checker (ZeroBounce, NeverBounce): "invalid" means the mailbox doesn't exist or mustn't be mailed. */
export type MailboxChecker = (email: string) => Promise<"valid" | "invalid" | "unknown">;
export const MAILBOX_PROVIDERS = ["zerobounce", "neverbounce"] as const;
export type MailboxProvider = (typeof MAILBOX_PROVIDERS)[number];

const NO_MAIL = "This email domain can't receive email. Check the spelling or use another address.";
const DISPOSABLE = "Please use your real email address, not a temporary one.";
const NOT_FOUND = new Set(["ENOTFOUND", "ENODATA", "NXDOMAIN", "ENONAME"]);

// Each server instance remembers recent lookups for an hour (the same domains come up again and again).
const mxCache = new Map<string, { ok: boolean; at: number }>();
const MX_TTL = 3_600_000;

/** Does this domain publish mail servers? Lookups that time out or fail on the DNS side count as yes (we don't lose a lead to a DNS hiccup). */
export async function domainReceivesMail(domain: string, resolveMx: ResolveMx = dnsResolveMx, timeoutMs = 3000): Promise<boolean> {
  const hit = mxCache.get(domain);
  if (hit && Date.now() - hit.at < MX_TTL) return hit.ok;
  let ok: boolean;
  try {
    const records = await Promise.race([
      resolveMx(domain),
      new Promise<never>((_, reject) => setTimeout(() => reject(Object.assign(new Error("timeout"), { code: "ETIMEOUT" })), timeoutMs)),
    ]);
    // A "null MX" (RFC 7505: one record pointing at ".") says the domain takes no mail.
    ok = records.some((r) => r.exchange && r.exchange !== ".");
  } catch (error) {
    const code = (error as { code?: string }).code ?? "";
    if (!NOT_FOUND.has(code)) {
      console.warn("MX lookup failed; accepting", domain, code);
      return true;
    }
    ok = false;
  }
  mxCache.set(domain, { ok, at: Date.now() });
  if (mxCache.size > 5000) mxCache.clear();
  return ok;
}

/**
 * Full email check: syntax; lookalikes of the big providers are refused with the fix; mainstream providers pass; disposable domains are blocked; any other
 * domain needs mail servers (MX). Then the agency's paid checker, if any, may reject the mailbox.
 */
export async function checkLeadEmail(raw: string, opts: { resolveMx?: ResolveMx; mailbox?: MailboxChecker | null } = {}): Promise<CheckResult & { email?: string }> {
  const p = parseEmail(raw);
  if (!p.ok) return p;
  // Typo domains (gmaio.com) often have mail servers, so this comes before the MX lookup.
  const typo = checkEmailTypo(p.email);
  if (!typo.ok) return { ok: false, error: typo.error };
  if (!isMainstreamEmailDomain(p.domain)) {
    if (isDisposableEmailDomain(p.domain)) return { ok: false, error: DISPOSABLE };
    if (!(await domainReceivesMail(p.domain, opts.resolveMx))) return { ok: false, error: NO_MAIL };
  }
  if (opts.mailbox) {
    const verdict = await opts.mailbox(p.email).catch((error) => {
      console.warn("mailbox check failed; accepting", (error as Error).message);
      return "unknown" as const;
    });
    if (verdict === "invalid") return { ok: false, error: "We couldn't deliver to that address. Check it or use another one." };
  }
  return { ok: true, email: p.email };
}

export function checkLeadPhoneInput(raw: string, country: unknown) {
  return checkLeadPhone(raw, isCountryCode(country) ? (String(country).toUpperCase() as CountryCode) : DEFAULT_COUNTRY);
}

// ── Paid mailbox checkers (off unless the agency adds a key) ─────────────────────────────
async function getJson(url: string, timeoutMs: number): Promise<Record<string, unknown>> {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`mailbox checker answered ${res.status}`);
  return (await res.json()) as Record<string, unknown>;
}

/** ZeroBounce single validation (GET /v2/validate). Rejects invalid, spamtrap, abuse and do_not_mail. */
export function zeroBounceChecker(apiKey: string, timeoutMs = 4000): MailboxChecker {
  return async (email) => {
    const r = await getJson(`https://api.zerobounce.net/v2/validate?api_key=${encodeURIComponent(apiKey)}&email=${encodeURIComponent(email)}&ip_address=`, timeoutMs);
    const status = String(r.status ?? "").toLowerCase();
    if (["invalid", "spamtrap", "abuse", "do_not_mail"].includes(status)) return "invalid";
    return status === "valid" ? "valid" : "unknown";
  };
}

/** NeverBounce single check (GET /v4/single/check). Rejects invalid and disposable. */
export function neverBounceChecker(apiKey: string, timeoutMs = 4000): MailboxChecker {
  return async (email) => {
    const r = await getJson(`https://api.neverbounce.com/v4/single/check?key=${encodeURIComponent(apiKey)}&email=${encodeURIComponent(email)}`, timeoutMs);
    if (r.status !== "success") throw new Error(`NeverBounce: ${String(r.message ?? r.status)}`);
    const result = String(r.result ?? "").toLowerCase();
    if (result === "invalid" || result === "disposable") return "invalid";
    return result === "valid" ? "valid" : "unknown";
  };
}

export function mailboxChecker(provider: string, apiKey: string): MailboxChecker | null {
  if (provider === "zerobounce") return zeroBounceChecker(apiKey);
  if (provider === "neverbounce") return neverBounceChecker(apiKey);
  return null;
}

// ── The agency's checker setting ──────────────────────────────────────────────────────────
export const mailboxCheckerInput = z.object({
  provider: z.enum(MAILBOX_PROVIDERS),
  apiKey: z.string().trim().max(200).optional(),
  enabled: z.boolean(),
});

/** Agency owners and admins: save the provider (and a new key, when given) and switch it on or off. */
export async function saveMailboxChecker(tx: UserTx, agencyId: string, input: z.input<typeof mailboxCheckerInput>) {
  const d = mailboxCheckerInput.parse(input);
  const key = d.apiKey ? d.apiKey : null;
  if (key !== null && key.length < 10) throw new UserFacingError("Paste the full API key.");
  await guarded(() =>
    tx.execute(sql`select app.save_mailbox_checker(${agencyId}::uuid, ${d.provider}, ${key ? encryptSecret(key) : null}, ${key ? key.slice(-4) : null}, ${d.enabled})`),
  );
}

/** The agency's checker as its settings page shows it (never the key). */
export async function getMailboxChecker(tx: UserTx, agencyId: string) {
  const [row] = await tx
    .select({ provider: agencyMailboxCheckers.provider, keyHint: agencyMailboxCheckers.keyHint, enabled: agencyMailboxCheckers.enabled, updatedAt: agencyMailboxCheckers.updatedAt })
    .from(agencyMailboxCheckers)
    .where(eq(agencyMailboxCheckers.agencyId, agencyId));
  return row ?? null;
}

/** For the form submit endpoint (withService): the checker of the form's agency, when it's switched on and the form's subaccount uses it. */
export async function formMailboxChecker(serviceTx: UserTx, formId: string): Promise<MailboxChecker | null> {
  if (!/^[0-9a-f-]{36}$/i.test(formId)) return null;
  const [row] = await serviceTx.execute<{ provider: string; encrypted_key: string }>(sql`select * from app.form_mailbox_checker(${formId}::uuid)`);
  if (!row) return null;
  try {
    return mailboxChecker(row.provider, decryptSecret(row.encrypted_key));
  } catch (error) {
    console.error("mailbox checker key unreadable", (error as Error).message);
    return null;
  }
}

// ── Paid phone checker: Twilio Lookup v2, Line Type Intelligence (off unless the agency adds its account) ──
export type PhoneRules = { blockNonFixedVoip: boolean; blockFixedVoip: boolean; blockLandline: boolean };
/** What Twilio said about a number. lineType is Twilio's own word (mobile, nonFixedVoip…), null when it couldn't tell. */
export type PhoneLookup = { valid: boolean | null; lineType: string | null; carrier: string | null; errorCode: number | null };
export type PhoneVerdict = { ok: true } | { ok: false; error: string };
/** A paid phone checker, given the number as E.164. Never throws: when the service can't answer, the number is accepted. */
export type PhoneChecker = (e164: string) => Promise<PhoneVerdict>;

const PHONE_INVALID = "Please enter a valid mobile phone number.";
const PHONE_VOIP = "Please use a real mobile number, not a virtual or VoIP number.";
/** Lines no person signs up with: refused whatever the rules say. */
const NON_PERSON_LINES = new Set(["tollFree", "premium", "pager", "voicemail"]);

class TwilioLookupError extends Error {
  constructor(public status: number) {
    super(`Twilio Lookup answered ${status}`);
  }
}

/** One Lookup v2 request (billed to the account). Throws on timeouts, network errors and any answer but 2xx. */
export async function twilioLineType(accountSid: string, authToken: string, e164: string, timeoutMs = 4000): Promise<PhoneLookup> {
  const res = await fetch(`https://lookups.twilio.com/v2/PhoneNumbers/${encodeURIComponent(e164)}?Fields=line_type_intelligence`, {
    headers: { authorization: `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString("base64")}` },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new TwilioLookupError(res.status);
  const r = (await res.json()) as { valid?: unknown; line_type_intelligence?: { type?: unknown; carrier_name?: unknown; error_code?: unknown } | null } | null;
  const line = r?.line_type_intelligence;
  return {
    valid: typeof r?.valid === "boolean" ? r.valid : null,
    lineType: typeof line?.type === "string" && line.type ? line.type : null,
    carrier: typeof line?.carrier_name === "string" && line.carrier_name ? line.carrier_name : null,
    errorCode: line?.error_code ? Number(line.error_code) : null,
  };
}

/** Would these rules take the number? A line type Twilio couldn't tell (e.g. error 60601, Canada) is accepted. */
export function phoneVerdict(r: PhoneLookup, rules: PhoneRules): PhoneVerdict {
  if (r.valid === false) return { ok: false, error: PHONE_INVALID };
  if (r.errorCode || !r.lineType) return { ok: true };
  if ((r.lineType === "nonFixedVoip" && rules.blockNonFixedVoip) || (r.lineType === "fixedVoip" && rules.blockFixedVoip)) return { ok: false, error: PHONE_VOIP };
  if ((r.lineType === "landline" && rules.blockLandline) || NON_PERSON_LINES.has(r.lineType)) return { ok: false, error: PHONE_INVALID };
  return { ok: true };
}

/** Twilio Lookup v2 as a form's phone checker. Fails open, so a Twilio hiccup never loses a real lead. */
export function twilioLineTypeChecker(accountSid: string, authToken: string, rules: PhoneRules, timeoutMs = 4000): PhoneChecker {
  return async (e164) => {
    try {
      const r = await twilioLineType(accountSid, authToken, e164, timeoutMs);
      if (r.valid !== false && r.errorCode) console.warn("phone check: no line type; accepting", r.errorCode);
      return phoneVerdict(r, rules);
    } catch (error) {
      console.warn("phone check failed; accepting", (error as Error).message);
      return { ok: true };
    }
  };
}

export const phoneCheckerInput = z.object({
  accountSid: z.string().trim().max(100).optional(),
  authToken: z.string().trim().max(200).optional(),
  enabled: z.boolean(),
  blockNonFixedVoip: z.boolean().default(true),
  blockFixedVoip: z.boolean().default(false),
  blockLandline: z.boolean().default(false),
});

/** Agency owners and admins: save the Twilio account (blank keeps what's saved), the rules, and switch it on or off. */
export async function savePhoneChecker(tx: UserTx, agencyId: string, input: z.input<typeof phoneCheckerInput>) {
  const d = phoneCheckerInput.parse(input);
  const sid = d.accountSid || null;
  const token = d.authToken || null;
  if (sid && !/^AC[0-9a-f]{32}$/i.test(sid)) throw new UserFacingError("Paste the full Account SID. It starts with AC and has 34 characters.");
  if (token && !/^[\x21-\x7e]{20,}$/.test(token)) throw new UserFacingError("Paste the full Auth Token.");
  await guarded(() =>
    tx.execute(
      sql`select app.save_phone_checker(${agencyId}::uuid, 'twilio', ${sid ? encryptSecret(sid) : null}, ${sid ? sid.slice(-4) : null}, ${token ? encryptSecret(token) : null}, ${token ? token.slice(-4) : null}, ${d.enabled}, ${d.blockNonFixedVoip}, ${d.blockFixedVoip}, ${d.blockLandline})`,
    ),
  );
}

/** The agency's phone checker as its settings page shows it (never the Account SID or Auth Token). RLS: team.manage. */
export async function getPhoneChecker(tx: UserTx, agencyId: string) {
  const c = agencyPhoneCheckers;
  const [row] = await tx
    .select({
      provider: c.provider,
      sidHint: c.sidHint,
      tokenHint: c.tokenHint,
      enabled: c.enabled,
      blockNonFixedVoip: c.blockNonFixedVoip,
      blockFixedVoip: c.blockFixedVoip,
      blockLandline: c.blockLandline,
      updatedAt: c.updatedAt,
    })
    .from(c)
    .where(eq(c.agencyId, agencyId));
  return row ?? null;
}

type PhoneCheckerRow = { encrypted_sid: string; encrypted_token: string; block_non_fixed_voip: boolean; block_fixed_voip: boolean; block_landline: boolean };
const openPhoneChecker = (row: PhoneCheckerRow) => ({
  sid: decryptSecret(row.encrypted_sid),
  token: decryptSecret(row.encrypted_token),
  rules: { blockNonFixedVoip: row.block_non_fixed_voip, blockFixedVoip: row.block_fixed_voip, blockLandline: row.block_landline } satisfies PhoneRules,
});

/** For the form submit endpoints (withService): the phone checker of the form's agency, when it's switched on and the form's subaccount uses it. */
export async function formPhoneChecker(serviceTx: UserTx, formId: string): Promise<PhoneChecker | null> {
  if (!/^[0-9a-f-]{36}$/i.test(formId)) return null;
  const [row] = await serviceTx.execute<PhoneCheckerRow>(sql`select * from app.form_phone_checker(${formId}::uuid)`);
  if (!row) return null;
  try {
    const c = openPhoneChecker(row);
    return twilioLineTypeChecker(c.sid, c.token, c.rules);
  } catch (error) {
    console.error("phone checker credentials unreadable", (error as Error).message);
    return null;
  }
}

export type PhoneTestResult = PhoneLookup & { e164: string; accepted: boolean; reason: string | null };

/**
 * "Test a number" on the settings page: one live lookup with the saved account and rules, switched on or not.
 * asPerson runs as the signed-in person: only someone who can read the setting (RLS: team.manage) gets past it.
 * A number the free check refuses is answered without a lookup, as on a form.
 */
export async function testPhoneChecker(
  asPerson: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>,
  service: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>,
  agencyId: string,
  raw: string,
): Promise<PhoneTestResult> {
  if (!(await asPerson((tx) => getPhoneChecker(tx, agencyId)))) throw new UserFacingError("Save your Twilio Account SID and Auth Token first.");
  const local = checkLeadPhoneInput(raw, null);
  if (!local.ok) throw new UserFacingError(`Forms refuse this number with the free check, so Twilio wasn't asked: ${local.error}`);
  const [row] = await service((tx) => tx.execute<PhoneCheckerRow>(sql`select * from app.agency_phone_checker(${agencyId}::uuid)`));
  if (!row) throw new UserFacingError("Save your Twilio Account SID and Auth Token first.");
  let c: ReturnType<typeof openPhoneChecker>;
  try {
    c = openPhoneChecker(row);
  } catch (error) {
    console.error("phone checker credentials unreadable", (error as Error).message);
    throw new UserFacingError("The saved Twilio details can't be read. Paste the Account SID and Auth Token again.");
  }
  let r: PhoneLookup;
  try {
    r = await twilioLineType(c.sid, c.token, local.e164, 8000);
  } catch (error) {
    const status = error instanceof TwilioLookupError ? error.status : 0;
    if (status === 401 || status === 403) throw new UserFacingError("Twilio refused the Account SID or Auth Token. Check them in the Twilio Console and save them again.");
    if (status === 429) throw new UserFacingError("Twilio is getting too many requests from this account. Try again in a minute.");
    throw new UserFacingError(status ? `Twilio answered with an error (${status}). Try again in a minute.` : "Twilio didn't answer. Try again in a minute.");
  }
  const v = phoneVerdict(r, c.rules);
  return { ...r, e164: local.e164, accepted: v.ok, reason: v.ok ? null : v.error };
}

// ── Which subaccounts use the paid checks (docs/FORMS.md "Which subaccounts use the paid checks") ─────────
export const LEAD_CHECK_SCOPES = ["selected", "all"] as const;
export type LeadCheckScope = (typeof LEAD_CHECK_SCOPES)[number];
export type LeadCheckAccount = { id: string; name: string; kind: string; email: boolean; phone: boolean };
export type LeadCheckAccounts = {
  /** null: no key (or Twilio account) saved yet. */
  email: { enabled: boolean; scope: LeadCheckScope } | null;
  phone: { enabled: boolean; scope: LeadCheckScope } | null;
  /** Each live subaccount's own choice, which counts while the scope is "selected". */
  accounts: LeadCheckAccount[];
};

/** Who uses the paid checks, for Agency settings. RLS: the checkers and the choices need team.manage. */
export async function getLeadCheckAccounts(tx: UserTx, agencyId: string): Promise<LeadCheckAccounts> {
  const [m, p, l] = [agencyMailboxCheckers, agencyPhoneCheckers, subAccountLeadChecks];
  const [email] = await tx.select({ enabled: m.enabled, scope: m.scope }).from(m).where(eq(m.agencyId, agencyId));
  const [phone] = await tx.select({ enabled: p.enabled, scope: p.scope }).from(p).where(eq(p.agencyId, agencyId));
  // No choice yet: on for the agency's own workspace, off for clients, as app.lead_check_state decides on submit.
  const accounts = await tx
    .select({
      id: subAccounts.id,
      name: subAccounts.name,
      kind: subAccounts.kind,
      email: sql<boolean>`coalesce(${l.email}, ${subAccounts.kind} = 'internal')`,
      phone: sql<boolean>`coalesce(${l.phone}, ${subAccounts.kind} = 'internal')`,
    })
    .from(subAccounts)
    .leftJoin(l, eq(l.subAccountId, subAccounts.id))
    .where(and(eq(subAccounts.agencyId, agencyId), isNull(subAccounts.deletedAt)))
    .orderBy(asc(sql`${subAccounts.kind} <> 'internal'`), asc(subAccounts.name));
  return { email: (email as LeadCheckAccounts["email"]) ?? null, phone: (phone as LeadCheckAccounts["phone"]) ?? null, accounts };
}

export const leadCheckAccountsInput = z.object({
  /** Left out: stays as it is. */
  emailScope: z.enum(LEAD_CHECK_SCOPES).optional(),
  phoneScope: z.enum(LEAD_CHECK_SCOPES).optional(),
  /** Only the subaccounts to change; a check left out stays as it is. */
  accounts: z.array(z.object({ id: z.uuid(), email: z.boolean().optional(), phone: z.boolean().optional() })).max(2000).default([]),
});

/** Agency owners and admins (team.manage): choose which subaccounts use each paid check. */
export async function saveLeadCheckAccounts(tx: UserTx, agencyId: string, input: z.input<typeof leadCheckAccountsInput>) {
  const d = leadCheckAccountsInput.parse(input);
  await guarded(() => tx.execute(sql`select app.save_lead_check_accounts(${agencyId}::uuid, ${d.emailScope ?? null}, ${d.phoneScope ?? null}, ${JSON.stringify(d.accounts)}::jsonb)`));
}

/** "account_off": on for the agency, not for this subaccount. "agency_off": not set up, or off for the whole agency. */
export type LeadCheckState = "on" | "account_off" | "agency_off";
export type LeadCheckStatus = { email: LeadCheckState; phone: LeadCheckState; canManage: boolean };

/** Whether a subaccount's forms use the paid checks, for people who can edit them (null for anyone else). */
export async function leadCheckStatus(tx: UserTx, subAccountId: string): Promise<LeadCheckStatus | null> {
  const [row] = await tx.execute<{ email: LeadCheckState; phone: LeadCheckState; can_manage: boolean }>(sql`select * from app.lead_check_status(${subAccountId}::uuid)`);
  return row ? { email: row.email, phone: row.phone, canManage: row.can_manage } : null;
}

// ── Phone OTP hook (off by default) ───────────────────────────────────────────────────────
/**
 * A one-time code over WhatsApp or SMS before a form is accepted. Nothing is wired by default:
 * register a provider with setPhoneOtpHook and turn on `verifyPhoneOtp` in a form's settings.
 */
export type PhoneOtpHook = {
  send(e164: string, channel: "whatsapp" | "sms"): Promise<void>;
  verify(e164: string, code: string): Promise<boolean>;
};
let otpHook: PhoneOtpHook | null = null;
export const setPhoneOtpHook = (hook: PhoneOtpHook | null) => void (otpHook = hook);
export const getPhoneOtpHook = () => otpHook;
