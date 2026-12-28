import { IOS_APP_STORE_URL } from "./app-stores";
import { brandedEmail, type EmailBrand } from "./auth-emails";
import { layoutFromPlain } from "./email-layout";

/**
 * Emails from the platform itself (invitations, sign-in help, notices to the team), sent through
 * Resend from ASR Media Pro's own domain. Clients' messages to their contacts keep going out from
 * the client's own email account (Conversations → Channels), so that sending stays theirs.
 */
export const DEFAULT_EMAIL_FROM = "ASR Media Pro <noreply@asrmediapro.com>";

/**
 * fromName replaces the sender's display name (an agency's name on its emails); the address stays ours. brand (when
 * there's no html) lays the email out in the agency's look: its name, logo, dark-mode logo and colour.
 */
export type PlatformEmail = { to: string; subject: string; text: string; html?: string; replyTo?: string; fromName?: string; headers?: Record<string, string>; brand?: EmailBrand | null };

/** Who sends emails that belong to no agency (super admin invites, new agency owners, platform notices). */
export const PLATFORM_SENDER_NAME = "ASR Media Pro";

/** The html of a plain email: in the agency's look when it has a brand, else ASR Media Pro's. */
function plainHtml(m: PlatformEmail): string {
  const name = m.brand?.name || m.fromName || PLATFORM_SENDER_NAME;
  return layoutFromPlain({
    subject: m.subject,
    body: m.text,
    brandName: name,
    logoUrl: m.brand?.logoUrl,
    logoDarkUrl: m.brand?.logoDarkUrl,
    brandColor: m.brand?.primaryColor,
    reason: `You're receiving this notice from ${name}.`,
  }).html;
}

/** EMAIL_FROM (or the default) with another display name, cleaned so it can't break the header. */
export function platformFrom(fromName?: string): string {
  const base = process.env.EMAIL_FROM || DEFAULT_EMAIL_FROM;
  const name = (fromName ?? "").replace(/[<>"\\\r\n,;:@]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
  if (!name) return base;
  const address = /<([^<>\s]+@[^<>\s]+)>\s*$/.exec(base)?.[1] ?? (/^[^<>\s]+@[^<>\s]+$/.test(base.trim()) ? base.trim() : null);
  return address ? `"${name}" <${address}>` : base;
}

export const platformEmailConfigured = () => !!process.env.RESEND_API_KEY;

/** Sends one email. Returns Resend's message id, or null when Resend isn't set up (nothing is sent). */
export async function sendPlatformEmail(m: PlatformEmail, f: typeof fetch = fetch): Promise<string | null> {
  const key = process.env.RESEND_API_KEY;
  if (!key) return null;
  const res = await f("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: platformFrom(m.fromName ?? m.brand?.name),
      to: [m.to],
      subject: m.subject.slice(0, 200),
      text: m.text,
      html: m.html ?? plainHtml(m),
      ...(m.replyTo ? { reply_to: m.replyTo } : {}),
      ...(m.headers && Object.keys(m.headers).length ? { headers: m.headers } : {}),
    }),
  });
  const body = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
  if (!res.ok) throw new Error(`Resend: ${body.message ?? res.status}`);
  return body.id ?? null;
}

/**
 * The invitation email, in the inviting agency's look (its name, and its logo and colour when set). The wording names
 * only the agency: "<who> has invited you to join <account> at <agency>" for a client account, "<who> has invited you
 * to join the <agency> team" for the agency's own team (accountName null). With no agency brand (super admin invites,
 * a new agency's owner) it's ASR Media Pro's.
 */
export function invitationEmail(i: { to: string; link: string; agencyName: string; accountName: string | null; invitedBy: string | null; validDays: number; brand?: EmailBrand | null }): PlatformEmail {
  const who = i.invitedBy?.trim() ? `${i.invitedBy.trim()} has invited you` : "You've been invited";
  const sender = i.brand?.name || PLATFORM_SENDER_NAME;
  const agency = i.agencyName.trim() || sender;
  const account = i.accountName?.trim();
  const what = account && account.toLowerCase() !== agency.toLowerCase() ? `${account} at ${agency}` : `the ${agency} team`;
  return brandedEmail({
    to: i.to,
    subject: `${who} to join ${what}`,
    intro: `${who} to join ${what}.`,
    button: { label: "Accept invitation", url: i.link },
    footer: `The link works once and expires in ${i.validDays} days. If you weren't expecting this, you can ignore this email.`,
    brand: i.brand ?? null,
    reason: `You're receiving this because someone invited you to an account with ${sender}.`,
  });
}

/**
 * To someone just added to a team: they're in, and how to sign in (docs/ARCHITECTURE.md "Adding people"). In the
 * adding agency's look, like invitationEmail; an agency with its own app domain (ownApp) reads its own name instead of
 * ASR CRM. The iPhone app is the same for everyone.
 */
export function welcomeEmail(i: {
  to: string;
  loginUrl: string;
  ownApp: boolean;
  agencyName: string;
  accountName: string | null;
  addedBy: string | null;
  /** Whether WhatsApp codes work for the number they were added with. */
  whatsapp: boolean;
  brand?: EmailBrand | null;
}): PlatformEmail {
  const sender = i.brand?.name || PLATFORM_SENDER_NAME;
  const agency = i.agencyName.trim() || sender;
  const account = i.accountName?.trim();
  const what = account && account.toLowerCase() !== agency.toLowerCase() ? `${account} at ${agency}` : `the ${agency} team`;
  const app = i.ownApp ? agency : "ASR CRM";
  const who = i.addedBy?.trim();
  return brandedEmail({
    to: i.to,
    subject: `Your ${app} account is ready`,
    intro: `${who ? `${who} added you` : "You've been added"} to ${what}. There's nothing to accept: sign in with this email address and we'll send you a one-time code${i.whatsapp ? ", by email or on WhatsApp" : ""}.`,
    button: { label: "Sign in", url: i.loginUrl },
    footer: `On an iPhone? Get the ASR CRM app: ${IOS_APP_STORE_URL}`,
    brand: i.brand ?? null,
    reason: `You're receiving this because someone added you to an account with ${sender}. If you weren't expecting it, you can ignore this email.`,
  });
}
