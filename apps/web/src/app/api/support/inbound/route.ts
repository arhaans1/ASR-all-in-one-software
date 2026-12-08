import { handleResendInbound } from "@asr/core";
import { getDatabase, withService, type UserTx } from "@asr/db";

export const dynamic = "force-dynamic";

/**
 * Replies to support emails, received by Resend (docs/SUPPORT.md "Email"). Resend posts email.received here, signed
 * with RESEND_INBOUND_SECRET; only signed reply addresses on SUPPORT_EMAIL_DOMAIN are added to their tickets. A 5xx
 * makes Resend retry.
 */
export async function POST(request: Request) {
  const raw = await request.text();
  if (raw.length > 200_000) return new Response("Too large", { status: 413 });
  const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(getDatabase(), fn);
  const outcome = await handleResendInbound(run, raw, {
    id: request.headers.get("svix-id") ?? request.headers.get("webhook-id"),
    timestamp: request.headers.get("svix-timestamp") ?? request.headers.get("webhook-timestamp"),
    signature: request.headers.get("svix-signature") ?? request.headers.get("webhook-signature"),
  });
  if (outcome === "invalid") return new Response("Forbidden", { status: 403 });
  return new Response(null, { status: 204 });
}
