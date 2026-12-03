/**
 * Lead validation, server side (docs/FORMS.md "Lead validation"): the syntax check again, the
 * disposable-domain blocklist, a DNS MX lookup (the domain must receive mail), and, when the agency
 * set one up, a paid mailbox checker. Phone numbers: libphonenumber-js plus the junk check.
 */
import { resolveMx as dnsResolveMx } from "node:dns/promises";
import { agencyMailboxCheckers, type UserTx } from "@asr/db";
import { isDisposableEmailDomain } from "disposable-email-domains-js";
import { eq, sql } from "drizzle-orm";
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

/** For the form submit endpoint (withService): the checker of the form's agency, when it's switched on. */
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
