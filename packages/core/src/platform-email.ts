import { brandedEmail, type EmailBrand } from "./auth-emails";
import { layoutFromPlain } from "./email-layout";

/**
 * Emails from the platform itself (invitations, sign-in help, notices to the team), sent through
 * Resend from ASR Media Pro's own domain. Clients' messages to their contacts keep going out from
 * the client's own email account (Conversations → Channels), so that sending stays theirs.
 */
export const DEFAULT_EMAIL_FROM = "ASR Media Pro <noreply@asrmediapro.com>";

/** fromName replaces the sender's display name (an agency's name on white-label emails); the address stays ours. */
export type PlatformEmail = { to: string; subject: string; text: string; html?: string; replyTo?: string; fromName?: string; headers?: Record<string, string> };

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
      from: platformFrom(m.fromName),
      to: [m.to],
      subject: m.subject.slice(0, 200),
      text: m.text,
      html: m.html ?? layoutFromPlain({ subject: m.subject, body: m.text, brandName: m.fromName || "ASR Media Pro", reason: "You're receiving this notice from ASR Media Pro." }).html,
      ...(m.replyTo ? { reply_to: m.replyTo } : {}),
      ...(m.headers && Object.keys(m.headers).length ? { headers: m.headers } : {}),
    }),
  });
  const body = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
  if (!res.ok) throw new Error(`Resend: ${body.message ?? res.status}`);
  return body.id ?? null;
}

/**
 * The invitation email. With the agency's brand (its own app domain is live) it carries the
 * agency's name, logo and colour instead of ASR's.
 */
export function invitationEmail(i: { to: string; link: string; teamName: string; invitedBy: string | null; validDays: number; brand?: EmailBrand | null }): PlatformEmail {
  const who = i.invitedBy ? `${i.invitedBy} has invited you` : "You've been invited";
  if (i.brand) {
    return brandedEmail({
      to: i.to,
      subject: `${who} to ${i.teamName}`,
      intro: `${who} to join ${i.teamName}.`,
      button: { label: "Accept invitation", url: i.link },
      footer: `The link works once and expires in ${i.validDays} days. If you weren't expecting this, you can ignore this email.`,
      brand: i.brand,
    });
  }
  const subject = `${who} to ${i.teamName} on ASR All-in-One`;
  const body = `Hi,\n\n${who} to join ${i.teamName} on ASR All-in-One.\n\nAccept the invitation: ${i.link}\n\nThe link works once and expires in ${i.validDays} days. If you weren't expecting this, you can ignore this email.`;
  const laid = layoutFromPlain({
    subject,
    heading: subject,
    body,
    brandName: "ASR Media Pro",
    reason: "You're receiving this because someone invited you to an ASR All-in-One account.",
  });
  return { to: i.to, subject, text: `${laid.text}\n\nASR Media Pro`, html: laid.html };
}
