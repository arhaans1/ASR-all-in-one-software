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

// ── Typos of the big providers (arhaans@gmaio.com) ─────────────────────────────────────────
// Typo domains like gmaio.com often have real mail servers (they're registered to catch mistyped
// mail), so the MX check lets them through. These checks need no network and run in the browser
// and on the server.

/** The providers we spot lookalikes of: their name, the endings they really use, and the usual one. */
const TYPO_PROVIDERS: { label: string; rests: readonly string[]; single: boolean }[] = [
  { label: "gmail", rests: ["com"], single: true },
  { label: "googlemail", rests: ["com"], single: true },
  { label: "yahoo", rests: ["com", "co.in", "in", "co.uk"], single: false },
  { label: "ymail", rests: ["com"], single: true },
  { label: "hotmail", rests: ["com", "co.in", "co.uk"], single: false },
  { label: "outlook", rests: ["com", "in"], single: false },
  { label: "live", rests: ["com", "in"], single: false },
  { label: "icloud", rests: ["com"], single: true },
  { label: "rediffmail", rests: ["com"], single: true },
  { label: "protonmail", rests: ["com"], single: true },
];

/** Common misspellings, including ones too far off (or too short) for the distance check. */
export const EMAIL_TYPO_LABELS: Readonly<Record<string, string>> = {
  gmaio: "gmail", gmial: "gmail", gmai: "gmail", gnail: "gmail", gmal: "gmail", gmil: "gmail", gamil: "gmail", gmali: "gmail",
  gmaul: "gmail", gmeil: "gmail", gmaill: "gmail", gmails: "gmail", gemail: "gmail", gimail: "gmail", gmsil: "gmail", gmaik: "gmail",
  gmaol: "gmail", gmqil: "gmail", gmajl: "gmail", gmall: "gmail", gmailc: "gmail", gmaiil: "gmail", ggmail: "gmail", gmaim: "gmail", gail: "gmail",
  yaho: "yahoo", yahooo: "yahoo", yhoo: "yahoo", yahho: "yahoo", yaoo: "yahoo", yahoi: "yahoo", yahop: "yahoo", yhaoo: "yahoo", yahu: "yahoo", yahol: "yahoo",
  hotmial: "hotmail", hotmal: "hotmail", hotmil: "hotmail", hotmai: "hotmail", homail: "hotmail", hotmaill: "hotmail", hotamil: "hotmail", hormail: "hotmail",
  hotnail: "hotmail", hoymail: "hotmail", htmail: "hotmail", hitmail: "hotmail", hotmali: "hotmail", hotmeil: "hotmail",
  outlok: "outlook", outloo: "outlook", otlook: "outlook", outlook0: "outlook", outllok: "outlook", outlooj: "outlook", oulook: "outlook", outook: "outlook", putlook: "outlook",
  lve: "live", liv: "live", livr: "live", livw: "live",
  iclod: "icloud", icould: "icloud", iclud: "icloud", icoud: "icloud", icloude: "icloud", iclould: "icloud", icliud: "icloud",
  rediffmal: "rediffmail", redifmail: "rediffmail", rediffmial: "rediffmail", rediffmil: "rediffmail", redifffmail: "rediffmail", reddifmail: "rediffmail", rediff: "rediffmail",
};

/** Endings typed instead of .com. */
const TLD_TYPOS = new Set(["con", "cm", "om", "co", "cmo", "ocm", "vom", "xom", "comm", "coom", "ccom", "cim", "cpm", "cam", "c0m", "comn", "cpom", "com.com", "cok", "coim", "cxom", "dom"]);

/** Real providers whose names sit close to a big one (mail.com is one letter from gmail.com). Never flagged. */
const REAL_LOOKALIKES = new Set(["mail.com", "email.com", "gmx.com", "gmx.net", "gmx.de", "aol.com", "cloud.com", "yandex.com", "mail.ru", "hey.com", "fastmail.com", "tutanota.com", "web.de", "live.ca", "love.com"]);

/** Edit distance with swapped neighbours counting as one edit (gmial → gmail is 1). */
export function typoDistance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i]![j] = Math.min(d[i]![j]!, d[i - 2]![j - 2]! + 1);
    }
  }
  return d[a.length]![b.length]!;
}

/**
 * The provider domain a lookalike was probably meant to be (gmaio.com → gmail.com, gmail.con →
 * gmail.com, hotmial.co.in → hotmail.co.in), or null. Real domains are never touched: the
 * mainstream list, a few real providers with similar names, and a big provider's other countries
 * (yahoo.co.id, outlook.de).
 */
export function suggestEmailDomain(rawDomain: string): string | null {
  const domain = (rawDomain ?? "").trim().toLowerCase().replace(/\.+$/, "");
  if (!domain || MAINSTREAM_EMAIL_DOMAINS.has(domain) || REAL_LOOKALIKES.has(domain)) return null;
  const dot = domain.indexOf(".");
  if (dot < 1) return null;
  const label = domain.slice(0, dot);
  const rest = domain.slice(dot + 1);
  const restTypo = TLD_TYPOS.has(rest);
  const provider = (name: string) => TYPO_PROVIDERS.find((p) => p.label === name);
  const withRest = (p: (typeof TYPO_PROVIDERS)[number]) => `${p.label}.${p.rests.includes(rest) ? rest : p.rests[0]}`;

  // The right name with a wrong ending: gmail.con, gmail.co.in (Gmail only uses .com), yahoo.cm.
  const exact = provider(label);
  if (exact) return restTypo || (exact.single && rest !== exact.rests[0]) ? withRest(exact) : null;

  // A known misspelling, or a name one or two edits away (one for short names, none for "live").
  const known = EMAIL_TYPO_LABELS[label];
  const candidates = known ? [provider(known)!] : TYPO_PROVIDERS.filter((p) => p.label.length >= 5 && typoDistance(label, p.label) <= (p.label.length >= 7 ? 2 : 1));
  // The ending must be one the provider uses, or .com mistyped; otherwise it's probably a real domain.
  const hit = candidates.find((p) => p.rests.includes(rest) || restTypo || (p.single && rest.startsWith("com")));
  return hit ? withRest(hit) : null;
}

/** "name@gmail.com" for a lookalike address (the part before @ kept as typed), or null. */
export function suggestEmail(raw: string): string | null {
  const email = (raw ?? "").trim();
  const at = email.lastIndexOf("@");
  if (at < 1) return null;
  const fixed = suggestEmailDomain(email.slice(at + 1));
  return fixed ? `${email.slice(0, at)}@${fixed}` : null;
}

export const emailTypoError = (suggestion: string) => `Did you mean ${suggestion}?`;

/** Lead validation's typo check: a lookalike of a big provider is turned away with the fix. */
export function checkEmailTypo(raw: string): { ok: true } | { ok: false; error: string; suggestion: string } {
  const suggestion = suggestEmail(raw);
  return suggestion ? { ok: false, error: emailTypoError(suggestion.toLowerCase()), suggestion: suggestion.toLowerCase() } : { ok: true };
}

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
