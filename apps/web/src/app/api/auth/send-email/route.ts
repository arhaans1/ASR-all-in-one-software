import { authEmails, authEmailSender, authLinkTarget, resolveAppDomain, sendAuthEmail, verifyAuthHook, type AuthEmailSender, type AuthHookPayload, type EmailBrand } from "@asr/core";
import { getDatabase, withAnon, withService } from "@asr/db";

export const dynamic = "force-dynamic";

const fail = (status: number, message: string) => Response.json({ error: { http_code: status, message } }, { status });

/**
 * Supabase Auth "Send Email Hook" (docs/ARCHITECTURE.md "Branded sign-in emails"): Supabase calls this
 * instead of sending its own emails. Signed with SEND_EMAIL_HOOK_SECRET. Sign-ins that started on an agency's app
 * domain get the agency's name, logo and colour, and their links open on that domain; people who work in one agency
 * (its team or client accounts) or were invited by it get its look too. With the agency's verified sending domain the
 * email comes from noreply@<that domain> (Amazon SES), else from the platform's address with the agency's name.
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
  let hostAgencyId: string | null = null;
  let redirectHost = "";
  try {
    redirectHost = new URL(payload.email_data.redirect_to ?? "").host.toLowerCase();
  } catch {
    /* none */
  }
  const db = getDatabase();
  if (redirectHost && !trusted.includes(redirectHost)) {
    const agency = await withAnon(db, (tx) => resolveAppDomain(tx, redirectHost)).catch(() => null);
    if (agency) {
      brand = { name: agency.name, logoUrl: agency.logoUrl, primaryColor: agency.primaryColor };
      hostAgencyId = agency.agencyId;
      trusted.push(redirectHost);
    }
  }
  // The agency's look and sending domain: the app domain's agency, else the one the person works in or was invited to.
  let sender: AuthEmailSender | null = null;
  try {
    sender = await withService(db, (tx) => authEmailSender(tx, { userId: payload.user.id, email: payload.user.email, agencyId: hostAgencyId }));
  } catch (error) {
    console.warn("auth email: agency lookup failed", error instanceof Error ? error.message : error);
  }
  if (!brand && sender?.brand) brand = sender.brand;
  else if (brand && sender?.brand?.logoDarkUrl) brand = { ...brand, logoDarkUrl: sender.brand.logoDarkUrl };

  const emails = authEmails(payload, authLinkTarget(payload.email_data.redirect_to, platformOrigin, trusted), brand);
  try {
    for (const e of emails) {
      const sent = await sendAuthEmail(e, brand ? (sender?.domain ?? null) : null);
      if (sent.id === null) return fail(503, "Platform email is not set up");
    }
  } catch (error) {
    console.error("auth email failed", payload.email_data.email_action_type, error instanceof Error ? error.message : error);
    return fail(500, "The email couldn't be sent");
  }
  return Response.json({});
}
