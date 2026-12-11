import { sql } from "drizzle-orm";
import type { UserTx } from "@asr/db";
import { authEmails, type AuthHookPayload, type EmailBrand } from "./auth-emails";
import { defaultSes } from "./email-service";
import { platformEmailConfigured, platformFrom, sendPlatformEmail, type PlatformEmail } from "./platform-email";
import type { SesApi } from "./ses";

/**
 * Who a sign-in email is sent for, and from where (docs/ARCHITECTURE.md "Branded sign-in emails"), like GoHighLevel's
 * white-label: people in an agency's team or client accounts get the agency's name, logo and colour, from the agency's
 * verified sending domain. ASR's look and address otherwise.
 */
export type AuthEmailSender = { agencyId: string; brand: EmailBrand | null; domain: string | null };

/** The address part before the @ on an agency's domain. */
export const AUTH_EMAIL_LOCAL = "noreply";

const httpsUrl = (v: string | null) => (v && /^https:\/\//.test(v) ? v : null);
const hexColor = (v: string | null) => (v && /^#[0-9a-f]{6}$/i.test(v) ? v : null);

/**
 * The agency to brand a sign-in email with (app.auth_email_agency, withService). agencyId: the agency whose own app
 * domain the sign-in started on (always branded). Without it, the one agency the person works in or was invited to,
 * branded once it has a logo or a verified sending domain (until then it looks like ASR's, as before).
 */
export async function authEmailSender(tx: UserTx, who: { userId?: string | null; email?: string | null; agencyId?: string | null }): Promise<AuthEmailSender | null> {
  const userId = who.userId && /^[0-9a-f-]{36}$/i.test(who.userId) ? who.userId : null;
  const [r] = await tx.execute<{ agency_id: string; name: string; logo_url: string | null; primary_color: string | null; sending_domain: string | null; logo_url_dark?: string | null }>(
    sql`select * from app.auth_email_agency(${userId}::uuid, ${(who.email ?? "").trim()}, ${who.agencyId ?? null}::uuid)`,
  );
  if (!r) return null;
  const logoUrl = httpsUrl(r.logo_url);
  const domain = r.sending_domain || null;
  const branded = !!who.agencyId || !!logoUrl || !!domain;
  const logoDarkUrl = httpsUrl(r.logo_url_dark ?? null);
  return { agencyId: r.agency_id, brand: branded ? { name: r.name, logoUrl, primaryColor: hexColor(r.primary_color), logoDarkUrl } : null, domain: branded ? domain : null };
}

/** The From line a branded email uses on the agency's domain. */
export function authEmailFrom(brandName: string, domain: string): string {
  const name = brandName.replace(/[<>"\\\r\n,;:@]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
  return name ? `"${name}" <${AUTH_EMAIL_LOCAL}@${domain}>` : `${AUTH_EMAIL_LOCAL}@${domain}`;
}

export type AuthEmailDeps = { ses?: SesApi | null; sendPlatform?: typeof sendPlatformEmail };

export type AuthEmailResult = { id: string | null; via: "ses" | "resend" | null; from: string | null };

/**
 * Sends one sign-in email. With an agency domain, through Amazon SES from noreply@<domain> (no configuration set, so
 * the sign-in link is never rewritten for click tracking); if SES isn't set up or refuses, through Resend from the
 * platform's address with the agency's name, so the person can still sign in. id null: nothing could send it.
 */
export async function sendAuthEmail(e: PlatformEmail, domain: string | null, deps: AuthEmailDeps = {}): Promise<AuthEmailResult> {
  const sendPlatform = deps.sendPlatform ?? sendPlatformEmail;
  if (domain) {
    const ses = deps.ses !== undefined ? deps.ses : defaultSes();
    if (ses) {
      const from = authEmailFrom(e.fromName ?? "", domain);
      try {
        const r = await ses.send({ from, to: e.to, subject: e.subject, text: e.text, html: e.html ?? null, headers: e.headers, tags: { kind: "auth" } });
        return { id: r.messageId, via: "ses", from };
      } catch (error) {
        console.warn("Sign-in email through SES failed; sending from the platform address", error instanceof Error ? error.message.slice(0, 200) : error);
      }
    }
  }
  const id = await sendPlatform(e);
  return { id, via: id ? "resend" : null, from: id ? platformFrom(e.fromName) : null };
}

/** What sign-in emails look like for an agency's people now (the agency email page and MCP). */
export async function authEmailStatus(tx: UserTx, agencyId: string, deps: { ses?: SesApi | null } = {}) {
  const [r] = await tx.execute<{ name: string; logo_url: string | null; logo_url_dark: string | null; primary_color: string | null; sending_domain: string | null }>(sql`
    select a.name, a.branding ->> 'logoUrl' as logo_url, a.branding ->> 'logoUrlDark' as logo_url_dark, a.branding ->> 'primaryColor' as primary_color,
      (select d.domain from public.agency_sending_domains d where d.agency_id = a.id and d.is_default and d.status = 'verified' limit 1) as sending_domain
    from public.agencies a where a.id = ${agencyId}`);
  if (!r) return null;
  const logoUrl = httpsUrl(r.logo_url);
  const domain = r.sending_domain || null;
  const sesReady = (deps.ses !== undefined ? deps.ses : defaultSes()) !== null;
  const branded = !!logoUrl || !!domain;
  const hookOn = !!process.env.SEND_EMAIL_HOOK_SECRET;
  return {
    hookOn,
    branded,
    brand: { name: r.name, logoUrl, primaryColor: hexColor(r.primary_color), logoDarkUrl: httpsUrl(r.logo_url_dark) },
    sendingDomain: domain,
    from: domain && sesReady ? authEmailFrom(r.name, domain) : null,
    sesReady,
    platformEmailReady: platformEmailConfigured(),
  };
}

export const AUTH_TEST_KINDS = ["magiclink", "recovery", "invite", "email"] as const;
export type AuthTestKind = (typeof AUTH_TEST_KINDS)[number];

/**
 * A sample sign-in email with the agency's look, sent the same way as real ones (its link and code don't work).
 * Marked as a test in the subject.
 */
export async function sendAuthTestEmail(
  p: { to: string; kind: AuthTestKind; agencyName: string; brand: EmailBrand | null; domain: string | null; origin: string },
  deps: AuthEmailDeps = {},
): Promise<AuthEmailResult> {
  const payload: AuthHookPayload = { user: { email: p.to }, email_data: { email_action_type: p.kind, token: "123456", token_hash: "test-link-does-not-work" } };
  const [email] = authEmails(payload, { origin: p.origin, next: "/" }, p.brand);
  if (!email) return { id: null, via: null, from: null };
  return sendAuthEmail({ ...email, subject: `[Test] ${email.subject}` }, p.domain, deps);
}

/** The person's own sign-in email (their profile row, RLS): where test sign-in emails go by default. */
export async function ownProfileEmail(tx: UserTx, userId: string): Promise<string | null> {
  const [r] = await tx.execute<{ email: string | null }>(sql`select email from public.profiles where id = ${userId}`);
  return r?.email?.trim().toLowerCase() || null;
}
