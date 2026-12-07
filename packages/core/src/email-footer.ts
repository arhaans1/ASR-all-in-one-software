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
    ? `<tr><td align="center" style="padding:0 0 12px"><img src="${esc(logo)}" alt="${name}" width="160" style="display:block;margin:0 auto;max-height:40px;max-width:160px;width:auto;height:auto;border:0;outline:none;text-decoration:none" /></td></tr>`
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
