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

/** Time zones that name one country (the rest of a zone's country comes from its city below). */
const ZONE_COUNTRY: Record<string, CountryCode> = {
  "Asia/Kolkata": "IN", "Asia/Calcutta": "IN", "Asia/Dubai": "AE", "Asia/Muscat": "OM", "Asia/Qatar": "QA", "Asia/Riyadh": "SA", "Asia/Bahrain": "BH", "Asia/Kuwait": "KW",
  "Asia/Karachi": "PK", "Asia/Dhaka": "BD", "Asia/Kathmandu": "NP", "Asia/Colombo": "LK", "Asia/Singapore": "SG", "Asia/Kuala_Lumpur": "MY", "Asia/Bangkok": "TH",
  "Asia/Jakarta": "ID", "Asia/Manila": "PH", "Asia/Ho_Chi_Minh": "VN", "Asia/Hong_Kong": "HK", "Asia/Shanghai": "CN", "Asia/Tokyo": "JP", "Asia/Seoul": "KR", "Asia/Taipei": "TW",
  "Asia/Jerusalem": "IL", "Asia/Tel_Aviv": "IL", "Europe/London": "GB", "Europe/Dublin": "IE", "Europe/Paris": "FR", "Europe/Berlin": "DE", "Europe/Madrid": "ES", "Europe/Rome": "IT",
  "Europe/Amsterdam": "NL", "Europe/Brussels": "BE", "Europe/Zurich": "CH", "Europe/Vienna": "AT", "Europe/Stockholm": "SE", "Europe/Oslo": "NO", "Europe/Copenhagen": "DK",
  "Europe/Helsinki": "FI", "Europe/Warsaw": "PL", "Europe/Lisbon": "PT", "Europe/Athens": "GR", "Europe/Istanbul": "TR", "Europe/Moscow": "RU", "Europe/Prague": "CZ",
  "Africa/Johannesburg": "ZA", "Africa/Lagos": "NG", "Africa/Nairobi": "KE", "Africa/Cairo": "EG", "Pacific/Auckland": "NZ", "America/Sao_Paulo": "BR", "America/Mexico_City": "MX",
  "America/Argentina/Buenos_Aires": "AR", "America/Bogota": "CO", "America/Lima": "PE", "America/Santiago": "CL",
};
const ZONE_PREFIX: [string, CountryCode][] = [["Australia/", "AU"], ["Canada/", "CA"], ["US/", "US"]];
const CANADA = /^America\/(Toronto|Vancouver|Edmonton|Winnipeg|Halifax|St_Johns|Regina|Montreal)$/;
const USA = /^America\/(New_York|Chicago|Denver|Phoenix|Los_Angeles|Anchorage|Detroit|Boise|Indiana\/.+|Kentucky\/.+)$|^Pacific\/Honolulu$/;

/**
 * The country a client account's time zone points to (docs/FORMS.md "Phone country"): Asia/Kolkata → India. Null when
 * the zone doesn't name one country (UTC, Etc/…), so the caller falls back to something else.
 */
export function countryFromTimeZone(tz: string | null | undefined): CountryCode | null {
  const z = (tz ?? "").trim();
  if (!z) return null;
  if (ZONE_COUNTRY[z]) return ZONE_COUNTRY[z]!;
  if (CANADA.test(z)) return "CA";
  if (USA.test(z)) return "US";
  return ZONE_PREFIX.find(([p]) => z.startsWith(p))?.[1] ?? null;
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

/**
 * A buyer's number for a payment gateway's pop-up, in full: "+" and the country code once, digits only
 * ("+919876543210"). Repairs a country code that's there twice ("+91 +91 98765…", "+91919876543210") or a leading 0 after it
 * ("+91 098765…"). "" when it can't be a phone number, so the gateway asks instead of showing a wrong one.
 */
export function gatewayE164(raw: string | null | undefined, country: CountryCode = DEFAULT_COUNTRY): string {
  const v = (raw ?? "").trim();
  if (!v) return "";
  const r = normalizePhone(v, country);
  if (r.ok) return r.e164;
  const digits = v.replace(/\D/g, "").replace(/^00/, "");
  // The country code typed twice: drop the first copy, for the number's own country and the default one.
  for (const cc of new Set([phoneDial(digits), getCountryCallingCode(country)])) {
    if (!cc || !digits.startsWith(cc)) continue;
    let rest = digits;
    while (rest.startsWith(cc)) {
      rest = rest.slice(cc.length);
      const again = normalizePhone(`+${cc}${rest.replace(/^0+/, "")}`, country);
      if (again.ok) return again.e164;
    }
  }
  return "";
}

/** The dialling code a string of digits starts with (null: none). */
function phoneDial(digits: string): string | null {
  for (const n of [1, 2, 3]) if (getCountries().some((c) => getCountryCallingCode(c) === digits.slice(0, n))) return digits.slice(0, n);
  return null;
}

/**
 * A saved number as people read it: "+919876543210" → "+91 98765 43210", "+14155550123" → "+1 415 555 0123".
 * Anything that isn't a valid +country number is shown exactly as saved.
 */
export function formatPhone(raw: string | null | undefined): string {
  const v = (raw ?? "").trim();
  if (!v.startsWith("+")) return v;
  const p = parsePhoneNumberFromString(v);
  return p?.isValid() ? p.formatInternational() : v;
}

/** The country of a full number ("+919876543210" or "919876543210" → "IN"); null when it isn't a valid number. */
export function phoneCountry(raw: string | null | undefined): CountryCode | null {
  const digits = (raw ?? "").replace(/\D/g, "");
  if (digits.length < 6) return null;
  const p = parsePhoneNumberFromString(`+${digits}`);
  return p?.isValid() && p.country ? p.country : null;
}

/** A saved or typed number in full (+919876543210), read with `country` when it has no country code; null when it can't be one. */
export function teamPhone(raw: string | null | undefined, country: CountryCode = DEFAULT_COUNTRY): string | null {
  const v = (raw ?? "").trim();
  if (!v || !/^\+?[\d\s().-]+$/.test(v)) return null;
  const first = normalizePhone(v, country);
  if (first.ok) return first.e164;
  const digits = v.replace(/\D/g, "");
  if (!v.startsWith("+") && digits.length < 11) return null;
  const full = normalizePhone(`+${digits}`, country);
  return full.ok ? full.e164 : null;
}
