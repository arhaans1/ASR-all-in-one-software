/**
 * The marketing-email footer (CAN-SPAM, Gmail/Yahoo bulk-sender rules): small muted text,
 * a linked "Unsubscribe" phrase (never the raw URL), optional logo and postal address.
 * Email-safe tables and inline styles; safe to import from the client designer preview.
 */

export const EMAIL_FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
export const FOOTER_MUTED = "#8a8a93";
const RULE = "#e5e5ea";

const esc = (x: string) => x.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** https:// logos only — Gmail and most clients won't load http or relative images. */
export function emailLogoSrc(url: string | null | undefined): string | null {
  const u = url?.trim() ?? "";
  return /^https:\/\//i.test(u) ? u : null;
}

/** The badge's geometry, drawn at twice the shown size (email-logo-image.ts). */
export const EMAIL_LOGO_BADGE = { innerWidth: 360, innerHeight: 104, padX: 32, padY: 20, radius: 20, version: "1" } as const;

type Env = Record<string, string | undefined>;
const serverEnv = (): Env => (typeof process === "undefined" ? {} : process.env);

/**
 * The app path of a stored logo's email image (GET /api/email/logo, email-logo-image.ts): "badge" is the logo on its
 * own opaque rounded panel (white, or dark grey behind a light logo), which Gmail's dark mode can't darken; "dark" is
 * the automatic dark-mode copy (black text turned light). Null for a logo that isn't a file in the project's public
 * Storage.
 */
export function emailLogoImagePath(url: string | null | undefined, kind: "badge" | "dark" = "badge", env: Env = serverEnv()): string | null {
  const base = (env.NEXT_PUBLIC_SUPABASE_URL ?? "").trim().replace(/\/+$/, "");
  const u = emailLogoSrc(url);
  if (!u || !base) return null;
  const prefix = `${base}/storage/v1/object/public/`;
  if (!u.startsWith(prefix)) return null;
  let path: string;
  try {
    path = decodeURIComponent(u.slice(prefix.length).split(/[?#]/)[0]!);
  } catch {
    return null;
  }
  if (!/^(branding|media)\/[A-Za-z0-9][A-Za-z0-9._/-]*\.(png|jpe?g|webp|gif)$/i.test(path) || path.includes("..")) return null;
  const q = new URLSearchParams({ p: path, ...(kind === "dark" ? { t: "dark" } : {}), v: EMAIL_LOGO_BADGE.version });
  return `/api/email/logo?${q}`;
}

/** The full link to a stored logo's email image for sending (APP_URL), or null (see emailLogoImagePath). */
export function emailLogoBadgeUrl(url: string | null | undefined, env: Env = serverEnv(), kind: "badge" | "dark" = "badge"): string | null {
  const origin = (env.APP_URL ?? "").trim().replace(/\/+$/, "");
  const path = emailLogoImagePath(url, kind, env);
  return path && /^https:\/\//.test(origin) ? `${origin}${path}` : null;
}

/**
 * How a logo shows in emails, for previews and MCP: in light mode and in Gmail's dark mode (the badge), and in mail
 * apps that follow dark mode (the uploaded dark-mode logo, else the automatic copy). Links on `origin` ("" for app
 * paths); nulls for logos that aren't stored files.
 */
export function emailLogoPreview(logoUrl: string | null | undefined, logoDarkUrl: string | null | undefined, origin: string, env: Env = serverEnv()) {
  const at = (path: string | null) => (path ? `${origin.replace(/\/+$/, "")}${path}` : null);
  const badge = at(emailLogoImagePath(logoUrl, "badge", env));
  return { lightMode: badge, gmailDarkMode: badge, appleMailDarkMode: emailLogoSrc(logoDarkUrl) ?? at(emailLogoImagePath(logoUrl, "dark", env)) };
}

/**
 * A logo for an email, readable in dark mode. A stored logo is shown as its badge: the logo baked onto its own
 * rounded panel inside the image (white, or dark grey behind a light logo), so even Gmail on Android, which darkens
 * every colour in the HTML, can't make it vanish. Any other logo sits on a white rounded panel in the HTML. Mail apps
 * that follow the reader's dark mode (prefers-color-scheme: Apple Mail, iOS Mail, Outlook for Mac...) hide it and
 * show the dark-mode logo instead: the one uploaded, else for a stored logo the automatic copy (black text turned
 * light). Needs EMAIL_LOGO_DARK_CSS in the email's dark-mode styles.
 */
export function emailLogoHtml(o: { src: string; darkSrc?: string | null; alt: string; width: number; maxHeight: number }, env: Env = serverEnv()): string {
  const badge = emailLogoBadgeUrl(o.src, env);
  const dark = emailLogoSrc(o.darkSrc) ?? (badge ? emailLogoBadgeUrl(o.src, env, "dark") : null);
  const { innerWidth, innerHeight, padX, padY } = EMAIL_LOGO_BADGE;
  const img = (src: string, cls: string, w: number, h: number) =>
    `<img class="${cls}" src="${esc(src)}" alt="${esc(o.alt)}" width="${w}" style="display:block;margin:0 auto;max-height:${h}px;max-width:${w}px;width:auto;height:auto;border:0;outline:none;text-decoration:none" />`;
  const darkCopy = dark
    ? `<!--[if !mso]><!--><div class="email-logo-dark" style="display:none;max-height:0;overflow:hidden;mso-hide:all">${img(dark, "email-logo-dark-img", o.width, o.maxHeight)}</div><!--<![endif]-->`
    : "";
  const cls = dark ? "email-logo-panel email-logo-swap" : "email-logo-panel";
  if (badge) {
    const w = Math.round((o.width * (innerWidth + padX * 2)) / innerWidth);
    const h = Math.round((o.maxHeight * (innerHeight + padY * 2)) / innerHeight);
    return `<table role="presentation" class="${cls} email-logo-badge" align="center" cellpadding="0" cellspacing="0" border="0" style="margin:0 auto"><tr><td align="center">${img(badge, "email-logo-light", w, h)}${darkCopy}</td></tr></table>`;
  }
  return `<table role="presentation" class="${cls}" align="center" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff" style="margin:0 auto;background-color:#ffffff;background-image:linear-gradient(#ffffff,#ffffff);border-radius:10px"><tr><td align="center" style="padding:10px 16px">${img(o.src, "email-logo-light", o.width, o.maxHeight)}${darkCopy}</td></tr></table>`;
}

/** The dark-mode rules for emailLogoHtml, inside @media (prefers-color-scheme: dark). */
export const EMAIL_LOGO_DARK_CSS =
  ".email-logo-swap { background-color: transparent !important; background-image: none !important; } .email-logo-swap .email-logo-light { display: none !important; } .email-logo-swap .email-logo-dark { display: block !important; max-height: none !important; overflow: visible !important; }";

/** One-line postal address for the footer (newlines become commas). */
export function footerAddress(postalAddress: string | null | undefined): string | null {
  const a = postalAddress?.trim().replace(/\s*\n\s*/g, ", ") ?? "";
  return a || null;
}

export type MarketingFooterContent = {
  businessName: string;
  address?: string | null;
  unsubscribeUrl: string;
  logoUrl?: string | null;
  logoDarkUrl?: string | null;
};

/** Plain-text footer. The unsubscribe URL sits on its own line (normal for text email). */
export function renderMarketingFooterText(opts: MarketingFooterContent): string {
  const who = [opts.businessName, opts.address?.trim() || null].filter(Boolean).join("\n");
  return ["—", who, "Don't want these emails?", `Unsubscribe: ${opts.unsubscribeUrl}`].join("\n");
}

/** HTML footer: centered, ~12px muted grey, divider, linked phrase, optional logo. */
export function renderMarketingFooterHtml(opts: MarketingFooterContent): string {
  const name = esc(opts.businessName);
  const address = opts.address?.trim() ? esc(opts.address.trim()) : "";
  const href = esc(opts.unsubscribeUrl);
  const logo = emailLogoSrc(opts.logoUrl);
  const logoRow = logo
    ? `<tr><td align="center" style="padding:0 0 12px">${emailLogoHtml({ src: logo, darkSrc: opts.logoDarkUrl, alt: opts.businessName, width: 160, maxHeight: 40 })}</td></tr>`
    : "";
  const who = address ? `${name}<br>${address}` : name;
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse"><tr><td align="center" style="padding:20px 8px 0;border-top:1px solid ${RULE}"><table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse">${logoRow}<tr><td align="center" style="font-family:${EMAIL_FONT};font-size:12px;line-height:1.5;color:${FOOTER_MUTED};text-align:center">${who}</td></tr><tr><td align="center" style="padding-top:8px;font-family:${EMAIL_FONT};font-size:12px;line-height:1.5;color:${FOOTER_MUTED};text-align:center">Don't want these emails? <a href="${href}" style="color:${FOOTER_MUTED};text-decoration:underline">Unsubscribe</a></td></tr></table></td></tr></table>`;
}

/**
 * A simple HTML wrapper for plain-text emails that carry the marketing footer, so the raw
 * unsubscribe URL is not printed in the HTML body at regular size.
 */
export function wrapPlainEmailHtml(text: string, opts: { subject?: string; footerHtml?: string } = {}): string {
  const escText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const linked = escText(text).replace(/\bhttps?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]]/g, (u) => `<a href="${u}">${u}</a>`);
  const body = linked.replace(/\r?\n/g, "<br>");
  const footer = opts.footerHtml
    ? `<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px"><tr><td style="padding:8px 24px 24px">${opts.footerHtml}</td></tr></table>`
    : "";
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escText(opts.subject ?? "")}</title></head><body style="margin:0;padding:0;background:#f4f4f7"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f4f4f7"><tr><td align="center" style="padding:24px 12px"><table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background:#ffffff;border-radius:12px"><tr><td style="padding:32px 32px 24px;font-family:${EMAIL_FONT};font-size:15px;line-height:1.55;color:#111111">${body}</td></tr></table>${footer}</td></tr></table></body></html>`;
}
