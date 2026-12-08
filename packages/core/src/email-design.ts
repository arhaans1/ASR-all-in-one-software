/**
 * Designed (HTML) emails for broadcasts and automations, in one of two kinds:
 * - blocks: a short list of blocks rendered to email-safe HTML (tables, inline styles, 600px wide).
 *   Merge tags in any text are filled per contact before rendering, and everything is escaped.
 * - html ("Custom HTML"): the team's own full HTML, cleaned when it's saved and again when it's sent
 *   (email-html.ts, server only). Merge tags are filled per contact with their values escaped.
 * Both get a plain-text version and the unsubscribe footer.
 */
import { z } from "zod";
import { zonedTimeToUtc } from "./availability";
import { youtubeId } from "./course-video";
import { SOCIAL_NETWORK_KEYS, SOCIAL_NETWORKS } from "./social-networks";

const COLOR = /^#[0-9a-f]{6}$/i;
const url = z
  .string()
  .trim()
  .max(2000)
  .refine((v) => v === "" || /^(https?:\/\/|mailto:|tel:|\{\{)/i.test(v), "Use a full link starting with https://");
const align = z.enum(["left", "center", "right"]).default("left");
const id = z.string().min(1).max(40);

export const emailBlockSchema = z.discriminatedUnion("type", [
  z.object({ id, type: z.literal("heading"), text: z.string().max(300), size: z.enum(["large", "medium", "small"]).default("large"), align }),
  z.object({ id, type: z.literal("text"), text: z.string().max(5000), align }),
  z.object({ id, type: z.literal("button"), label: z.string().max(80), url, color: z.string().regex(COLOR).optional(), align: align.default("center") }),
  z.object({ id, type: z.literal("image"), src: url, alt: z.string().max(200).default(""), link: url.default(""), width: z.number().int().min(10).max(100).default(100), align: align.default("center") }),
  z.object({ id, type: z.literal("divider") }),
  z.object({ id, type: z.literal("spacer"), height: z.number().int().min(4).max(96).default(24) }),
  // A video: its picture (a YouTube video's own when left empty) linking to it, with a "Watch" link under it.
  z.object({ id, type: z.literal("video"), url, thumbnail: url.default(""), caption: z.string().max(80).default("▶ Watch the video"), align: align.default("center") }),
  // Links to the business's social profiles, as coloured buttons (no pictures, so every inbox shows them).
  z.object({
    id,
    type: z.literal("social"),
    links: z.array(z.object({ network: z.enum(SOCIAL_NETWORK_KEYS), url })).max(8).default([]),
    align: align.default("center"),
  }),
  // A picture beside a heading, text and an optional button: two columns that stack on phones.
  z.object({
    id,
    type: z.literal("imagetext"),
    src: url,
    alt: z.string().max(200).default(""),
    imageSide: z.enum(["left", "right"]).default("left"),
    heading: z.string().max(200).default(""),
    text: z.string().max(2000).default(""),
    buttonLabel: z.string().max(80).default(""),
    buttonUrl: url.default(""),
  }),
  // A countdown timer to a date and time in a time zone (an animated picture, drawn when the email is opened).
  z.object({
    id,
    type: z.literal("countdown"),
    endsAt: z.string().regex(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})?$/, "Pick the date and time it counts down to").default(""),
    timeZone: z.string().max(64).default("Asia/Kolkata"),
    color: z.string().regex(COLOR).optional(),
    endedText: z.string().max(40).default("This offer has ended"),
  }),
  // A product card: picture, name, price and a "Buy now" button to its checkout. A snapshot of the product when it was
  // picked (or typed), so the email doesn't change if the product does.
  z.object({
    id,
    type: z.literal("product"),
    productId: z.string().max(40).default(""),
    src: url.default(""),
    name: z.string().max(200).default(""),
    price: z.string().max(80).default(""),
    description: z.string().max(1000).default(""),
    buttonLabel: z.string().max(80).default("Buy now"),
    url: url.default(""),
  }),
  // A coupon code in a dashed box, with a line of text and an optional button.
  z.object({
    id,
    type: z.literal("coupon"),
    heading: z.string().max(120).default("A gift for you"),
    code: z.string().max(40).default(""),
    text: z.string().max(500).default(""),
    buttonLabel: z.string().max(80).default(""),
    url: url.default(""),
    color: z.string().regex(COLOR).optional(),
  }),
]);

export const blockEmailDesignSchema = z.object({
  version: z.literal(1).default(1),
  kind: z.literal("blocks").optional(),
  /** Button and link colour. */
  brandColor: z.string().regex(COLOR).default("#4f46e5"),
  /** Page background behind the white card. */
  background: z.string().regex(COLOR).default("#f4f4f7"),
  /** Shown in the inbox list next to the subject (hidden in the email). */
  preheader: z.string().max(200).default(""),
  blocks: z.array(emailBlockSchema).max(60),
});

/** Gmail cuts off emails over about 102 KB, so custom HTML stays under that. */
export const MAX_EMAIL_HTML = 100_000;

/** "Custom HTML": the team's own email, pasted or uploaded. Cleaned on save and on send (email-html.ts). */
export const htmlEmailDesignSchema = z.object({
  version: z.literal(1).default(1),
  kind: z.literal("html"),
  html: z.string().trim().min(1, "Paste or upload your HTML").max(MAX_EMAIL_HTML, "That HTML is too big. Keep it under 100 KB (Gmail cuts off longer emails)."),
  /** Shown in the inbox list next to the subject (hidden in the email). */
  preheader: z.string().max(200).default(""),
});

export const emailDesignSchema = z.union([htmlEmailDesignSchema, blockEmailDesignSchema]);

export type EmailBlock = z.infer<typeof emailBlockSchema>;
export type BlockEmailDesign = z.infer<typeof blockEmailDesignSchema>;
export type HtmlEmailDesign = z.infer<typeof htmlEmailDesignSchema>;
export type EmailDesign = BlockEmailDesign | HtmlEmailDesign;
type Fill = (s: string) => string;

export const isHtmlDesign = (d: EmailDesign | null | undefined): d is HtmlEmailDesign => (d as { kind?: string } | null | undefined)?.kind === "html";

export function emptyHtmlDesign(): HtmlEmailDesign {
  return {
    version: 1,
    kind: "html",
    preheader: "",
    html: `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
</head>
<body style="margin:0;padding:0;background:#f4f4f7">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
<tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background:#ffffff;border-radius:12px">
<tr><td style="padding:32px;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;color:#333333">
<h1 style="margin:0 0 12px;font-size:24px;color:#111111">Hi {{contact.first_name | there}}</h1>
<p style="margin:0 0 16px">Write your message here.</p>
<a href="https://" style="display:inline-block;padding:12px 24px;background:#4f46e5;color:#ffffff;text-decoration:none;border-radius:8px">Book now</a>
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`,
  };
}

export function emptyEmailDesign(): BlockEmailDesign {
  return {
    version: 1,
    brandColor: "#4f46e5",
    background: "#f4f4f7",
    preheader: "",
    blocks: [
      { id: "h1", type: "heading", text: "Hi {{contact.first_name | there}}", size: "large", align: "left" },
      { id: "t1", type: "text", text: "Write your message here.", align: "left" },
      { id: "b1", type: "button", label: "Book now", url: "https://", align: "center" },
    ],
  };
}

/** Defaults without re-validating (designs are validated when saved; filled merge tags may not look like links). */
function withDefaults(d: BlockEmailDesign): BlockEmailDesign {
  return { version: 1, brandColor: COLOR.test(d.brandColor ?? "") ? d.brandColor : "#4f46e5", background: COLOR.test(d.background ?? "") ? d.background : "#f4f4f7", preheader: d.preheader ?? "", blocks: Array.isArray(d.blocks) ? d.blocks : [] };
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
/** A link that goes somewhere: https://… with a host, mailto: or tel:. A bare "https://" (the designer's and starter designs' placeholder) is no link. */
const safeHref = (u: string) => (/^(https?:\/\/[^\s/?#]+|mailto:\S|tel:\S)/i.test(u.trim()) ? esc(u.trim()) : "");
/** True when a button or image link is still the bare "https://" placeholder (or empty): it's left out of the email. */
export const linkMissing = (u: string) => !/^(https?:\/\/[^\s/?#]+|mailto:\S|tel:\S|\{\{)/i.test(u.trim());
const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

/** Text with **bold**, *italic* and links (bare https://… or [label](https://…)); line breaks kept. */
export function inlineHtml(text: string, linkColor: string) {
  const parts: string[] = [];
  const re = /\[([^\]]{1,200})\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<]+[^\s<.,;:!?)\]])/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    parts.push(fmt(text.slice(last, m.index)));
    const href = m[2] ?? m[3]!;
    parts.push(`<a href="${esc(href)}" style="color:${linkColor};text-decoration:underline">${fmt(m[1] ?? m[3]!)}</a>`);
    last = m.index! + m[0].length;
  }
  parts.push(fmt(text.slice(last)));
  return parts.join("").replace(/\r?\n/g, "<br>");
}
function fmt(s: string) {
  return esc(s)
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
}

// ── Video and social links ─────────────────────────────────────────────────────────────

export { SOCIAL_NETWORKS };

/** The picture shown for a video block: its own, or the YouTube video's. */
export function videoThumbnail(b: { url: string; thumbnail: string }) {
  if (b.thumbnail.trim()) return b.thumbnail.trim();
  const yt = youtubeId(b.url);
  return yt ? `https://img.youtube.com/vi/${yt}/hqdefault.jpg` : "";
}

// ── Countdown timer ─────────────────────────────────────────────────────────────────────

type CountdownBlock = Extract<EmailBlock, { type: "countdown" }>;

const validZone = (tz: string) => {
  try {
    new Intl.DateTimeFormat("en-IN", { timeZone: tz });
    return tz;
  } catch {
    return "Asia/Kolkata";
  }
};

/** The moment a countdown block counts down to, or null until a date and time is picked. */
export function countdownEnds(b: Pick<CountdownBlock, "endsAt" | "timeZone">): Date | null {
  if (!b.endsAt) return null;
  const [ymd, hhmm] = b.endsAt.split("T") as [string, string];
  const at = zonedTimeToUtc(ymd, hhmm, validZone(b.timeZone));
  return Number.isNaN(at.getTime()) ? null : at;
}

/** "Ends 20 Dec 2026, 7:00 pm" in the block's time zone. */
export function countdownLabel(b: Pick<CountdownBlock, "endsAt" | "timeZone">) {
  const at = countdownEnds(b);
  if (!at) return "";
  const when = new Intl.DateTimeFormat("en-IN", { timeZone: validZone(b.timeZone), day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }).format(at);
  return `Ends ${when}`;
}

/** The app's address for the timer picture: the page's own in the browser (the designer's preview), APP_URL when sending. */
const countdownOrigin = () => (globalThis as { location?: { origin?: string } }).location?.origin ?? (process.env.APP_URL ?? "").trim().replace(/\/+$/, "");

/** The timer picture's link (GET /api/email/countdown, email-countdown.ts). Also usable in Custom HTML emails. */
export function countdownImageUrl(b: Pick<CountdownBlock, "endsAt" | "timeZone" | "color" | "endedText">, brandColor: string, origin = countdownOrigin()) {
  const at = countdownEnds(b);
  if (!at || !origin) return null;
  const q = new URLSearchParams({ to: String(Math.floor(at.getTime() / 1000)), c: (b.color ?? brandColor).replace("#", "") });
  if (b.endedText.trim()) q.set("x", b.endedText.trim());
  return `${origin}/api/email/countdown?${q}`;
}

function blockHtml(b: EmailBlock, d: BlockEmailDesign, fill: Fill): string {
  const td = (inner: string, style = "") => `<tr><td style="padding:0 32px;${style}">${inner}</td></tr>`;
  switch (b.type) {
    case "heading": {
      const size = b.size === "large" ? 26 : b.size === "medium" ? 20 : 16;
      return td(`<h${b.size === "large" ? 1 : b.size === "medium" ? 2 : 3} style="margin:0 0 12px;font-family:${FONT};font-size:${size}px;line-height:1.3;font-weight:700;color:#111111;text-align:${b.align}">${inlineHtml(fill(b.text), d.brandColor)}</h${b.size === "large" ? 1 : b.size === "medium" ? 2 : 3}>`);
    }
    case "text":
      return td(`<p style="margin:0 0 16px;font-family:${FONT};font-size:15px;line-height:1.6;color:#333333;text-align:${b.align}">${inlineHtml(fill(b.text), d.brandColor)}</p>`);
    case "button": {
      const href = safeHref(fill(b.url));
      if (!href || !b.label.trim()) return "";
      const color = b.color ?? d.brandColor;
      return td(
        `<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="${b.align}" style="margin:8px ${b.align === "center" ? "auto" : "0"} 20px"><tr><td style="border-radius:8px;background:${color}"><a href="${href}" style="display:inline-block;padding:12px 24px;font-family:${FONT};font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:8px">${esc(fill(b.label))}</a></td></tr></table>`,
      );
    }
    case "image": {
      const src = safeHref(fill(b.src));
      if (!src || !/^https?:/i.test(src)) return "";
      const img = `<img src="${src}" alt="${esc(fill(b.alt))}" width="${Math.round(5.36 * b.width)}" style="display:block;width:${b.width}%;max-width:100%;height:auto;border:0;margin:${b.align === "center" ? "0 auto" : b.align === "right" ? "0 0 0 auto" : "0"}">`;
      const link = safeHref(fill(b.link));
      return td(link ? `<a href="${link}">${img}</a>` : img, "padding-bottom:16px");
    }
    case "divider":
      return td(`<hr style="border:0;border-top:1px solid #e5e5ea;margin:8px 0 20px">`);
    case "spacer":
      return `<tr><td style="height:${b.height}px;line-height:${b.height}px;font-size:0">&nbsp;</td></tr>`;
    case "video": {
      const href = safeHref(fill(b.url));
      if (!href) return "";
      const thumb = safeHref(videoThumbnail({ url: fill(b.url), thumbnail: fill(b.thumbnail) }));
      const caption = fill(b.caption).trim() || "Watch the video";
      const link = `<a href="${href}" style="font-family:${FONT};font-size:15px;font-weight:600;color:${d.brandColor};text-decoration:none">${esc(caption)}</a>`;
      const img = thumb && /^https?:/i.test(thumb) ? `<a href="${href}"><img src="${thumb}" alt="${esc(caption)}" width="536" style="display:block;width:100%;max-width:100%;height:auto;border:0;border-radius:8px"></a>` : "";
      return td(`${img}<p style="margin:${img ? "8px" : "0"} 0 16px;text-align:${b.align}">${link}</p>`);
    }
    case "social": {
      const links = b.links.map((l) => ({ ...l, href: safeHref(fill(l.url)) })).filter((l) => l.href);
      if (!links.length) return "";
      const pills = links
        .map((l) => {
          const n = SOCIAL_NETWORKS[l.network];
          return `<td style="padding:0 4px 8px"><a href="${l.href}" style="display:inline-block;padding:7px 14px;border-radius:999px;background:${n.color || d.brandColor};font-family:${FONT};font-size:13px;font-weight:600;color:#ffffff;text-decoration:none">${n.label}</a></td>`;
        })
        .join("");
      return td(`<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="${b.align}" style="margin:0 ${b.align === "center" ? "auto" : "0"} 12px"><tr>${pills}</tr></table>`);
    }
    case "imagetext": {
      const src = safeHref(fill(b.src));
      const img = src && /^https?:/i.test(src) ? `<img src="${src}" alt="${esc(fill(b.alt))}" width="256" style="display:block;width:100%;max-width:256px;height:auto;border:0;border-radius:8px">` : "";
      const heading = fill(b.heading).trim();
      const text = fill(b.text).trim();
      const href = safeHref(fill(b.buttonUrl));
      const label = fill(b.buttonLabel).trim();
      const button = href && label ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 0"><tr><td style="border-radius:8px;background:${d.brandColor}"><a href="${href}" style="display:inline-block;padding:10px 20px;font-family:${FONT};font-size:14px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:8px">${esc(label)}</a></td></tr></table>` : "";
      const words = `${heading ? `<h3 style="margin:0 0 8px;font-family:${FONT};font-size:18px;line-height:1.3;font-weight:700;color:#111111">${inlineHtml(heading, d.brandColor)}</h3>` : ""}${text ? `<p style="margin:0 0 12px;font-family:${FONT};font-size:15px;line-height:1.6;color:#333333">${inlineHtml(text, d.brandColor)}</p>` : ""}${button}`;
      if (!img && !words) return "";
      if (!img) return td(words, "padding-bottom:16px");
      if (!words) return td(img, "padding-bottom:16px");
      // Hybrid columns: side by side in a 600px email, stacked (picture first) on narrow screens without media queries;
      // dir="rtl" puts the picture on the right while keeping it first when stacked. Outlook gets a plain two-cell table.
      const right = b.imageSide === "right";
      const col = (inner: string, valign = "top") => `<div dir="ltr" style="display:inline-block;width:100%;max-width:280px;vertical-align:${valign};text-align:left"><div style="padding:0 12px 16px">${inner}</div></div>`;
      return `<tr><td dir="${right ? "rtl" : "ltr"}" style="padding:0 20px;font-size:0;text-align:center"><!--[if mso]><table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0" dir="${right ? "rtl" : "ltr"}"><tr><td width="280" valign="top" dir="ltr"><![endif]-->${col(img)}<!--[if mso]></td><td width="280" valign="middle" dir="ltr"><![endif]-->${col(words, "middle")}<!--[if mso]></td></tr></table><![endif]--></td></tr>`;
    }
    case "product": {
      const name = fill(b.name).trim();
      const href = safeHref(fill(b.url));
      if (!name && !href) return "";
      const src = safeHref(fill(b.src));
      const img = src && /^https?:/i.test(src) ? `<img src="${src}" alt="${esc(name)}" width="496" style="display:block;width:100%;max-width:100%;height:auto;border:0;border-radius:8px;margin:0 0 12px">` : "";
      const price = fill(b.price).trim();
      const description = fill(b.description).trim();
      const label = fill(b.buttonLabel).trim() || "Buy now";
      const inner = `${href && img ? `<a href="${href}">${img}</a>` : img}${name ? `<h3 style="margin:0 0 4px;font-family:${FONT};font-size:18px;line-height:1.3;font-weight:700;color:#111111">${esc(name)}</h3>` : ""}${price ? `<p style="margin:0 0 8px;font-family:${FONT};font-size:17px;font-weight:700;color:${d.brandColor}">${esc(price)}</p>` : ""}${description ? `<p style="margin:0 0 12px;font-family:${FONT};font-size:14px;line-height:1.6;color:#555555">${inlineHtml(description, d.brandColor)}</p>` : ""}${href ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 0"><tr><td style="border-radius:8px;background:${d.brandColor}"><a href="${href}" style="display:inline-block;padding:11px 22px;font-family:${FONT};font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:8px">${esc(label)}</a></td></tr></table>` : ""}`;
      return td(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 20px;border:1px solid #e5e5ea;border-radius:12px"><tr><td style="padding:20px">${inner}</td></tr></table>`);
    }
    case "coupon": {
      const code = fill(b.code).trim();
      if (!code) return "";
      const color = b.color ?? d.brandColor;
      const heading = fill(b.heading).trim();
      const text = fill(b.text).trim();
      const href = safeHref(fill(b.url));
      const label = fill(b.buttonLabel).trim();
      const button = href && label ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="margin:12px auto 0"><tr><td style="border-radius:8px;background:${color}"><a href="${href}" style="display:inline-block;padding:11px 22px;font-family:${FONT};font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:8px">${esc(label)}</a></td></tr></table>` : "";
      return td(
        `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 20px;border:2px dashed ${color};border-radius:12px"><tr><td style="padding:20px;text-align:center">${heading ? `<p style="margin:0 0 8px;font-family:${FONT};font-size:16px;font-weight:700;color:#111111">${esc(heading)}</p>` : ""}<p style="margin:0;font-family:'Courier New',Courier,monospace;font-size:26px;font-weight:700;letter-spacing:3px;color:${color}">${esc(code)}</p>${text ? `<p style="margin:8px 0 0;font-family:${FONT};font-size:14px;line-height:1.5;color:#555555">${inlineHtml(text, d.brandColor)}</p>` : ""}${button}</td></tr></table>`,
      );
    }
    case "countdown": {
      const src = countdownImageUrl(b, d.brandColor);
      if (!src) return "";
      return td(`<img src="${esc(src)}" alt="${esc(countdownLabel(b))}" width="480" height="100" style="display:block;width:480px;max-width:100%;height:auto;border:0;margin:0 auto">`, "padding-bottom:16px");
    }
  }
}

/** The full HTML email. `footerHtml` (unsubscribe, address) goes under the card. */
export function renderEmailHtml(design: EmailDesign, fill: Fill = (s) => s, opts: { subject?: string; footerHtml?: string } = {}) {
  if (isHtmlDesign(design)) return renderCustomHtml(design, fill, opts);
  const d = withDefaults(design);
  const rows = d.blocks.map((b) => blockHtml(b, d, fill)).join("");
  const pre = d.preheader ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(fill(d.preheader))}</div>` : "";
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(opts.subject ?? "")}</title></head><body style="margin:0;padding:0;background:${d.background}">${pre}<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${d.background}"><tr><td align="center" style="padding:24px 12px"><table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background:#ffffff;border-radius:12px"><tr><td style="height:32px"></td></tr>${rows}<tr><td style="height:16px"></td></tr></table>${opts.footerHtml ? `<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px"><tr><td style="padding:16px 32px;font-family:${FONT};font-size:12px;line-height:1.5;color:#8a8a93;text-align:center">${opts.footerHtml}</td></tr></table>` : ""}</td></tr></table></body></html>`;
}

/** The plain-text version (also what's stored on the message). */
export function renderEmailText(design: EmailDesign, fill: Fill = (s) => s) {
  if (isHtmlDesign(design)) return htmlToText(fillHtml(design.html, fill));
  const out: string[] = [];
  for (const b of withDefaults(design).blocks) {
    if (b.type === "heading" || b.type === "text") out.push(fill(b.text).replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, "$1 ($2)").replace(/\*\*(.+?)\*\*/g, "$1"));
    else if (b.type === "button" && b.label.trim() && safeHref(fill(b.url))) out.push(`${fill(b.label)}: ${fill(b.url).trim()}`);
    else if (b.type === "image" && b.link && safeHref(fill(b.link))) out.push(`${fill(b.alt) || "Image"}: ${fill(b.link).trim()}`);
    else if (b.type === "divider") out.push("—");
    else if (b.type === "countdown" && countdownLabel(b)) out.push(countdownLabel(b));
    else if (b.type === "imagetext") {
      const parts = [fill(b.heading).trim(), fill(b.text).replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, "$1 ($2)").replace(/\*\*(.+?)\*\*/g, "$1").trim()];
      if (b.buttonLabel.trim() && safeHref(fill(b.buttonUrl))) parts.push(`${fill(b.buttonLabel).trim()}: ${fill(b.buttonUrl).trim()}`);
      if (parts.some(Boolean)) out.push(parts.filter(Boolean).join("\n"));
    }
    else if (b.type === "product") {
      const href = safeHref(fill(b.url)) ? fill(b.url).trim() : "";
      const parts = [[fill(b.name).trim(), fill(b.price).trim()].filter(Boolean).join(" - "), fill(b.description).replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, "$1 ($2)").replace(/\*\*(.+?)\*\*/g, "$1").trim()];
      if (href) parts.push(`${fill(b.buttonLabel).trim() || "Buy now"}: ${href}`);
      if (parts.some(Boolean)) out.push(parts.filter(Boolean).join("\n"));
    }
    else if (b.type === "coupon" && fill(b.code).trim()) {
      const parts = [fill(b.heading).trim(), `Code: ${fill(b.code).trim()}`, fill(b.text).trim()];
      if (b.buttonLabel.trim() && safeHref(fill(b.url))) parts.push(`${fill(b.buttonLabel).trim()}: ${fill(b.url).trim()}`);
      out.push(parts.filter(Boolean).join("\n"));
    }
    else if (b.type === "video" && safeHref(fill(b.url))) out.push(`${fill(b.caption).replace(/^▶\s*/, "") || "Watch the video"}: ${fill(b.url).trim()}`);
    else if (b.type === "social") {
      const links = b.links.filter((l) => safeHref(fill(l.url))).map((l) => `${SOCIAL_NETWORKS[l.network].label}: ${fill(l.url).trim()}`);
      if (links.length) out.push(links.join("\n"));
    }
  }
  return out.join("\n\n").trim();
}

/** Every bit of text in the design (for merge-tag and trigger-link checks). */
export function designText(design: EmailDesign) {
  if (isHtmlDesign(design)) return `${design.html} ${design.preheader}`;
  return design.blocks
    .map((b) => (b.type === "heading" || b.type === "text" ? b.text : b.type === "button" ? `${b.label} ${b.url}` : b.type === "image" ? `${b.src} ${b.alt} ${b.link}` : b.type === "video" ? `${b.url} ${b.thumbnail} ${b.caption}` : b.type === "social" ? b.links.map((l) => l.url).join(" ") : b.type === "imagetext" ? `${b.src} ${b.alt} ${b.heading} ${b.text} ${b.buttonLabel} ${b.buttonUrl}` : b.type === "product" ? `${b.src} ${b.name} ${b.price} ${b.description} ${b.buttonLabel} ${b.url}` : b.type === "coupon" ? `${b.heading} ${b.code} ${b.text} ${b.buttonLabel} ${b.url}` : ""))
    .concat(design.preheader)
    .join(" ");
}

/** The design with merge tags filled for one contact (text, labels, links). */
export function fillDesign(design: EmailDesign, fill: Fill): EmailDesign {
  if (isHtmlDesign(design)) return { ...design, html: fillHtml(design.html, fill), preheader: fill(design.preheader ?? "") };
  const d = withDefaults(design);
  return {
    ...d,
    preheader: fill(d.preheader),
    blocks: d.blocks.map((b): EmailBlock => {
      switch (b.type) {
        case "heading":
        case "text":
          return { ...b, text: fill(b.text) };
        case "button":
          return { ...b, label: fill(b.label), url: fill(b.url) };
        case "image":
          return { ...b, src: fill(b.src), alt: fill(b.alt), link: fill(b.link) };
        case "video":
          return { ...b, url: fill(b.url), thumbnail: fill(b.thumbnail), caption: fill(b.caption) };
        case "social":
          return { ...b, links: b.links.map((l) => ({ ...l, url: fill(l.url) })) };
        case "imagetext":
          return { ...b, src: fill(b.src), alt: fill(b.alt), heading: fill(b.heading), text: fill(b.text), buttonLabel: fill(b.buttonLabel), buttonUrl: fill(b.buttonUrl) };
        case "product":
          return { ...b, src: fill(b.src), name: fill(b.name), price: fill(b.price), description: fill(b.description), buttonLabel: fill(b.buttonLabel), url: fill(b.url) };
        case "coupon":
          return { ...b, heading: fill(b.heading), code: fill(b.code), text: fill(b.text), buttonLabel: fill(b.buttonLabel), url: fill(b.url) };
        default:
          return b;
      }
    }),
  };
}

// ── Custom HTML ─────────────────────────────────────────────────────────────────────────

const MERGE_TAG = /\{\{[^{}]{1,200}\}\}/g;

/** Fills each merge tag on its own and escapes the value, so a contact's details can't add markup. */
export function fillHtml(html: string, fill: Fill) {
  return html.replace(MERGE_TAG, (tag) => esc(fill(tag)));
}

/**
 * Custom HTML as sent: the team's document (or a fragment, wrapped in a plain page), with the hidden
 * preheader at the top of the body and the unsubscribe footer at the bottom. Assumes the HTML was
 * cleaned (email-html.ts) — the server cleans it again right before sending.
 */
function renderCustomHtml(d: HtmlEmailDesign, fill: Fill, opts: { subject?: string; footerHtml?: string }) {
  let html = fillHtml(d.html ?? "", fill);
  if (!/<body[\s>]/i.test(html)) {
    html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(opts.subject ?? "")}</title></head><body style="margin:0;padding:0">${html}</body></html>`;
  } else if (!/^\s*<!doctype/i.test(html)) {
    html = `<!doctype html>${html}`;
  }
  const pre = d.preheader ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(fill(d.preheader))}</div>` : "";
  if (pre) html = html.replace(/<body[^>]*>/i, (tag) => tag + pre);
  if (opts.footerHtml) {
    const footer = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" style="padding:16px 32px;font-family:${FONT};font-size:12px;line-height:1.5;color:#8a8a93;text-align:center">${opts.footerHtml}</td></tr></table>`;
    const end = html.search(/<\/body>(?![\s\S]*<\/body>)/i);
    html = end >= 0 ? html.slice(0, end) + footer + html.slice(end) : html + footer;
  }
  return html;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", copy: "©", reg: "®", trade: "™", hellip: "…", mdash: "—", ndash: "–", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", bull: "•", middot: "·", rarr: "→", larr: "←", zwnj: "", zwj: "", shy: "" };

function decodeEntities(s: string) {
  return s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/**
 * The plain-text version of an HTML email: no head, styles or comments; links as "label (url)";
 * paragraphs, rows and headings on their own lines; list items with a dash; entities decoded.
 */
export function htmlToText(html: string) {
  let s = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(head|style|script|title|noscript|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<img\b[^>]*>/gi, (tag) => {
      const alt = /\balt\s*=\s*("([^"]*)"|'([^']*)')/i.exec(tag);
      return alt ? ` ${alt[2] ?? alt[3] ?? ""} ` : " ";
    })
    .replace(/<a\b[^>]*?\bhref\s*=\s*("([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a\s*>/gi, (_m, _q, h1?: string, h2?: string, inner = "") => {
      // Entities stay encoded until the end, so a "<" inside an address isn't taken for a tag.
      const href = (h1 ?? h2 ?? "").trim();
      const label = inner.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
      if (!/^(https?:|mailto:|tel:)/i.test(decodeEntities(href))) return ` ${label} `;
      const shown = href.replace(/^mailto:/i, "").replace(/</g, "&lt;");
      return !label || decodeEntities(label) === decodeEntities(shown) ? ` ${shown} ` : ` ${label} (${shown}) `;
    })
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<hr\b[^>]*>/gi, "\n—\n")
    .replace(/<\/?(p|div|tr|table|h[1-6]|ul|ol|blockquote|section|article|header|footer|center|pre)\b[^>]*>/gi, "\n")
    .replace(/<\/t[dh]\s*>/gi, " ")
    .replace(/<[^>]+>/g, "");
  s = decodeEntities(s);
  return s
    .replace(/[ \t\f\v\u00a0]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Ready-made designs in every account's template library (copied when used; edit them like any design). */
export const STARTER_EMAIL_TEMPLATES: { key: string; name: string; subject: string; design: BlockEmailDesign }[] = [
  {
    key: "welcome",
    name: "Welcome",
    subject: "Welcome to {{location.name}}, {{contact.first_name | friend}}",
    design: {
      version: 1,
      brandColor: "#4f46e5",
      background: "#f4f4f7",
      preheader: "Here's what happens next.",
      blocks: [
        { id: "h1", type: "heading", text: "Welcome, {{contact.first_name | friend}}!", size: "large", align: "left" },
        { id: "t1", type: "text", text: "Thank you for joining {{location.name}}. Here's what happens next:\n\n1. Write the first step here.\n2. Write the second step here.\n3. Write the third step here.", align: "left" },
        { id: "b1", type: "button", label: "Get started", url: "https://", align: "center" },
        { id: "t2", type: "text", text: "Just reply to this email if you have any questions.", align: "left" },
      ],
    },
  },
  {
    key: "offer",
    name: "Offer",
    subject: "{{contact.first_name | Friend}}, a special offer for you",
    design: {
      version: 1,
      brandColor: "#dc2626",
      background: "#fff7ed",
      preheader: "For a short time only.",
      blocks: [
        { id: "h1", type: "heading", text: "20% off, this week only", size: "large", align: "center" },
        { id: "t1", type: "text", text: "Hi {{contact.first_name | there}}, write what the offer is, who it's for and what they get.", align: "center" },
        { id: "b1", type: "button", label: "Claim the offer", url: "https://", align: "center" },
        { id: "d1", type: "divider" },
        { id: "t2", type: "text", text: "The offer ends on (date). Write any conditions here.", align: "center" },
      ],
    },
  },
  {
    key: "newsletter",
    name: "Newsletter",
    subject: "This month at {{location.name}}",
    design: {
      version: 1,
      brandColor: "#0f766e",
      background: "#f4f4f7",
      preheader: "Three things worth knowing this month.",
      blocks: [
        { id: "h1", type: "heading", text: "This month at {{location.name}}", size: "large", align: "left" },
        { id: "t0", type: "text", text: "Hi {{contact.first_name | there}}, here's what's new.", align: "left" },
        { id: "h2", type: "heading", text: "First story", size: "medium", align: "left" },
        { id: "t1", type: "text", text: "Two or three lines about it.", align: "left" },
        { id: "d1", type: "divider" },
        { id: "h3", type: "heading", text: "Second story", size: "medium", align: "left" },
        { id: "t2", type: "text", text: "Two or three lines about it.", align: "left" },
        { id: "b1", type: "button", label: "Read more", url: "https://", align: "left" },
      ],
    },
  },
  {
    key: "event",
    name: "Event invitation",
    subject: "You're invited, {{contact.first_name | friend}}",
    design: {
      version: 1,
      brandColor: "#7c3aed",
      background: "#f5f3ff",
      preheader: "Save your seat.",
      blocks: [
        { id: "h1", type: "heading", text: "You're invited", size: "large", align: "center" },
        { id: "t1", type: "text", text: "**What:** the event name\n**When:** the date and time\n**Where:** the place or online link", align: "center" },
        { id: "b1", type: "button", label: "Save my seat", url: "https://", align: "center" },
        { id: "t2", type: "text", text: "Seats are limited, so reply soon.", align: "center" },
      ],
    },
  },
];

/** What "Write with AI" in the email designer returns (docs/EMAIL-TEMPLATES.md "Write with AI"). */
export type EmailDraft = { subject: string; preheader: string; heading: string; paragraphs: string[]; buttonLabel: string; buttonUrl: string };

/**
 * Puts an AI draft into a block design: its heading, text and button replace the design's heading, text and button
 * blocks, where the first of them was (else at the top); pictures, videos, products and the rest stay as they are.
 */
export function applyEmailDraft(design: BlockEmailDesign, draft: EmailDraft, newId: () => string): BlockEmailDesign {
  const fresh: EmailBlock[] = [];
  if (draft.heading.trim()) fresh.push({ id: newId(), type: "heading", text: draft.heading.trim(), size: "large", align: "left" });
  for (const p of draft.paragraphs) if (p.trim()) fresh.push({ id: newId(), type: "text", text: p.trim(), align: "left" });
  if (draft.buttonLabel.trim()) fresh.push({ id: newId(), type: "button", label: draft.buttonLabel.trim(), url: draft.buttonUrl || "https://", align: "center" });
  const isWords = (b: EmailBlock) => b.type === "heading" || b.type === "text" || b.type === "button";
  const at = design.blocks.findIndex(isWords);
  const kept = design.blocks.filter((b) => !isWords(b));
  const insertAt = at < 0 ? 0 : design.blocks.slice(0, at).filter((b) => !isWords(b)).length;
  return { ...design, preheader: draft.preheader.trim().slice(0, 200), blocks: [...kept.slice(0, insertAt), ...fresh, ...kept.slice(insertAt)].slice(0, 60) };
}
