import { authEmails, authLinkTarget, resolveAppDomain, sendPlatformEmail, verifyAuthHook, type AuthHookPayload, type EmailBrand } from "@asr/core";
import { getDatabase, withAnon } from "@asr/db";

export const dynamic = "force-dynamic";

const fail = (status: number, message: string) => Response.json({ error: { http_code: status, message } }, { status });

/**
 * Supabase Auth "Send Email Hook" (docs/ARCHITECTURE.md "Branded sign-in emails"): Supabase calls this
 * instead of sending its own emails. Signed with SEND_EMAIL_HOOK_SECRET; sign-ins that started on an
 * agency's app domain get the agency's name, logo and colour, and their links open on that domain.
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
  const trusted = [new URL(platformOrigin).host.toLowerCase()];
  let brand: EmailBrand | null = null;
  let redirectHost = "";
  try {
    redirectHost = new URL(payload.email_data.redirect_to ?? "").host.toLowerCase();
  } catch {
    /* none */
  }
  if (redirectHost && !trusted.includes(redirectHost)) {
    const agency = await withAnon(getDatabase(), (tx) => resolveAppDomain(tx, redirectHost)).catch(() => null);
    if (agency) {
      brand = { name: agency.name, logoUrl: agency.logoUrl, primaryColor: agency.primaryColor };
      trusted.push(redirectHost);
    }
  }

  const emails = authEmails(payload, authLinkTarget(payload.email_data.redirect_to, platformOrigin, trusted), brand);
  try {
    for (const e of emails) {
      const id = await sendPlatformEmail(e);
      if (id === null) return fail(503, "Platform email is not set up");
    }
  } catch (error) {
    console.error("auth email failed", payload.email_data.email_action_type, error instanceof Error ? error.message : error);
    return fail(500, "The email couldn't be sent");
  }
  return Response.json({});
}
