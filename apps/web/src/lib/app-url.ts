import "server-only";
import { agencyAppOrigin } from "@asr/core";
import { requestOrigin } from "./actions";

/**
 * The app's main address (APP_URL, e.g. https://crm.asrmediapro.com) for links that leave the
 * browser: invitation emails, the MCP connector address, sign-up confirmation links. Falls back to
 * the address of the current request when APP_URL isn't set. Pass the agency's branding to use its
 * own app domain (white-label) once that's live.
 */
export async function appUrl(agencyBranding?: Record<string, unknown> | null): Promise<string> {
  const own = agencyAppOrigin(agencyBranding);
  if (own) return own;
  const configured = (process.env.APP_URL ?? "").trim().replace(/\/+$/, "");
  return /^https?:\/\/[^/\s]+$/.test(configured) ? configured : requestOrigin();
}
