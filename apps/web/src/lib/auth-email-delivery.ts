import "server-only";
import { authEmailBrand, authEmails, authEmailSender, authLinkTarget, resolveAppDomain, sendAuthEmail, type AuthEmailSender, type AuthHookPayload } from "@asr/core";
import { getDatabase, withAnon, withService } from "@asr/db";

export type AuthEmailDelivery = { ok: true } | { ok: false; status: number; message: string };

/**
 * Sends the sign-in emails for one Supabase Auth event (docs/ARCHITECTURE.md "Branded sign-in emails"). Used by the
 * Send Email Hook and by the MCP connector's request_email_change (which gets its tokens from admin generate_link).
 * Only a white-label agency (its own app domain is active, not the platform's agency) with a verified default sending
 * domain brands them: its name, logo and colour, from noreply@<that domain> through Amazon SES, with links on its app
 * domain. Which agency: the one whose app domain the sign-in started on, else the single white-label agency the person
 * works in or was invited to. Any other agency's people (app.auth_email_brand: the one agency they work in or were
 * invited to), and a white-label agency's people whose branded email SES refuses, get that agency's name, logo and
 * colour from the platform's address, links on the platform. Everyone else gets ASR Media Pro's email.
 */
export async function deliverAuthEmails(payload: AuthHookPayload, requestOrigin: string): Promise<AuthEmailDelivery> {
  const appUrl = (process.env.APP_URL ?? "").trim().replace(/\/+$/, "");
  const platformOrigin = /^https?:\/\/[^/\s]+$/.test(appUrl) ? appUrl : requestOrigin;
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
  // Not white label: still the agency's name, logo and colour (from the platform's address, links on the platform).
  let brand = sender?.brand ?? null;
  if (!brand) {
    try {
      brand = await withService(db, (tx) => authEmailBrand(tx, { userId: payload.user.id, email: payload.user.email, agencyId: hostAgencyId }));
    } catch (error) {
      console.warn("auth email: brand lookup failed", error instanceof Error ? error.message : error);
    }
  }

  // The page to land on comes from redirect_to when it's on the platform or a known app domain; the link's host is
  // always ours: the white-label agency's app domain when branded, else the platform (never anything from the request).
  const known = [platformHost, ...(hostAgencyId ? [redirectHost] : []), ...(sender ? [sender.appDomain] : [])];
  const { next } = authLinkTarget(redirectTo, platformOrigin, known);
  const asr = authEmails(payload, { origin: platformOrigin, next }, brand);
  const emails = sender ? authEmails(payload, { origin: `https://${sender.appDomain}`, next }, sender.brand) : asr;
  try {
    for (const [i, e] of emails.entries()) {
      const sent = await sendAuthEmail(e, sender?.domain ?? null, {}, sender ? asr[i] : undefined);
      if (sent.id === null) return { ok: false, status: 503, message: "Platform email is not set up" };
    }
  } catch (error) {
    console.error("auth email failed", payload.email_data.email_action_type, error instanceof Error ? error.message : error);
    return { ok: false, status: 500, message: "The email couldn't be sent" };
  }
  return { ok: true };
}
