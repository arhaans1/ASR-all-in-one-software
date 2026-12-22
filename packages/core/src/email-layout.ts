/**
 * One layout for every email the app writes itself. Table-based, inline styles, no external
 * CSS or fonts. A sub-account's mail shows that company's logo, or its name in bold. It never
 * shows the agency's logo or name. Emails designed in the builder keep their own HTML.
 */
import { EMAIL_FONT, EMAIL_LOGO_DARK_CSS, emailLogoHtml, emailLogoSrc } from "./email-footer";

const NEUTRAL = "#1a1a1a";
const CARD = "#ffffff";
const PAGE = "#f4f4f7";
const PANEL = "#f3f3f6";
const TEXT = "#111111";
const MUTED = "#5c5c66";
const FAINT = "#9a9aa3";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const safeColor = (color: string | null | undefined) => (color && /^#[0-9a-f]{6}$/i.test(color) ? color : NEUTRAL);

export type EmailDetail = { label: string; value: string; emphasize?: boolean };
export type EmailLink = { label: string; url: string };

export type EmailPresentation = {
  heading?: string;
  /** Short prose. Details go in `details`, not repeated here. */
  intro?: string;
  details?: EmailDetail[];
  button?: EmailLink | null;
  secondaryLink?: EmailLink | null;
  /** A one-time code, shown large on its own line. */
  code?: string | null;
  /** "Thanks," or "See you soon,". The business name follows on the next line. */
  signoff?: string | null;
};

/** Drop a colon that ends a line with nothing after it, and collapse blank lines. */
export function tidyCopy(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/:[ \t]*(?=\n|$)/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** A specific, positive button. Never "Open" or "Can't make it". */
export function specificCta(hint: string, url: string): { button: EmailLink; secondaryLink?: EmailLink } {
  const l = hint.toLowerCase();
  if (/can't make it|cannot make it|reschedule|need to change|manage/.test(l) || /\/book\/manage\b/.test(url)) {
    return { button: { label: "View booking", url }, secondaryLink: { label: "Reschedule or cancel", url } };
  }
  if (/reset|new password|set a new/.test(l) || /set-password|type=recovery/.test(url)) return { button: { label: "Reset password", url } };
  if (/accept|invit/.test(l) || /\/invite\b/.test(url)) return { button: { label: "Accept invitation", url } };
  if (/confirm/.test(l)) return { button: { label: "Confirm email", url } };
  if (/sign in|magic/.test(l)) return { button: { label: "Sign in", url } };
  if (/webinar|join|we're live|watch/.test(l) || /\/w\/room\b/.test(url)) return { button: { label: "Join webinar", url } };
  if (/\bpay\b/.test(l)) return { button: { label: "Pay now", url } };
  if (/invoice|credit note|receipt/.test(l) || /\/invoice\/|\/credit-note\//.test(url)) return { button: { label: "View invoice", url } };
  if (/course|learn/.test(l)) return { button: { label: "Open your courses", url } };
  return { button: { label: "View details", url } };
}

/** The first real link in a plain body, named properly. The sentence stays unless it was only a label. */
export function splitPlainEmail(body: string): { paragraphs: string[]; button: EmailLink | null; secondaryLink: EmailLink | null } {
  const paragraphs = tidyCopy(body).split(/\n{2,}/).map((p) => p.trim()).filter((p): p is string => p.length > 0);
  for (let i = 0; i < paragraphs.length; i++) {
    const line = paragraphs[i]!.replace(/\s+/g, " ").trim();
    const only = line.match(/^(https?:\/\/\S+)$/i);
    const labeled = line.match(/^(.*\S)\s+(https?:\/\/\S+)$/i);
    const url = only?.[1] ?? (labeled?.[2] && labeled[1] && !/https?:\/\//i.test(labeled[1]) ? labeled[2] : null);
    const hint = only ? url! : labeled?.[1]?.replace(/[:?]\s*$/, "").trim() ?? "";
    if (!url) continue;
    const cta = specificCta(hint, url);
    const rest = paragraphs.filter((_, j) => j !== i);
    if (labeled?.[1] && hint.length > 40) rest.splice(i, 0, labeled[1].trim());
    return { paragraphs: rest, button: cta.button, secondaryLink: cta.secondaryLink ?? null };
  }
  return { paragraphs, button: null, secondaryLink: null };
}

function linkify(paragraph: string): string {
  return esc(paragraph).replace(/\n/g, "<br>").replace(/\bhttps?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]]/g, (u) => `<a href="${u}" style="color:${NEUTRAL};text-decoration:underline">${u}</a>`);
}

function buttonHtml(label: string, url: string, color: string): string {
  const href = esc(url);
  const text = esc(label);
  return `<tr><td align="center" style="padding:16px 32px 4px">
<!--[if mso]><v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:office" href="${href}" style="height:46px;v-text-anchor:middle;width:240px;" arcsize="14%" strokecolor="${color}" fillcolor="${color}"><w:anchorlock/><center style="color:#ffffff;font-family:Arial,sans-serif;font-size:16px;font-weight:bold;">${text}</center></v:roundrect><![endif]-->
<!--[if !mso]><!--><table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center"><tr><td align="center" bgcolor="${color}" style="background:${color};border-radius:8px"><a href="${href}" style="display:inline-block;padding:13px 26px;font-family:${EMAIL_FONT};font-size:16px;font-weight:600;line-height:1.2;color:#ffffff;text-decoration:none">${text}</a></td></tr></table><!--<![endif]-->
</td></tr>
<tr><td align="center" class="email-faint" style="padding:8px 40px 4px;font-family:${EMAIL_FONT};font-size:11px;line-height:1.45;color:${FAINT}">Or copy this link<br><a href="${href}" style="color:${FAINT};text-decoration:underline;word-break:break-all">${href}</a></td></tr>`;
}

function detailsHtml(rows: EmailDetail[]): string {
  const body = rows
    .filter((r) => r.value.trim())
    .map(
      (r) => `<tr>
<td class="email-muted" valign="top" style="padding:8px 12px;font-family:${EMAIL_FONT};font-size:13px;line-height:1.45;color:${MUTED};width:132px">${esc(r.label)}</td>
<td class="email-text" valign="top" style="padding:8px 12px;font-family:${EMAIL_FONT};font-size:15px;line-height:1.45;color:${TEXT};font-weight:${r.emphasize ? 700 : 600}">${linkify(r.value)}</td>
</tr>`,
    )
    .join("");
  if (!body) return "";
  return `<tr><td style="padding:8px 32px 4px"><table role="presentation" class="email-panel" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${PANEL}" style="background:${PANEL};border-radius:10px">${body}</table></td></tr>`;
}

export type AppEmail = {
  subject: string;
  preheader?: string;
  heading: string;
  paragraphs: string[];
  details?: EmailDetail[];
  button?: EmailLink | null;
  secondaryLink?: EmailLink | null;
  code?: string | null;
  /** The sub-account's company name, or the agency's name on agency-level mail. */
  brandName: string;
  logoUrl?: string | null;
  /** Optional logo for dark backgrounds, shown by mail apps in dark mode (emailLogoHtml). */
  logoDarkUrl?: string | null;
  brandColor?: string | null;
  signoff?: string | null;
  reason?: string | null;
  address?: string | null;
  marketingFooterHtml?: string | null;
};

/** HTML and the matching plain-text alternative. */
export function renderAppEmail(email: AppEmail): { html: string; text: string } {
  const color = safeColor(email.brandColor);
  const logo = emailLogoSrc(email.logoUrl);
  const pre = (email.preheader ?? email.paragraphs[0] ?? email.heading).replace(/\s+/g, " ").trim().slice(0, 140);
  const mark = logo
    ? emailLogoHtml({ src: logo, darkSrc: email.logoDarkUrl, alt: email.brandName, width: 180, maxHeight: 52 })
    : `<span class="email-brand" style="font-family:${EMAIL_FONT};font-size:20px;font-weight:700;letter-spacing:-0.01em;color:${color}">${esc(email.brandName)}</span>`;
  const paras = email.paragraphs.filter((p) => p.trim()).map((p) => `<tr><td class="email-text" style="padding:6px 32px;font-family:${EMAIL_FONT};font-size:16px;line-height:1.6;color:${TEXT}">${linkify(p)}</td></tr>`).join("");
  const code = email.code
    ? `<tr><td align="center" class="email-text" style="padding:12px 32px;font-family:${EMAIL_FONT};font-size:28px;font-weight:700;letter-spacing:6px;color:${TEXT}">${esc(email.code)}</td></tr>`
    : "";
  const button = email.button ? buttonHtml(email.button.label, email.button.url, color) : "";
  const secondary = email.secondaryLink
    ? `<tr><td align="center" style="padding:8px 32px 4px;font-family:${EMAIL_FONT};font-size:14px;line-height:1.5"><a href="${esc(email.secondaryLink.url)}" class="email-muted" style="color:${MUTED};text-decoration:underline">${esc(email.secondaryLink.label)}</a></td></tr>`
    : "";
  const sign = email.signoff?.trim()
    ? `<tr><td class="email-text" style="padding:16px 32px 4px;font-family:${EMAIL_FONT};font-size:16px;line-height:1.6;color:${TEXT}">${esc(email.signoff.trim())}<br><strong>${esc(email.brandName)}</strong></td></tr>`
    : "";
  const address = email.address?.trim() ? esc(email.address.trim()) : "";
  const reason = email.reason?.trim() ? esc(email.reason.trim()) : "";
  const footerBits = [address, reason].filter(Boolean).join("<br>");
  const footer = email.marketingFooterHtml
    ? email.marketingFooterHtml
    : footerBits
      ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" class="email-muted" style="padding:20px 12px 0;font-family:${EMAIL_FONT};font-size:12px;line-height:1.5;color:${MUTED}">${footerBits}</td></tr></table>`
      : "";
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><title>${esc(email.subject)}</title>
<style>
:root { color-scheme: light dark; supported-color-schemes: light dark; }
@media (prefers-color-scheme: dark) {
  .email-bg { background: #121214 !important; }
  .email-card { background: #1c1c1f !important; }
  .email-panel { background: #2a2a2e !important; }
  .email-text, .email-text a { color: #f2f2f4 !important; }
  .email-muted, .email-muted a { color: #b4b4bc !important; }
  .email-faint, .email-faint a { color: #8e8e96 !important; }
  ${EMAIL_LOGO_DARK_CSS}
}
</style></head>
<body class="email-bg" style="margin:0;padding:0;background:${PAGE}">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:${PAGE}">${esc(pre)}&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;</div>
<table role="presentation" class="email-bg" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${PAGE}" style="background:${PAGE}"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" class="email-card" width="600" cellpadding="0" cellspacing="0" border="0" bgcolor="${CARD}" style="width:100%;max-width:600px;background:${CARD};border-radius:12px">
<tr><td bgcolor="${color}" style="height:4px;background:${color};font-size:0;line-height:0;border-radius:12px 12px 0 0">&nbsp;</td></tr>
<tr><td align="center" style="padding:32px 32px 12px">${mark}</td></tr>
<tr><td class="email-text" style="padding:8px 32px 8px;font-family:${EMAIL_FONT};font-size:22px;line-height:1.3;font-weight:700;color:${TEXT}">${esc(email.heading)}</td></tr>
${paras}${detailsHtml(email.details ?? [])}${code}${button}${secondary}${sign}
<tr><td style="height:24px;font-size:0;line-height:0">&nbsp;</td></tr>
</table>
${footer}
</td></tr></table></body></html>`;
  const text = [
    email.heading,
    ...email.paragraphs,
    ...(email.details ?? []).filter((d) => d.value.trim()).map((d) => `${d.label}: ${d.value}`),
    email.code ? `Code: ${email.code}` : "",
    email.button ? `${email.button.label}: ${email.button.url}` : "",
    email.secondaryLink ? `${email.secondaryLink.label}: ${email.secondaryLink.url}` : "",
    email.signoff?.trim() ? `${email.signoff.trim()}\n${email.brandName}` : "",
    email.address?.trim() || "",
    email.reason?.trim() || "",
  ].filter(Boolean).join("\n\n");
  return { html, text };
}

/** A plain transactional body in the shared layout. */
export function layoutFromPlain(opts: {
  subject: string;
  body: string;
  brandName: string;
  logoUrl?: string | null;
  logoDarkUrl?: string | null;
  brandColor?: string | null;
  address?: string | null;
  reason?: string | null;
  heading?: string;
  signoff?: string | null;
  presentation?: EmailPresentation | null;
  /** Marketing footer replaces the transactional reason line. */
  marketingFooterHtml?: string | null;
}): { html: string; text: string } {
  const preset = opts.presentation;
  const split = splitPlainEmail(opts.body);
  const paragraphs = (preset?.intro ? [preset.intro] : split.paragraphs).filter((p) => p.trim() && p.trim() !== opts.brandName);
  const marketing = !!opts.marketingFooterHtml;
  return renderAppEmail({
    subject: opts.subject,
    heading: preset?.heading ?? opts.heading ?? opts.subject,
    paragraphs,
    details: preset?.details,
    button: preset?.button === undefined ? split.button : preset.button,
    secondaryLink: preset?.secondaryLink === undefined ? split.secondaryLink : preset.secondaryLink,
    code: preset?.code,
    brandName: opts.brandName,
    logoUrl: opts.logoUrl,
    logoDarkUrl: opts.logoDarkUrl,
    brandColor: opts.brandColor,
    address: marketing ? null : opts.address,
    signoff: marketing ? null : preset?.signoff === undefined ? (opts.signoff ?? "Thanks,") : preset.signoff,
    reason: marketing ? null : (opts.reason ?? `You're receiving this because of your activity with ${opts.brandName}.`),
    marketingFooterHtml: opts.marketingFooterHtml,
  });
}
