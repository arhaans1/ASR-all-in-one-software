/**
 * Lead validation on public forms (docs/FORMS.md "Lead validation"): the checks that need no
 * network, safe for the browser. The server repeats them and adds the DNS and blocklist checks
 * (lead-check-server.ts).
 */
import { DEFAULT_COUNTRY, normalizePhone, type CountryCode, type PhoneResult } from "./phone";

export type CheckResult = { ok: true } | { ok: false; error: string };

/**
 * Mainstream mailbox providers, accepted without a DNS lookup: Gmail, Yahoo, Hotmail / Outlook /
 * Live, iCloud, Proton, Zoho and Rediffmail, with their usual regional domains.
 */
export const MAINSTREAM_EMAIL_DOMAINS: ReadonlySet<string> = new Set([
  "gmail.com", "googlemail.com",
  "yahoo.com", "yahoo.co.in", "yahoo.in", "yahoo.co.uk", "ymail.com", "rocketmail.com",
  "hotmail.com", "hotmail.co.in", "hotmail.co.uk", "outlook.com", "outlook.in", "live.com", "live.in", "msn.com",
  "icloud.com", "me.com", "mac.com",
  "proton.me", "protonmail.com", "pm.me",
  "zoho.com", "zohomail.com", "zohomail.in",
  "rediffmail.com",
]);

const LOCAL = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/i;
const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/i;

/** The address in lower case and its domain, or why it isn't a valid address. */
export function parseEmail(raw: string): { ok: true; email: string; domain: string } | { ok: false; error: string } {
  const email = (raw ?? "").trim().toLowerCase();
  if (!email) return { ok: false, error: "Enter your email address." };
  const at = email.lastIndexOf("@");
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  const labels = domain.split(".");
  const tld = labels[labels.length - 1] ?? "";
  if (
    at < 1 || email.length > 254 || local.length > 64 || !LOCAL.test(local) ||
    labels.length < 2 || !labels.every((l) => LABEL.test(l)) || !/^[a-z]{2,24}$|^xn--[a-z0-9-]{2,59}$/.test(tld)
  ) {
    return { ok: false, error: "Enter a valid email address, like name@example.com." };
  }
  return { ok: true, email, domain };
}

export const isMainstreamEmailDomain = (domain: string) => MAINSTREAM_EMAIL_DOMAINS.has(domain.toLowerCase());

/** Obvious junk: every digit the same (9999999999), or a run up or down (1234567890, 9876543210). */
export function isJunkNumber(digits: string): boolean {
  const d = digits.replace(/\D/g, "");
  if (d.length < 6) return false;
  if (/^(\d)\1+$/.test(d)) return true;
  const steps = new Set<number>();
  for (let i = 1; i < d.length; i++) steps.add((Number(d[i]) - Number(d[i - 1]) + 10) % 10);
  return steps.size === 1 && (steps.has(1) || steps.has(9));
}

/**
 * A phone number for a lead: valid for its country (a mobile for India, as normalizePhone already
 * requires) and not obvious junk.
 */
export function checkLeadPhone(raw: string, country: CountryCode = DEFAULT_COUNTRY): PhoneResult {
  const r = normalizePhone(raw, country);
  if (!r.ok) return r;
  const national = r.e164.startsWith("+91") ? r.e164.slice(3) : r.e164.replace(/^\+/, "");
  if (isJunkNumber(national) || isJunkNumber(r.e164.slice(-10))) return { ok: false, error: "That doesn't look like a real number. Enter the number you use." };
  return r;
}
