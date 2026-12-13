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

/** The agency or client account last open in this browser (`/agency/<id>` or `/s/<id>`), for My profile's way back. */
export const LAST_WORKSPACE_COOKIE = "asr_last_ws";

/** The remembered workspace's kind and id, or null for anything that isn't exactly one of the two paths. */
export function readLastWorkspace(raw: string | undefined): { kind: "agency" | "s"; id: string; href: string } | null {
  let v = raw ?? "";
  try {
    v = decodeURIComponent(v);
  } catch {
    return null;
  }
  const m = /^\/(agency|s)\/([0-9a-f-]{36})$/i.exec(v);
  return m ? { kind: m[1] as "agency" | "s", id: m[2]!.toLowerCase(), href: v } : null;
}
