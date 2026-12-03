import { createHmac, timingSafeEqual } from "node:crypto";
import type { PlatformEmail } from "./platform-email";

/**
 * Sign-in emails (confirm email, magic link, password reset, invite, email change, codes) sent by
 * Supabase's "Send Email Hook" through our own platform email, so they can carry the agency's name,
 * logo and colour when someone signs in on the agency's own app domain. See docs/ARCHITECTURE.md.
 */

/** The agency look for an email; null means ASR's own. */
export type EmailBrand = { name: string; logoUrl: string | null; primaryColor: string | null };

export type AuthHookPayload = {
  user: { email?: string; new_email?: string; user_metadata?: Record<string, unknown> | null };
  email_data: {
    token?: string;
    token_hash?: string;
    redirect_to?: string;
    email_action_type: string;
    site_url?: string;
    token_new?: string;
    token_hash_new?: string;
  };
};

const SIGNATURE_TOLERANCE_SECONDS = 5 * 60;

/**
 * Checks a Standard Webhooks signature (what Supabase Auth hooks send): HMAC-SHA256 over
 * "<id>.<timestamp>.<body>" with the secret from the dashboard ("v1,whsec_<base64>").
 */
export function verifyAuthHook(
  secret: string,
  h: { id: string | null; timestamp: string | null; signature: string | null },
  body: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  if (!h.id || !h.timestamp || !h.signature) return false;
  const ts = Number(h.timestamp);
  if (!Number.isFinite(ts) || Math.abs(nowSeconds - ts) > SIGNATURE_TOLERANCE_SECONDS) return false;
  const raw = secret.trim().replace(/^v1,/, "").replace(/^whsec_/, "");
  let key: Buffer;
  try {
    key = Buffer.from(raw, "base64");
  } catch {
    return false;
  }
  if (key.length === 0) return false;
  const expected = createHmac("sha256", key).update(`${h.id}.${h.timestamp}.${body}`).digest();
  return h.signature.split(" ").some((part) => {
    const [version, sig] = part.split(",");
    if (version !== "v1" || !sig) return false;
    const given = Buffer.from(sig, "base64");
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

/**
 * Where the email's link should open: the address the sign-in started on (redirect_to) when it's
 * the platform's own or an agency's app domain we recognise, else the platform's main address.
 * Returns the origin and the page to land on after the link is checked.
 */
export function authLinkTarget(redirectTo: string | undefined, platformOrigin: string, trustedHosts: string[]): { origin: string; next: string } {
  let origin = platformOrigin;
  let next = "/";
  try {
    const u = new URL(redirectTo ?? "");
    if ((u.protocol === "https:" || u.hostname === "localhost") && trustedHosts.includes(u.host.toLowerCase())) {
      origin = u.origin;
      next = u.pathname === "/auth/confirm" ? (u.searchParams.get("next") ?? "/") : `${u.pathname}${u.search}`;
    }
  } catch {
    /* no or bad redirect_to: the main address */
  }
  if (!next.startsWith("/") || next.startsWith("//")) next = "/";
  return { origin, next };
}

const confirmUrl = (origin: string, tokenHash: string, type: string, next: string) =>
  `${origin}/auth/confirm?${new URLSearchParams({ token_hash: tokenHash, type, next }).toString()}`;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const PLATFORM_NAME = "ASR All-in-One";

/** One branded email: a heading, a line, an optional button (with the link written out) or code. */
export function brandedEmail(p: {
  to: string;
  subject: string;
  intro: string;
  button?: { label: string; url: string };
  code?: string;
  footer: string;
  brand: EmailBrand | null;
}): PlatformEmail {
  const name = p.brand?.name ?? PLATFORM_NAME;
  const color = p.brand?.primaryColor && /^#[0-9a-f]{6}$/i.test(p.brand.primaryColor) ? p.brand.primaryColor : "#4f46e5";
  const signoff = p.brand?.name ?? "ASR Media Pro";
  const text = [
    "Hi,",
    p.intro,
    p.button ? `${p.button.label}: ${p.button.url}` : "",
    p.code ? `Your code: ${p.code}` : "",
    p.footer,
    signoff,
  ]
    .filter(Boolean)
    .join("\n\n");
  const logo =
    p.brand?.logoUrl && /^https:\/\//.test(p.brand.logoUrl)
      ? `<img src="${esc(p.brand.logoUrl)}" alt="${esc(name)}" style="max-height:40px;max-width:200px;margin-bottom:16px">`
      : `<p style="font-size:14px;font-weight:700;color:${color};margin:0 0 16px">${esc(name)}</p>`;
  const html = `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#0b0b10">
${logo}
<p style="font-size:16px">${esc(p.intro)}</p>
${p.button ? `<p style="margin:28px 0"><a href="${esc(p.button.url)}" style="background:${color};color:#fff;text-decoration:none;padding:12px 20px;border-radius:10px;font-weight:600;display:inline-block">${esc(p.button.label)}</a></p>
<p style="font-size:13px;color:#555">Or open this link: <a href="${esc(p.button.url)}" style="color:${color};word-break:break-all">${esc(p.button.url)}</a></p>` : ""}
${p.code ? `<p style="font-size:28px;font-weight:700;letter-spacing:6px;margin:24px 0">${esc(p.code)}</p>` : ""}
<p style="font-size:13px;color:#555">${esc(p.footer)}</p>
<p style="font-size:13px;color:#888;margin-top:32px">${esc(signoff)}</p></div>`;
  return { to: p.to, subject: p.subject.slice(0, 200), text, html, ...(p.brand ? { fromName: p.brand.name } : {}) };
}

const IGNORE = "If you didn't ask for this, you can ignore this email.";

/**
 * The email(s) for one Send Email Hook call. Email change with "secure email change" on sends two
 * (Supabase's field names are swapped: token_hash_new goes to the current address, token_hash to
 * the new one).
 */
export function authEmails(payload: AuthHookPayload, target: { origin: string; next: string }, brand: EmailBrand | null): PlatformEmail[] {
  const d = payload.email_data;
  const type = d.email_action_type;
  const to = (payload.user.email ?? "").trim();
  const name = brand?.name ?? PLATFORM_NAME;
  const link = (hash: string | undefined, t = type, next = target.next) => (hash ? confirmUrl(target.origin, hash, t, next) : undefined);
  const out = (e: Omit<Parameters<typeof brandedEmail>[0], "brand">) => brandedEmail({ ...e, brand });

  switch (type) {
    case "signup": {
      const url = link(d.token_hash);
      return to && url ? [out({ to, subject: `Confirm your email for ${name}`, intro: `Confirm your email address to finish setting up your ${name} account.`, button: { label: "Confirm email", url }, footer: IGNORE })] : [];
    }
    case "invite": {
      const url = link(d.token_hash);
      return to && url ? [out({ to, subject: `You've been invited to ${name}`, intro: `You've been invited to ${name}. Accept the invitation and choose a password.`, button: { label: "Accept invitation", url }, footer: IGNORE })] : [];
    }
    case "magiclink": {
      const url = link(d.token_hash);
      return to && url ? [out({ to, subject: `Your sign-in link for ${name}`, intro: `Use this link to sign in to ${name}. It works once and expires soon.`, button: { label: "Sign in", url }, footer: IGNORE })] : [];
    }
    case "recovery": {
      const url = link(d.token_hash, "recovery", "/auth/set-password");
      return to && url ? [out({ to, subject: `Reset your ${name} password`, intro: `Someone asked to reset the password for your ${name} account. Use this link to choose a new one.`, button: { label: "Set a new password", url }, footer: IGNORE })] : [];
    }
    case "email_change": {
      const newEmail = (payload.user.new_email ?? "").trim();
      const emails: PlatformEmail[] = [];
      const both = !!d.token_hash && !!d.token_hash_new;
      if (both && to) {
        const url = link(d.token_hash_new);
        if (url) emails.push(out({ to, subject: `Confirm your email change for ${name}`, intro: `Confirm that you want to change your ${name} sign-in email from ${to} to ${newEmail || "a new address"}.`, button: { label: "Confirm change", url }, footer: IGNORE }));
      }
      const newUrl = link(d.token_hash ?? d.token_hash_new);
      if (newEmail && newUrl) emails.push(out({ to: newEmail, subject: `Confirm your new email for ${name}`, intro: `Confirm ${newEmail} as the new sign-in email for your ${name} account.`, button: { label: "Confirm new email", url: newUrl }, footer: IGNORE }));
      return emails;
    }
    case "email":
    case "reauthentication": {
      const code = d.token;
      return to && code ? [out({ to, subject: `Your ${name} code: ${code}`, intro: type === "email" ? `Enter this code to sign in to ${name}.` : `Enter this code to confirm it's you.`, code, footer: IGNORE })] : [];
    }
    default: {
      // Security notices (password or email changed, a new sign-in method, ...): a short note.
      if (!to) return [];
      const what = type.replace(/_notification$/, "").replace(/_/g, " ");
      return [out({ to, subject: `Security notice for your ${name} account`, intro: `This is to let you know about a change to your ${name} account: ${what}.`, footer: "If this wasn't you, reset your password straight away and tell your account admin." })];
    }
  }
}
