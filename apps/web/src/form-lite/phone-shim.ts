import { parsePhoneNumberFromString as parseWith, type CountryCode, type MetadataJson } from "libphonenumber-js/core";
import DIAL from "asr:dial-codes";

/**
 * libphonenumber-js/min for the light form (scripts/build-form-lite.mjs swaps it in for @asr/core/phone): countries and
 * dial codes come from a small built-in table, and the full metadata (the big part) is fetched once a phone field gets focus (phone-focus.ts).
 * Until it arrives, numbers get a rough check (the server checks them again), so typing is never blocked.
 */
export type { CountryCode };

let meta: MetadataJson | null = null;
let loading: Promise<void> | null = null;

export function loadPhoneMetadata(): Promise<void> {
  loading ??= fetch(__ASR_PHONE_META__)
    .then((r) => (r.ok ? r.json() : null))
    .then((m: MetadataJson | null) => {
      if (m) meta = m;
    })
    .catch(() => undefined);
  return loading;
}

export function getCountries(): CountryCode[] {
  return Object.keys(DIAL) as CountryCode[];
}

export function getCountryCallingCode(country: CountryCode): string {
  const dial = DIAL[country];
  if (!dial) throw new Error(`Unknown country: ${country}`);
  return dial;
}

type Rough = { country?: CountryCode; countryCallingCode: string; nationalNumber: string; number: string; isValid(): boolean };

export function parsePhoneNumberFromString(text: string, country?: CountryCode) {
  return meta ? parseWith(text, { defaultCountry: country }, meta) : rough(text, country);
}

/** Before the metadata arrives: split off the dial code (they're prefix-free) and check the length. */
function rough(text: string, country?: CountryCode): Rough | undefined {
  const digits = text.replace(/\D/g, "");
  let cc: string | undefined;
  let national = "";
  let c: CountryCode | undefined;
  if (text.startsWith("+")) {
    const codes = new Set(Object.values(DIAL));
    for (const len of [1, 2, 3]) {
      if (codes.has(digits.slice(0, len))) {
        cc = digits.slice(0, len);
        national = digits.slice(len);
        break;
      }
    }
  } else if (country && DIAL[country]) {
    cc = DIAL[country];
    national = digits.replace(/^0+/, "");
    c = country;
  }
  if (!cc || national.length < 4 || national.length > 14) return undefined;
  return { country: c, countryCallingCode: cc, nationalNumber: national, number: `+${cc}${national}`, isValid: () => national.length >= 6 };
}
