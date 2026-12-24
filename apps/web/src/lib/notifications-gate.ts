import "server-only";
import { pushPublicKey } from "@asr/core";
import { cookies } from "next/headers";
import { nativeApp } from "@/lib/native-app";
import { getImpersonation } from "@/lib/session";

/** Set by the e2e suite on the tests that check the gate (only read when NOTIFICATIONS_GATE=e2e). */
export const E2E_GATE_COOKIE = "asr-e2e-notifications-gate";

/**
 * The server's push key when the notifications gate applies to this page view (docs/COMM-HUB.md "Notifications are
 * required"), else null: not without push set up on the server, not for platform staff, and not during "log in as"
 * (the device would be saved for the person being viewed), and not in the ASR CRM phone app, which has its own push and
 * where the App Store doesn't let an app require it (docs/MOBILE-APP.md). NOTIFICATIONS_GATE=off turns it off; =e2e turns it on only
 * for a request with the e2e cookie, so the rest of the suite isn't stopped by it.
 */
export async function notificationsGateKey(level: string): Promise<string | null> {
  const key = pushPublicKey();
  if (!key || level === "platform_admin") return null;
  const mode = process.env.NOTIFICATIONS_GATE?.trim();
  if (mode === "off") return null;
  if (mode === "e2e" && (await cookies()).get(E2E_GATE_COOKIE)?.value !== "on") return null;
  if (await nativeApp()) return null;
  if (await getImpersonation()) return null;
  return key;
}
