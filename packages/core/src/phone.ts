/**
 * Phone numbers: one format everywhere (E.164, e.g. +919876543210) so WhatsApp and calls work.
 * Visitors pick a country (India by default) and type their number the way they're used to.
 * Safe for the browser (no server-only imports).
 */
import { getCountries, getCountryCallingCode, parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js/min";

export type { CountryCode };
export { getCountryCallingCode };
export const DEFAULT_COUNTRY: CountryCode = "IN";

export function isCountryCode(v: unknown): v is CountryCode {
  return typeof v === "string" && (getCountries() as string[]).includes(v.toUpperCase());
}

/** The visitor's country from the hosting header (e.g. x-vercel-ip-country), else India. */
export function countryFromHeader(v: string | null | undefined): CountryCode {
  const c = (v ?? "").trim().toUpperCase();
  return isCountryCode(c) ? c : DEFAULT_COUNTRY;
}

/** The flag emoji for a country code ("IN" → 🇮🇳). */
export const flag = (cc: string) => String.fromCodePoint(...[...cc.toUpperCase()].map((ch) => 0x1f1e6 + ch.charCodeAt(0) - 65));
const names = typeof Intl !== "undefined" && "DisplayNames" in Intl ? new Intl.DisplayNames(["en"], { type: "region" }) : null;

/** Country choices for a dropdown: flag, name and dial code (India first). */
export function countryOptions(): { code: CountryCode; label: string; dial: string }[] {
  const all = getCountries().map((code) => ({ code, label: `${flag(code)} ${names?.of(code) ?? code}`, dial: `+${getCountryCallingCode(code)}`, name: names?.of(code) ?? code }));
  all.sort((a, b) => (a.code === "IN" ? -1 : b.code === "IN" ? 1 : a.name.localeCompare(b.name)));
  return all.map(({ code, label, dial }) => ({ code, label, dial }));
}

export type PhoneResult = { ok: true; e164: string; country: CountryCode } | { ok: false; error: string };

/**
 * Reads what someone typed or pasted ("98765 43210", "098765 43210", "+91 98765 43210",
 * "919876543210") for the chosen country. Indian numbers must be mobiles (10 digits, 6-9 first).
 */
export function normalizePhone(raw: string, country: CountryCode = DEFAULT_COUNTRY): PhoneResult {
  const input = (raw ?? "").trim();
  const digits = input.replace(/\D/g, "");
  if (!digits) return { ok: false, error: "Enter your phone number." };
  let text = input.startsWith("+") || input.startsWith("00") ? `+${digits.replace(/^00/, "")}` : digits;
  const dial = getCountryCallingCode(country);
  // "919876543210" for India: the country code typed without a +.
  if (!text.startsWith("+") && country === "IN" && digits.length === 12 && digits.startsWith("91")) text = `+${digits}`;
  const p = parsePhoneNumberFromString(text, text.startsWith("+") ? undefined : country);
  if (!p) return { ok: false, error: country === "IN" ? "Enter a 10-digit mobile number." : "Enter a valid phone number." };
  const cc = (p.country ?? (p.countryCallingCode === dial ? country : undefined)) as CountryCode | undefined;
  if (p.countryCallingCode === "91") {
    if (!/^[6-9]\d{9}$/.test(p.nationalNumber)) return { ok: false, error: "Enter a 10-digit Indian mobile number (it starts with 6, 7, 8 or 9)." };
    return { ok: true, e164: `+91${p.nationalNumber}`, country: "IN" };
  }
  if (!p.isValid()) return { ok: false, error: "That number doesn't look right. Check the country and the number." };
  return { ok: true, e164: p.number, country: cc ?? country };
}

/**
 * For numbers saved on contacts: numbers with a +country code keep their digits exactly, only
 * spaces, dashes, dots and brackets are removed ("+91 98765 43210" → "+919876543210": one format,
 * found when searching by the digits); others are read as Indian (or `country`) and converted
 * when valid. Returns null to leave it.
 */
export function normalizeStoredPhone(raw: string | null | undefined, country: CountryCode = DEFAULT_COUNTRY): string | null {
  const v = (raw ?? "").trim();
  if (!v) return null;
  if (v.startsWith("+")) {
    const compact = `+${v.slice(1).replace(/[\s\-.()]/g, "")}`;
    return compact !== v && /^\+\d{6,15}$/.test(compact) ? compact : null;
  }
  const r = normalizePhone(v, country);
  return r.ok && r.e164 !== v ? r.e164 : null;
}

/**
 * A phone number someone typed on a public page (booking, checkout, webinar, chat) as it is saved on
 * their contact: in one format (see normalizeStoredPhone), else exactly as typed. Saving it raw would
 * replace the contact's tidy number with "98450 55555".
 */
export function storedPhone(raw: string): string {
  return raw ? (normalizeStoredPhone(raw) ?? raw) : raw;
}
