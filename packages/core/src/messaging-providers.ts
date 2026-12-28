import { createHmac, timingSafeEqual } from "node:crypto";
import { loadNodemailer } from "./lazy-modules";

/** Sending through the client's own accounts: SMTP for email, the WhatsApp Cloud API. */

export type SmtpSettings = { host: string; port: number; secure: boolean; user: string };
export type MailMessage = {
  from: string;
  to: string;
  /** Copies: Cc is shown to everyone, Bcc isn't (never written into the message's headers). */
  cc?: string[];
  bcc?: string[];
  subject: string;
  text: string;
  html?: string;
  replyTo?: string;
  headers?: Record<string, string>;
  attachments?: { filename: string; contentType: string; content: Buffer }[];
};
export type MailTransport = { sendMail(m: MailMessage): Promise<{ messageId?: string }>; verify(): Promise<unknown> };
export type TransportFactory = (s: SmtpSettings, password: string) => MailTransport;

/** SMTP through nodemailer, which loads on the first send or check (not with every page). */
export const smtpTransport: TransportFactory = (s, password) => {
  let made: Promise<MailTransport> | null = null;
  const get = () =>
    (made ??= loadNodemailer().then(
      (nodemailer) =>
        nodemailer.createTransport({ host: s.host, port: s.port, secure: s.secure, auth: { user: s.user, pass: password }, connectionTimeout: 10_000, greetingTimeout: 10_000 }) as unknown as MailTransport,
    ));
  return { sendMail: async (m) => (await get()).sendMail(m), verify: async () => (await get()).verify() };
};

export class ChannelError extends Error {}

const GRAPH = "https://graph.facebook.com/v21.0";
/** The Graph API base the WhatsApp calls use. */
export const WHATSAPP_GRAPH = GRAPH;

export async function sendWhatsAppText(phoneNumberId: string, token: string, to: string, body: string, f: typeof fetch = fetch): Promise<string> {
  const res = await f(`${GRAPH}/${encodeURIComponent(phoneNumberId)}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to: to.replace(/\D/g, ""), type: "text", text: { body, preview_url: true } }),
  });
  const json = (await res.json().catch(() => ({}))) as { messages?: { id: string }[]; error?: { message?: string } };
  if (!res.ok || !json.messages?.[0]?.id) throw new ChannelError(json.error?.message ?? `WhatsApp returned ${res.status}`);
  return json.messages[0].id;
}

/** Downloads an incoming Cloud API file: looks up its short-lived link, then fetches it with the token. */
export async function downloadWhatsAppMedia(mediaId: string, token: string, maxBytes: number, f: typeof fetch = fetch): Promise<{ data: Buffer; mimeType: string } | { tooBig: true }> {
  const meta = await f(`${GRAPH}/${encodeURIComponent(mediaId)}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) });
  const info = (await meta.json().catch(() => ({}))) as { url?: string; mime_type?: string; file_size?: number; error?: { message?: string } };
  if (!meta.ok || !info.url) throw new ChannelError(info.error?.message ?? `WhatsApp returned ${meta.status}`);
  if (Number(info.file_size ?? 0) > maxBytes) return { tooBig: true };
  const res = await f(info.url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new ChannelError(`WhatsApp returned ${res.status} for the file`);
  const data = Buffer.from(await res.arrayBuffer());
  if (data.length > maxBytes) return { tooBig: true };
  return { data, mimeType: info.mime_type ?? res.headers.get("content-type") ?? "" };
}

/** A file by link (image or document) with an optional caption (Cloud API fetches the link). */
export async function sendWhatsAppMedia(phoneNumberId: string, token: string, to: string, media: { url: string; filename: string; contentType: string }, caption: string, f: typeof fetch = fetch): Promise<string> {
  const image = /^image\/(png|jpeg)$/.test(media.contentType);
  const payload = image ? { type: "image", image: { link: media.url, ...(caption ? { caption } : {}) } } : { type: "document", document: { link: media.url, filename: media.filename, ...(caption ? { caption } : {}) } };
  const res = await f(`${GRAPH}/${encodeURIComponent(phoneNumberId)}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to: to.replace(/\D/g, ""), ...payload }),
  });
  const json = (await res.json().catch(() => ({}))) as { messages?: { id: string }[]; error?: { message?: string } };
  if (!res.ok || !json.messages?.[0]?.id) throw new ChannelError(json.error?.message ?? `WhatsApp returned ${res.status}`);
  return json.messages[0].id;
}

/** Builds the full MIME message (used to send attachments through SES). */
export async function buildRawEmail(m: MailMessage): Promise<Buffer> {
  const t = (await loadNodemailer()).createTransport({ streamTransport: true, buffer: true, newline: "unix" });
  const info = (await t.sendMail({ from: m.from, to: m.to, ...(m.cc?.length ? { cc: m.cc } : {}), replyTo: m.replyTo, subject: m.subject, text: m.text, html: m.html, headers: m.headers, attachments: m.attachments })) as unknown as { message: Buffer };
  return info.message;
}

/** An approved WhatsApp template (needed outside the 24-hour reply window). */
export async function sendWhatsAppTemplate(
  phoneNumberId: string,
  token: string,
  to: string,
  template: { name: string; language: string; params: string[]; header?: string | null; urlButtons?: { index: number; param: string }[] },
  f: typeof fetch = fetch,
): Promise<string> {
  const components: Record<string, unknown>[] = [];
  if (template.header) components.push({ type: "header", parameters: [{ type: "text", text: template.header }] });
  if (template.params.length) components.push({ type: "body", parameters: template.params.map((text) => ({ type: "text", text: text || "-" })) });
  for (const b of template.urlButtons ?? []) components.push({ type: "button", sub_type: "url", index: String(b.index), parameters: [{ type: "text", text: b.param || "-" }] });
  const res = await f(`${GRAPH}/${encodeURIComponent(phoneNumberId)}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", to: to.replace(/\D/g, ""), type: "template", template: { name: template.name, language: { code: template.language }, components } }),
  });
  const json = (await res.json().catch(() => ({}))) as { messages?: { id: string }[]; error?: { message?: string } };
  if (!res.ok || !json.messages?.[0]?.id) throw new ChannelError(json.error?.message ?? `WhatsApp returned ${res.status}`);
  return json.messages[0].id;
}

/** Checks a WhatsApp phone number id + token; returns the display number. */
export async function verifyWhatsApp(phoneNumberId: string, token: string, f: typeof fetch = fetch): Promise<string> {
  const res = await f(`${GRAPH}/${encodeURIComponent(phoneNumberId)}?fields=display_phone_number,verified_name`, { headers: { Authorization: `Bearer ${token}` } });
  const json = (await res.json().catch(() => ({}))) as { display_phone_number?: string; error?: { message?: string } };
  if (!res.ok || !json.display_phone_number) throw new ChannelError(json.error?.message ?? `WhatsApp returned ${res.status}`);
  return json.display_phone_number;
}

export function verifyMetaSignature(appSecret: string, rawBody: string, header: string | null) {
  const expected = `sha256=${createHmac("sha256", appSecret).update(rawBody).digest("hex")}`;
  const got = header ?? "";
  if (got.length !== expected.length || !timingSafeEqual(Buffer.from(got), Buffer.from(expected))) throw new ChannelError("Bad signature");
}

/** An incoming photo, video, voice note, document or sticker (Cloud API: by media id). */
export type InboundMediaRef = { kind: "image" | "video" | "audio" | "document" | "sticker"; mediaId: string; mimeType: string; filename: string | null };
const MEDIA_KINDS = ["image", "video", "audio", "document", "sticker"] as const;

export type WhatsAppWebhook = {
  messages: { from: string; name: string | null; id: string; body: string; media?: InboundMediaRef }[];
  statuses: { id: string; status: "sent" | "delivered" | "read" | "failed"; error: string | null }[];
  /** Meta's review results for message templates (webhook field message_template_status_update). */
  templates: { metaId: string | null; name: string; language: string; event: string; reason: string | null }[];
};

const TYPE_LABEL: Record<string, string> = { image: "[Photo]", video: "[Video]", audio: "[Voice note]", document: "[Document]", sticker: "[Sticker]", location: "[Location]", contacts: "[Contact card]" };

export function parseWhatsAppWebhook(rawBody: string): WhatsAppWebhook {
  const out: WhatsAppWebhook = { messages: [], statuses: [], templates: [] };
  const body = JSON.parse(rawBody) as { entry?: { changes?: { field?: string; value?: Record<string, unknown> }[] }[] };
  for (const entry of body.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const v = change.value ?? {};
      if (change.field === "message_template_status_update") {
        const t = v as { event?: string; message_template_id?: string | number; message_template_name?: string; message_template_language?: string; reason?: string | null };
        if (t.event && t.message_template_name) {
          out.templates.push({ metaId: t.message_template_id != null ? String(t.message_template_id) : null, name: t.message_template_name, language: t.message_template_language ?? "en", event: t.event, reason: t.reason && t.reason !== "NONE" ? t.reason : null });
        }
        continue;
      }
      const names = new Map(((v.contacts as { wa_id: string; profile?: { name?: string } }[] | undefined) ?? []).map((c) => [c.wa_id, c.profile?.name ?? null]));
      type MediaPart = { id?: string; mime_type?: string; caption?: string; filename?: string };
      for (const m of (v.messages as ({ from: string; id: string; type: string; text?: { body?: string }; button?: { text?: string }; interactive?: { button_reply?: { title?: string }; list_reply?: { title?: string } } } & Partial<Record<(typeof MEDIA_KINDS)[number], MediaPart>>)[] | undefined) ?? []) {
        const kind = (MEDIA_KINDS as readonly string[]).includes(m.type) ? (m.type as (typeof MEDIA_KINDS)[number]) : null;
        const part = kind ? m[kind] : undefined;
        const text =
          m.text?.body ?? m.button?.text ?? m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? [TYPE_LABEL[m.type] ?? `[${m.type}]`, part?.caption].filter(Boolean).join(" ");
        const media = kind && part?.id ? { kind, mediaId: String(part.id), mimeType: part.mime_type ?? "", filename: part.filename ?? null } : undefined;
        out.messages.push({ from: m.from, name: names.get(m.from) ?? null, id: m.id, body: text, ...(media ? { media } : {}) });
      }
      for (const s of (v.statuses as { id: string; status: string; errors?: { title?: string; message?: string }[] }[] | undefined) ?? []) {
        if (["sent", "delivered", "read", "failed"].includes(s.status)) {
          out.statuses.push({ id: s.id, status: s.status as "sent", error: s.errors?.[0]?.message ?? s.errors?.[0]?.title ?? null });
        }
      }
    }
  }
  return out;
}

export type RawWhatsAppStatus = {
  id?: string;
  status?: string;
  timestamp?: string;
  recipient_id?: string;
  errors?: { code?: number; title?: string; message?: string; error_data?: { details?: string } }[];
  pricing?: { category?: string };
  conversation?: { origin?: { type?: string } };
};

/**
 * One log line per delivery status, with Meta's error codes; only the last 4 digits of the recipient's number.
 * `otpAgencies`: the agencies whose sign-in codes go from this number (docs/WHATSAPP.md "Sign-in codes").
 */
export function logWhatsAppStatuses(phoneNumberId: string | null, statuses: RawWhatsAppStatus[] | undefined, otpAgencies: string[] = []) {
  for (const s of statuses ?? []) {
    const line = JSON.stringify({
      phoneNumberId,
      ...(otpAgencies.length ? { otpAgencies } : {}),
      id: s.id ?? null,
      status: s.status ?? null,
      timestamp: s.timestamp ?? null,
      recipientLast4: s.recipient_id ? String(s.recipient_id).slice(-4) : null,
      errors: (s.errors ?? []).map((e) => ({ code: e.code, title: e.title, message: e.message, details: e.error_data?.details })),
      pricing: s.pricing?.category ?? null,
      conversation: s.conversation?.origin?.type ?? null,
    });
    if (s.status === "failed" || s.errors?.length) console.warn("whatsapp message status", line);
    else console.info("whatsapp message status", line);
  }
}

// ── WhatsApp message templates (WhatsApp Business Account) ─────────────────────────────

/** Checks a WhatsApp Business Account id with the token; returns its name. */
export async function verifyWhatsAppBusinessAccount(wabaId: string, token: string, f: typeof fetch = fetch): Promise<string> {
  const res = await f(`${GRAPH}/${encodeURIComponent(wabaId)}?fields=id,name`, { headers: { Authorization: `Bearer ${token}` } });
  const json = (await res.json().catch(() => ({}))) as { id?: string; name?: string; error?: { message?: string } };
  if (!res.ok || !json.id) throw new ChannelError(json.error?.message ?? `WhatsApp returned ${res.status}`);
  return json.name ?? json.id;
}

export async function createMetaTemplate(wabaId: string, token: string, t: { name: string; language: string; category: string; components: unknown[] }, f: typeof fetch = fetch): Promise<{ id: string; status: string }> {
  const res = await f(`${GRAPH}/${encodeURIComponent(wabaId)}/message_templates`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ name: t.name, language: t.language, category: t.category, components: t.components }),
  });
  const json = (await res.json().catch(() => ({}))) as { id?: string; status?: string; error?: { message?: string; error_user_msg?: string } };
  if (!res.ok || !json.id) throw new ChannelError(json.error?.error_user_msg ?? json.error?.message ?? `WhatsApp returned ${res.status}`);
  return { id: json.id, status: json.status ?? "PENDING" };
}

export type MetaTemplate = { id: string; name: string; language: string; status: string; category: string; rejected_reason?: string; components?: { type: string; format?: string; text?: string; buttons?: { type: string; text: string; url?: string; phone_number?: string }[] }[] };

/** All templates of the account (follows paging, up to 1,000). */
export async function listMetaTemplates(wabaId: string, token: string, f: typeof fetch = fetch): Promise<MetaTemplate[]> {
  const out: MetaTemplate[] = [];
  let url: string | null = `${GRAPH}/${encodeURIComponent(wabaId)}/message_templates?fields=id,name,language,status,category,rejected_reason,components&limit=100`;
  for (let page = 0; url && page < 10; page++) {
    const res: Response = await f(url, { headers: { Authorization: `Bearer ${token}` } });
    const json = (await res.json().catch(() => ({}))) as { data?: MetaTemplate[]; paging?: { next?: string }; error?: { message?: string } };
    if (!res.ok || !Array.isArray(json.data)) throw new ChannelError(json.error?.message ?? `WhatsApp returned ${res.status}`);
    out.push(...json.data);
    url = json.paging?.next ?? null;
  }
  return out;
}

export async function deleteMetaTemplate(wabaId: string, token: string, name: string, metaId: string | null, f: typeof fetch = fetch) {
  const q = new URLSearchParams({ name, ...(metaId ? { hsm_id: metaId } : {}) });
  const res = await f(`${GRAPH}/${encodeURIComponent(wabaId)}/message_templates?${q}`, { method: "DELETE", headers: { Authorization: `Bearer ${token}` } });
  const json = (await res.json().catch(() => ({}))) as { success?: boolean; error?: { message?: string } };
  if (!res.ok || !json.success) throw new ChannelError(json.error?.message ?? `WhatsApp returned ${res.status}`);
}
