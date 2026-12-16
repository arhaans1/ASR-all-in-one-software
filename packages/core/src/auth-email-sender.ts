import { sql } from "drizzle-orm";
import type { UserTx } from "@asr/db";
import { authEmails, PLATFORM_EMAIL_NAME, type AuthHookPayload, type EmailBrand } from "./auth-emails";
import { defaultSes } from "./email-service";
import { platformEmailConfigured, platformFrom, sendPlatformEmail, type PlatformEmail } from "./platform-email";
import type { SesApi } from "./ses";
import { UserFacingError } from "./errors";

/**
 * Who a sign-in email is sent for, and from where (docs/ARCHITECTURE.md "Branded sign-in emails"). Only a white-label
 * agency (its own app domain is active; never the platform's own agency) with a verified default sending domain gets its
 * name, logo and colour, noreply@<that domain>, and links on its app domain. Everyone else gets ASR Media Pro's email.
 */
export type AuthEmailSender = { agencyId: string; brand: EmailBrand; domain: string; appDomain: string };

/** The address part before the @ on an agency's domain. */
export const AUTH_EMAIL_LOCAL = "noreply";

const httpsUrl = (v: string | null) => (v && /^https:\/\//.test(v) ? v : null);
const hexColor = (v: string | null) => (v && /^#[0-9a-f]{6}$/i.test(v) ? v : null);
const hostName = (v: string | null) => (v && /^(?=.{3,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(v) ? v : null);

/**
 * The agency to brand a sign-in email with (app.auth_email_agency, withService). agencyId: the agency whose own app
 * domain the sign-in started on (it wins). Without it, the single white-label agency the person works in or was invited
 * to. null: ASR Media Pro's email (not white label, the platform's agency, no verified sending domain, or ambiguous).
 */
export async function authEmailSender(tx: UserTx, who: { userId?: string | null; email?: string | null; agencyId?: string | null }): Promise<AuthEmailSender | null> {
  const userId = who.userId && /^[0-9a-f-]{36}$/i.test(who.userId) ? who.userId : null;
  const agencyId = who.agencyId && /^[0-9a-f-]{36}$/i.test(who.agencyId) ? who.agencyId : null;
  const [r] = await tx.execute<{ agency_id: string; name: string; logo_url: string | null; primary_color: string | null; sending_domain: string | null; logo_url_dark: string | null; app_domain: string | null }>(
    sql`select * from app.auth_email_agency(${userId}::uuid, ${(who.email ?? "").trim()}, ${agencyId}::uuid)`,
  );
  const domain = hostName(r?.sending_domain?.toLowerCase() ?? null);
  const appDomain = hostName(r?.app_domain?.toLowerCase() ?? null);
  if (!r || !domain || !appDomain) return null;
  return {
    agencyId: r.agency_id,
    brand: { name: r.name, logoUrl: httpsUrl(r.logo_url), primaryColor: hexColor(r.primary_color), logoDarkUrl: httpsUrl(r.logo_url_dark) },
    domain,
    appDomain,
  };
}

type BrandRow = { name: string | null; logo_url: string | null; primary_color: string | null; logo_url_dark: string | null };
const brandOf = (r: BrandRow | undefined): EmailBrand | null =>
  r?.name?.trim() ? { name: r.name.trim(), logoUrl: httpsUrl(r.logo_url), primaryColor: hexColor(r.primary_color), logoDarkUrl: httpsUrl(r.logo_url_dark) } : null;

/**
 * The look for a person's sign-in emails when no white-label agency sends them itself (app.auth_email_brand,
 * withService): the agency whose app domain the sign-in started on, else the single agency the person works in or was
 * invited to. The email still goes from the platform's address, links on the platform. null: ASR Media Pro's look.
 */
export async function authEmailBrand(tx: UserTx, who: { userId?: string | null; email?: string | null; agencyId?: string | null }): Promise<EmailBrand | null> {
  const userId = who.userId && /^[0-9a-f-]{36}$/i.test(who.userId) ? who.userId : null;
  const agencyId = who.agencyId && /^[0-9a-f-]{36}$/i.test(who.agencyId) ? who.agencyId : null;
  const [r] = await tx.execute<BrandRow>(sql`select * from app.auth_email_brand(${userId}::uuid, ${(who.email ?? "").trim()}, ${agencyId}::uuid)`);
  return brandOf(r);
}

/** The inviting agency's look for an invitation, by its link token (app.invitation_email_brand, withService). */
export async function invitationEmailBrand(tx: UserTx, token: string): Promise<EmailBrand | null> {
  const [r] = await tx.execute<BrandRow>(sql`select * from app.invitation_email_brand(${token})`);
  return brandOf(r);
}

/** Each client account's agency look, for the notices the jobs tick emails about it (app.sub_account_email_brands). */
export async function subAccountEmailBrands(tx: UserTx, subAccountIds: string[]): Promise<Map<string, EmailBrand>> {
  const ids = [...new Set(subAccountIds.filter((id) => /^[0-9a-f-]{36}$/i.test(id)))];
  const out = new Map<string, EmailBrand>();
  if (!ids.length) return out;
  const rows = await tx.execute<BrandRow & { sub_account_id: string }>(sql`select * from app.sub_account_email_brands(${`{${ids.join(",")}}`}::uuid[])`);
  for (const r of rows) {
    const b = brandOf(r);
    if (b) out.set(r.sub_account_id, b);
  }
  return out;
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
 * the sign-in link is never rewritten for click tracking). If SES isn't set up or refuses, `fallback` (the same email
 * fully in ASR Media Pro's look, links on the platform) goes through Resend from the platform's address, so the person
 * can still sign in. Without a domain, the email itself goes through Resend. id null: nothing could send it.
 */
export async function sendAuthEmail(e: PlatformEmail, domain: string | null, deps: AuthEmailDeps = {}, fallback?: PlatformEmail): Promise<AuthEmailResult> {
  const sendPlatform = deps.sendPlatform ?? sendPlatformEmail;
  if (domain) {
    const ses = deps.ses !== undefined ? deps.ses : defaultSes();
    if (ses) {
      const from = authEmailFrom(e.fromName ?? "", domain);
      try {
        const r = await ses.send({ from, to: e.to, subject: e.subject, text: e.text, html: e.html ?? null, headers: e.headers, tags: { kind: "auth" } });
        return { id: r.messageId, via: "ses", from };
      } catch (error) {
        console.warn("Sign-in email through SES failed; sending ASR Media Pro's email instead", error instanceof Error ? error.message.slice(0, 200) : error);
      }
    }
  }
  const out = domain && fallback ? fallback : e;
  const id = await sendPlatform(out);
  return { id, via: id ? "resend" : null, from: id ? platformFrom(out.fromName) : null };
}

/**
 * What sign-in emails look like for an agency's people now (Agency → Email sending and get_agency_email_settings):
 * branded only when white label (active app domain, not the platform's agency) with a verified default sending domain
 * and Amazon SES ready; otherwise fully ASR Media Pro's, from the platform's address, with links on the platform.
 */
export async function authEmailStatus(tx: UserTx, agencyId: string, deps: { ses?: SesApi | null; platformHost?: string | null } = {}) {
  const [r] = await tx.execute<{ name: string; logo_url: string | null; logo_url_dark: string | null; primary_color: string | null; sending_domain: string | null; app_domain: string | null; app_domain_status: string | null; is_platform: boolean; archived: boolean }>(sql`
    select a.name, a.branding ->> 'logoUrl' as logo_url, a.branding ->> 'logoUrlDark' as logo_url_dark, a.branding ->> 'primaryColor' as primary_color,
      (select d.domain from public.agency_sending_domains d where d.agency_id = a.id and d.is_default and d.status = 'verified' limit 1) as sending_domain,
      lower(nullif(btrim(a.branding ->> 'appDomain'), '')) as app_domain, a.branding ->> 'appDomainStatus' as app_domain_status, a.is_platform, a.deleted_at is not null as archived
    from public.agencies a where a.id = ${agencyId}`);
  if (!r) return null;
  const domain = hostName(r.sending_domain?.toLowerCase() ?? null);
  const appDomain = hostName(r.app_domain);
  const whiteLabel = !r.is_platform && !r.archived && !!appDomain && r.app_domain_status === "active";
  const sesReady = (deps.ses !== undefined ? deps.ses : defaultSes()) !== null;
  const branded = whiteLabel && !!domain;
  const hookOn = !!process.env.SEND_EMAIL_HOOK_SECRET;
  const platformHost = deps.platformHost ?? platformHostFromEnv();
  // Without white label + SES, the agency's people still get its name, logo and colour (app.auth_email_brand), from the
  // platform's address with links on the platform; only an archived agency's people get ASR Media Pro's own look.
  const ownLook = branded && sesReady;
  const look = ownLook || !r.archived ? r.name : PLATFORM_EMAIL_NAME;
  const platformLook = r.archived
    ? "Sign-in emails use ASR Media Pro's look while this agency is archived."
    : "Your people get sign-in emails with your name, logo and colour, from the platform's address with links on the platform";
  const reason = r.is_platform
    ? `This is the platform's own agency: ${r.archived ? "sign-in emails use ASR Media Pro's look." : "its people get sign-in emails with its name, logo and colour from the platform's address."}`
    : !whiteLabel
      ? appDomain
        ? `${platformLook}${r.archived ? "" : " until your app domain is active."}`
        : `${platformLook}${r.archived ? "" : ". Connect your own app domain (white label) and verify a default sending domain to send them from your domain."}`
      : !domain
        ? `${platformLook}${r.archived ? "" : ". Verify a default sending domain to send them from your domain."}`
        : !sesReady
          ? `Amazon SES isn't set up on the platform, so sign-in emails go from the platform's address for now${r.archived ? "." : ", still with your name and logo."}`
          : "People in your team and client accounts get sign-in emails with your name and logo, from your domain, with links on your app domain.";
  return {
    hookOn,
    whiteLabel,
    isPlatform: r.is_platform,
    appDomain,
    appDomainStatus: r.app_domain_status,
    branded,
    brand: { name: r.name, logoUrl: httpsUrl(r.logo_url), primaryColor: hexColor(r.primary_color), logoDarkUrl: httpsUrl(r.logo_url_dark) },
    sendingDomain: domain,
    /**
     * What people who work only in this agency actually get: its look (name, logo, colour) unless it is archived; its
     * own From and link host only when branded and SES works, else the platform's address and host.
     */
    look,
    from: ownLook && domain ? authEmailFrom(r.name, domain) : platformFrom(look),
    linkHost: ownLook ? appDomain : platformHost,
    reason,
    sesReady,
    platformEmailReady: platformEmailConfigured(),
  };
}

function platformHostFromEnv(): string | null {
  try {
    return new URL((process.env.APP_URL ?? "").trim()).host.toLowerCase() || null;
  } catch {
    return null;
  }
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

/** Super admin: which agency is the platform's own (its sign-in emails are always ASR Media Pro's). Null if none is marked. */
export async function platformAgencyId(tx: UserTx): Promise<string | null> {
  const [row] = await tx.execute<{ id: string | null }>(sql`select app.platform_agency_id() as id`);
  return row?.id ?? null;
}

/** Super admin (not support staff): mark or unmark the platform's own agency. Marking one unmarks any other. */
export async function setPlatformAgency(tx: UserTx, agencyId: string, on: boolean): Promise<void> {
  try {
    await tx.execute(sql`select app.set_platform_agency(${agencyId}::uuid, ${on})`);
  } catch (error) {
    const code = (error as { cause?: { code?: string }; code?: string }).cause?.code ?? (error as { code?: string }).code;
    if (code === "42501") throw new UserFacingError("Only super admins can mark the platform's agency.");
    if (code === "P0002") throw new UserFacingError("That agency doesn't exist.");
    throw error;
  }
}
