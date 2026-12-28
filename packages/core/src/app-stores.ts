/** The ASR CRM phone app's store pages (docs/MOBILE-APP.md). Safe in the browser. */
export const IOS_APP_STORE_URL = "https://apps.apple.com/app/asr-crm/id6851807160";

/** A Google Play listing address, or null: anything else (unset, a typo, another site) counts as not published yet. */
export function playStoreUrl(raw: string | null | undefined): string | null {
  const v = (raw ?? "").trim();
  return /^https:\/\/play\.google\.com\/store\/apps\/details\?\S+$/.test(v) ? v : null;
}
