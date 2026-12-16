import { verifyAuthHook, type AuthHookPayload } from "@asr/core";
import { deliverAuthEmails } from "@/lib/auth-email-delivery";

export const dynamic = "force-dynamic";

const fail = (status: number, message: string) => Response.json({ error: { http_code: status, message } }, { status });

/**
 * Supabase Auth "Send Email Hook" (docs/ARCHITECTURE.md "Branded sign-in emails"): Supabase calls this instead of
 * sending its own emails. Signed with SEND_EMAIL_HOOK_SECRET. Only a white-label agency (its own app domain is active,
 * not the platform's agency) with a verified default sending domain brands them: its name, logo and colour, from
 * noreply@<that domain> through Amazon SES, with links on its app domain (even when the sign-in started on the
 * platform's address). Which agency: the one whose app domain the sign-in started on, else the single white-label agency
 * the person works in or was invited to. Everyone else, and anyone whose branded email SES refuses, gets ASR Media Pro's
 * email from the platform's address with links on the platform.
 */
export async function POST(request: Request) {
  const secret = process.env.SEND_EMAIL_HOOK_SECRET;
  if (!secret) return fail(503, "Send email hook is not set up");
  const body = await request.text();
  const ok = verifyAuthHook(secret, { id: request.headers.get("webhook-id"), timestamp: request.headers.get("webhook-timestamp"), signature: request.headers.get("webhook-signature") }, body);
  if (!ok) return fail(401, "Bad signature");

  let payload: AuthHookPayload;
  try {
    payload = JSON.parse(body) as AuthHookPayload;
    if (!payload?.email_data?.email_action_type || !payload.user) throw new Error("shape");
  } catch {
    return fail(400, "Bad payload");
  }

  const sent = await deliverAuthEmails(payload, new URL(request.url).origin);
  if (!sent.ok) return fail(sent.status, sent.message);
  return Response.json({});
}
