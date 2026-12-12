/**
 * The cookie in which agency and client-account screens remember the installed app's branding (the manifest link's
 * query: name, colour, logo path; nothing private), so the sign-in page keeps the same icon and name
 * (docs/ARCHITECTURE.md "Installed app branding"). Shared by the client component that writes it and the page that reads it.
 */
export const APP_BRAND_COOKIE = "asr_app_brand";

/** The stored query, whether or not the cookie value arrives still URL-encoded. */
export function readAppBrandCookie(raw: string | undefined): string {
  if (!raw) return "";
  if (raw.includes("=")) return raw;
  try {
    return decodeURIComponent(raw);
  } catch {
    return "";
  }
}
