/**
 * The check on a phone number the team types on a contact: digits, spaces, +, - and brackets, 7 to 15 digits. Kept apart
 * from ./phone so forms can use it without the countries' phone data. Safe for the browser.
 */
export const TYPED_PHONE_ERROR = "Enter a valid phone number: digits only, with spaces, +, - or brackets if you like (at least 7 digits).";

/** What's wrong with a typed phone number, or null when it's fine (or left empty). */
export function typedPhoneError(raw: string | null | undefined): string | null {
  const v = (raw ?? "").trim();
  if (!v) return null;
  const digits = v.replace(/\D/g, "").length;
  return /^[\d\s+\-()[\]]+$/.test(v) && digits >= 7 && digits <= 15 ? null : TYPED_PHONE_ERROR;
}
