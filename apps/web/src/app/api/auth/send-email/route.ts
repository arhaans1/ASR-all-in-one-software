import { authEmails, authEmailSender, authLinkTarget, resolveAppDomain, sendAuthEmail, verifyAuthHook, type AuthEmailSender, type AuthHookPayload } from "@asr/core";
import { getDatabase, withAnon, withService } from "@asr/db";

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

  const appUrl = (process.env.APP_URL ?? "").trim().replace(/\/+$/, "");
  const platformOrigin = /^https?:\/\/[^/\s]+$/.test(appUrl) ? appUrl : new URL(request.url).origin;
  const platformHost = new URL(platformOrigin).host.toLowerCase();
  const redirectTo = payload.email_data.redirect_to;
  let redirectHost = "";
  try {
    redirectHost = new URL(redirectTo ?? "").host.toLowerCase();
  } catch {
    /* none */
  }
  const db = getDatabase();
  // Started on an agency's (active) app domain: that agency wins.
  let hostAgencyId: string | null = null;
  if (redirectHost && redirectHost !== platformHost) {
    const agency = await withAnon(db, (tx) => resolveAppDomain(tx, redirectHost)).catch(() => null);
    if (agency) hostAgencyId = agency.agencyId;
  }
  let sender: AuthEmailSender | null = null;
  try {
    sender = await withService(db, (tx) => authEmailSender(tx, { userId: payload.user.id, email: payload.user.email, agencyId: hostAgencyId }));
  } catch (error) {
    console.warn("auth email: agency lookup failed", error instanceof Error ? error.message : error);
  }

  // The page to land on comes from redirect_to when it's on the platform or a known app domain; the link's host is
  // always ours: the white-label agency's app domain when branded, else the platform (never anything from the request).
  const known = [platformHost, ...(hostAgencyId ? [redirectHost] : []), ...(sender ? [sender.appDomain] : [])];
  const { next } = authLinkTarget(redirectTo, platformOrigin, known);
  const asr = authEmails(payload, { origin: platformOrigin, next }, null);
  const emails = sender ? authEmails(payload, { origin: `https://${sender.appDomain}`, next }, sender.brand) : asr;
  try {
    for (const [i, e] of emails.entries()) {
      const sent = await sendAuthEmail(e, sender?.domain ?? null, {}, sender ? asr[i] : undefined);
      if (sent.id === null) return fail(503, "Platform email is not set up");
    }
  } catch (error) {
    console.error("auth email failed", payload.email_data.email_action_type, error instanceof Error ? error.message : error);
    return fail(500, "The email couldn't be sent");
  }
  return Response.json({});
}
