/**
 * One layout for every email the app writes itself (sign-in, invites, receipts, reminders,
 * plain workflow mail, internal notices). Table-based, inline styles, no external CSS or fonts.
 * Marketing emails a person designed in the builder keep their own HTML; only the footer is shared.
 */
import { EMAIL_FONT, emailLogoSrc } from "./email-footer";

const NEUTRAL = "#1a1a1a";
const CARD = "#ffffff";
const PAGE = "#f4f4f7";
const TEXT = "#111111";
const MUTED = "#5c5c66";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const safeColor = (color: string | null | undefined) => (color && /^#[0-9a-f]{6}$/i.test(color) ? color : NEUTRAL);

/** The first clear link in a plain body becomes the one button. Other text stays in the card. */
export function splitPlainEmail(body: string): { paragraphs: string[]; button: { label: string; url: string } | null } {
  const paragraphs = body.replace(/\r\n/g, "\n").split(/\n{2,}/).map((p) => p.trim()).filter((p): p is string => p.length > 0);
  for (let i = 0; i < paragraphs.length; i++) {
    const line = paragraphs[i]!.replace(/\s+/g, " ").trim();
    const only = line.match(/^(https?:\/\/\S+)$/i);
    if (only?.[1]) return { paragraphs: paragraphs.filter((_, j) => j !== i), button: { label: "Open", url: only[1] } };
    const labeled = line.match(/^(.*\S)\s+(https?:\/\/\S+)$/i);
    if (labeled?.[1] && labeled[2] && !/https?:\/\//i.test(labeled[1])) {
      const raw = labeled[1].replace(/[:?]\s*$/, "").trim();
      const short = raw.length > 0 && raw.length <= 40;
      const rest = paragraphs.filter((_, j) => j !== i);
      if (!short) rest.splice(i, 0, labeled[1].trim());
      return { paragraphs: rest, button: { label: short ? raw : "Open", url: labeled[2] } };
    }
  }
  return { paragraphs, button: null };
}

function linkify(paragraph: string): string {
  return esc(paragraph).replace(/\n/g, "<br>").replace(/\bhttps?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]]/g, (u) => `<a href="${u}" style="color:${NEUTRAL};text-decoration:underline">${u}</a>`);
}

/** Outlook desktop ignores CSS buttons; VML draws the same button there. */
function buttonHtml(label: string, url: string, color: string): string {
  const href = esc(url);
  const text = esc(label);
  return `<tr><td align="center" style="padding:8px 32px 8px">
<!--[if mso]><v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:office" href="${href}" style="height:44px;v-text-anchor:middle;width:240px;" arcsize="14%" strokecolor="${color}" fillcolor="${color}"><w:anchorlock/><center style="color:#ffffff;font-family:Arial,sans-serif;font-size:16px;font-weight:bold;">${text}</center></v:roundrect><![endif]-->
<a href="${href}" style="background:${color};color:#ffffff;font-family:${EMAIL_FONT};font-size:16px;font-weight:600;line-height:44px;text-align:center;text-decoration:none;display:inline-block;padding:0 22px;border-radius:8px;mso-hide:all">${text}</a>
</td></tr>
<tr><td align="center" class="email-muted" style="padding:4px 32px 8px;font-family:${EMAIL_FONT};font-size:12px;line-height:1.5;color:${MUTED}">Or copy this link:<br><a href="${href}" style="color:${MUTED};text-decoration:underline;word-break:break-all">${href}</a></td></tr>`;
}

export type AppEmail = {
  subject: string;
  /** Hidden preview line. Defaults to the start of the body. */
  preheader?: string;
  heading: string;
  paragraphs: string[];
  button?: { label: string; url: string } | null;
  /** A one-time code, shown large instead of (or as well as) a button. */
  code?: string | null;
  brandName: string;
  logoUrl?: string | null;
  brandColor?: string | null;
  /** Small line under the card. Transactional mail says why it was sent. Marketing passes footer HTML instead. */
  reason?: string | null;
  address?: string | null;
  /** When set, the marketing footer (linked Unsubscribe) replaces the reason line. */
  marketingFooterHtml?: string | null;
};

/** HTML and the matching plain-text alternative. */
export function renderAppEmail(email: AppEmail): { html: string; text: string } {
  const color = safeColor(email.brandColor);
  const logo = emailLogoSrc(email.logoUrl);
  const pre = (email.preheader ?? email.paragraphs[0] ?? email.heading).replace(/\s+/g, " ").trim().slice(0, 140);
  const logoRow = logo
    ? `<tr><td align="center" style="padding:28px 32px 8px"><img src="${esc(logo)}" alt="${esc(email.brandName)}" width="160" style="display:block;margin:0 auto;max-height:40px;max-width:160px;width:auto;height:auto;border:0" /></td></tr>`
    : `<tr><td align="center" class="email-text" style="padding:28px 32px 8px;font-family:${EMAIL_FONT};font-size:15px;font-weight:700;letter-spacing:0.01em;color:${color}">${esc(email.brandName)}</td></tr>`;
  const paras = email.paragraphs.map((p) => `<tr><td class="email-text" style="padding:8px 32px;font-family:${EMAIL_FONT};font-size:16px;line-height:1.55;color:${TEXT}">${linkify(p)}</td></tr>`).join("");
  const code = email.code
    ? `<tr><td align="center" class="email-text" style="padding:12px 32px;font-family:${EMAIL_FONT};font-size:28px;font-weight:700;letter-spacing:6px;color:${TEXT}">${esc(email.code)}</td></tr>`
    : "";
  const button = email.button ? buttonHtml(email.button.label, email.button.url, color) : "";
  const who = [esc(email.brandName), email.address?.trim() ? esc(email.address.trim()) : ""].filter(Boolean).join("<br>");
  const reason = email.reason?.trim() ? `<br>${esc(email.reason.trim())}` : "";
  const footer = email.marketingFooterHtml
    ? email.marketingFooterHtml
    : `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" class="email-muted" style="padding:20px 12px 0;font-family:${EMAIL_FONT};font-size:12px;line-height:1.5;color:${MUTED}">${who}${reason}</td></tr></table>`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><title>${esc(email.subject)}</title>
<style>
:root { color-scheme: light dark; supported-color-schemes: light dark; }
@media (prefers-color-scheme: dark) {
  .email-bg { background: #121214 !important; }
  .email-card { background: #1c1c1f !important; }
  .email-text, .email-text a { color: #f4f4f5 !important; }
  .email-muted, .email-muted a { color: #a1a1aa !important; }
}
</style></head>
<body class="email-bg" style="margin:0;padding:0;background:${PAGE}">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:${PAGE}">${esc(pre)}&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;</div>
<table role="presentation" class="email-bg" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${PAGE}" style="background:${PAGE}"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" class="email-card" width="600" cellpadding="0" cellspacing="0" border="0" bgcolor="${CARD}" style="width:100%;max-width:600px;background:${CARD};border-radius:12px">
${logoRow}
<tr><td class="email-text" style="padding:8px 32px 4px;font-family:${EMAIL_FONT};font-size:22px;line-height:1.3;font-weight:700;color:${TEXT}">${esc(email.heading)}</td></tr>
${paras}${code}${button}
<tr><td style="height:20px;font-size:0;line-height:0">&nbsp;</td></tr>
</table>
${footer}
</td></tr></table></body></html>`;
  const text = [
    email.heading,
    ...email.paragraphs,
    email.code ? `Code: ${email.code}` : "",
    email.button ? `${email.button.label}: ${email.button.url}` : "",
    [email.brandName, email.address?.trim() || null].filter(Boolean).join("\n"),
    email.reason?.trim() || "",
  ].filter(Boolean).join("\n\n");
  return { html, text };
}

/** A plain transactional body (reminders, receipts, workflow mail) in the shared layout. */
export function layoutFromPlain(opts: {
  subject: string;
  body: string;
  brandName: string;
  logoUrl?: string | null;
  brandColor?: string | null;
  address?: string | null;
  reason?: string | null;
  heading?: string;
}): { html: string; text: string } {
  const split = splitPlainEmail(opts.body);
  return renderAppEmail({
    subject: opts.subject,
    heading: opts.heading ?? opts.subject,
    paragraphs: split.paragraphs,
    button: split.button,
    brandName: opts.brandName,
    logoUrl: opts.logoUrl,
    brandColor: opts.brandColor,
    address: opts.address,
    reason: opts.reason ?? `You're receiving this because of your activity with ${opts.brandName}.`,
  });
}
