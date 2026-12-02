/**
 * Emails from the platform itself (invitations, sign-in help, notices to the team), sent through
 * Resend from ASR Media Pro's own domain. Clients' messages to their contacts keep going out from
 * the client's own email account (Conversations → Channels), so that sending stays theirs.
 */
export const DEFAULT_EMAIL_FROM = "ASR Media Pro <noreply@asrmediapro.com>";

export type PlatformEmail = { to: string; subject: string; text: string; html?: string; replyTo?: string };

export const platformEmailConfigured = () => !!process.env.RESEND_API_KEY;

/** Sends one email. Returns Resend's message id, or null when Resend isn't set up (nothing is sent). */
export async function sendPlatformEmail(m: PlatformEmail, f: typeof fetch = fetch): Promise<string | null> {
  const key = process.env.RESEND_API_KEY;
  if (!key) return null;
  const res = await f("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: process.env.EMAIL_FROM || DEFAULT_EMAIL_FROM,
      to: [m.to],
      subject: m.subject.slice(0, 200),
      text: m.text,
      ...(m.html ? { html: m.html } : {}),
      ...(m.replyTo ? { reply_to: m.replyTo } : {}),
    }),
  });
  const body = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
  if (!res.ok) throw new Error(`Resend: ${body.message ?? res.status}`);
  return body.id ?? null;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** The invitation email: plain text plus a simple HTML version with one button. */
export function invitationEmail(i: { to: string; link: string; teamName: string; invitedBy: string | null; validDays: number }): PlatformEmail {
  const who = i.invitedBy ? `${i.invitedBy} has invited you` : "You've been invited";
  const subject = `${who} to ${i.teamName} on ASR All-in-One`;
  const text = `Hi,\n\n${who} to join ${i.teamName} on ASR All-in-One.\n\nAccept the invitation: ${i.link}\n\nThe link works once and expires in ${i.validDays} days. If you weren't expecting this, you can ignore this email.\n\nASR Media Pro`;
  const html = `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#0b0b10">
<p style="font-size:16px">${esc(who)} to join <strong>${esc(i.teamName)}</strong> on ASR All-in-One.</p>
<p style="margin:28px 0"><a href="${esc(i.link)}" style="background:#4f46e5;color:#fff;text-decoration:none;padding:12px 20px;border-radius:10px;font-weight:600;display:inline-block">Accept invitation</a></p>
<p style="font-size:13px;color:#555">Or open this link: <a href="${esc(i.link)}" style="color:#4f46e5">${esc(i.link)}</a></p>
<p style="font-size:13px;color:#555">The link works once and expires in ${i.validDays} days. If you weren't expecting this, you can ignore this email.</p>
<p style="font-size:13px;color:#888;margin-top:32px">ASR Media Pro</p></div>`;
  return { to: i.to, subject, text, html };
}
