/**
 * Designed (HTML) emails for broadcasts and automations: a short list of blocks rendered to
 * email-safe HTML (tables, inline styles, 600px wide) plus a plain-text version. Merge tags in any
 * text are filled per contact before rendering, and everything is escaped.
 */
import { z } from "zod";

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
]);

export const emailDesignSchema = z.object({
  version: z.literal(1).default(1),
  /** Button and link colour. */
  brandColor: z.string().regex(COLOR).default("#4f46e5"),
  /** Page background behind the white card. */
  background: z.string().regex(COLOR).default("#f4f4f7"),
  /** Shown in the inbox list next to the subject (hidden in the email). */
  preheader: z.string().max(200).default(""),
  blocks: z.array(emailBlockSchema).max(60),
});

export type EmailBlock = z.infer<typeof emailBlockSchema>;
export type EmailDesign = z.infer<typeof emailDesignSchema>;
type Fill = (s: string) => string;

export function emptyEmailDesign(): EmailDesign {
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
function withDefaults(d: EmailDesign): EmailDesign {
  return { version: 1, brandColor: COLOR.test(d.brandColor ?? "") ? d.brandColor : "#4f46e5", background: COLOR.test(d.background ?? "") ? d.background : "#f4f4f7", preheader: d.preheader ?? "", blocks: Array.isArray(d.blocks) ? d.blocks : [] };
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const safeHref = (u: string) => (/^(https?:\/\/|mailto:|tel:)/i.test(u.trim()) ? esc(u.trim()) : "");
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

function blockHtml(b: EmailBlock, d: EmailDesign, fill: Fill): string {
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
  }
}

/** The full HTML email. `footerHtml` (unsubscribe, address) goes under the card. */
export function renderEmailHtml(design: EmailDesign, fill: Fill = (s) => s, opts: { subject?: string; footerHtml?: string } = {}) {
  const d = withDefaults(design);
  const rows = d.blocks.map((b) => blockHtml(b, d, fill)).join("");
  const pre = d.preheader ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(fill(d.preheader))}</div>` : "";
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(opts.subject ?? "")}</title></head><body style="margin:0;padding:0;background:${d.background}">${pre}<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${d.background}"><tr><td align="center" style="padding:24px 12px"><table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background:#ffffff;border-radius:12px"><tr><td style="height:32px"></td></tr>${rows}<tr><td style="height:16px"></td></tr></table>${opts.footerHtml ? `<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px"><tr><td style="padding:16px 32px;font-family:${FONT};font-size:12px;line-height:1.5;color:#8a8a93;text-align:center">${opts.footerHtml}</td></tr></table>` : ""}</td></tr></table></body></html>`;
}

/** The plain-text version (also what's stored on the message). */
export function renderEmailText(design: EmailDesign, fill: Fill = (s) => s) {
  const out: string[] = [];
  for (const b of withDefaults(design).blocks) {
    if (b.type === "heading" || b.type === "text") out.push(fill(b.text).replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, "$1 ($2)").replace(/\*\*(.+?)\*\*/g, "$1"));
    else if (b.type === "button" && b.label.trim() && safeHref(fill(b.url))) out.push(`${fill(b.label)}: ${fill(b.url).trim()}`);
    else if (b.type === "image" && b.link && safeHref(fill(b.link))) out.push(`${fill(b.alt) || "Image"}: ${fill(b.link).trim()}`);
    else if (b.type === "divider") out.push("—");
  }
  return out.join("\n\n").trim();
}

/** Every bit of text in the design (for merge-tag and trigger-link checks). */
export function designText(design: EmailDesign) {
  return design.blocks
    .map((b) => (b.type === "heading" || b.type === "text" ? b.text : b.type === "button" ? `${b.label} ${b.url}` : b.type === "image" ? `${b.src} ${b.alt} ${b.link}` : ""))
    .concat(design.preheader)
    .join(" ");
}

/** The design with merge tags filled for one contact (text, labels, links). */
export function fillDesign(design: EmailDesign, fill: Fill): EmailDesign {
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
        default:
          return b;
      }
    }),
  };
}

/** Ready-made designs in every account's template library (copied when used; edit them like any design). */
export const STARTER_EMAIL_TEMPLATES: { key: string; name: string; subject: string; design: EmailDesign }[] = [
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
