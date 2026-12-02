import "server-only";
import { requestOrigin } from "./actions";

/**
 * The app's main address (APP_URL, e.g. https://crm.asrmediapro.com) for links that leave the
 * browser: invitation emails, the MCP connector address, sign-up confirmation links. Falls back to
 * the address of the current request when APP_URL isn't set.
 */
export async function appUrl(): Promise<string> {
  const configured = (process.env.APP_URL ?? "").trim().replace(/\/+$/, "");
  return /^https?:\/\/[^/\s]+$/.test(configured) ? configured : requestOrigin();
}
