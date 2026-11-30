import { createHmac, timingSafeEqual } from "node:crypto";
import nodemailer from "nodemailer";

/** Sending through the client's own accounts: SMTP for email, the WhatsApp Cloud API. */

export type SmtpSettings = { host: string; port: number; secure: boolean; user: string };
export type MailMessage = { from: string; to: string; subject: string; text: string; replyTo?: string; headers?: Record<string, string> };
export type MailTransport = { sendMail(m: MailMessage): Promise<{ messageId?: string }>; verify(): Promise<unknown> };
export type TransportFactory = (s: SmtpSettings, password: string) => MailTransport;

export const smtpTransport: TransportFactory = (s, password) =>
  nodemailer.createTransport({ host: s.host, port: s.port, secure: s.secure, auth: { user: s.user, pass: password }, connectionTimeout: 10_000, greetingTimeout: 10_000 }) as unknown as MailTransport;

export class ChannelError extends Error {}

const GRAPH = "https://graph.facebook.com/v21.0";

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

/** An approved WhatsApp template (needed outside the 24-hour reply window). */
export async function sendWhatsAppTemplate(
  phoneNumberId: string,
  token: string,
  to: string,
  template: { name: string; language: string; params: string[] },
  f: typeof fetch = fetch,
): Promise<string> {
  const components = template.params.length ? [{ type: "body", parameters: template.params.map((text) => ({ type: "text", text: text || "-" })) }] : [];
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

export type WhatsAppWebhook = {
  messages: { from: string; name: string | null; id: string; body: string }[];
  statuses: { id: string; status: "sent" | "delivered" | "read" | "failed"; error: string | null }[];
};

const TYPE_LABEL: Record<string, string> = { image: "[Photo]", video: "[Video]", audio: "[Voice note]", document: "[Document]", sticker: "[Sticker]", location: "[Location]", contacts: "[Contact card]" };

export function parseWhatsAppWebhook(rawBody: string): WhatsAppWebhook {
  const out: WhatsAppWebhook = { messages: [], statuses: [] };
  const body = JSON.parse(rawBody) as { entry?: { changes?: { value?: Record<string, unknown> }[] }[] };
  for (const entry of body.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const v = change.value ?? {};
      const names = new Map(((v.contacts as { wa_id: string; profile?: { name?: string } }[] | undefined) ?? []).map((c) => [c.wa_id, c.profile?.name ?? null]));
      for (const m of (v.messages as { from: string; id: string; type: string; text?: { body?: string }; button?: { text?: string }; interactive?: { button_reply?: { title?: string }; list_reply?: { title?: string } }; image?: { caption?: string } }[] | undefined) ?? []) {
        const text =
          m.text?.body ?? m.button?.text ?? m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? [TYPE_LABEL[m.type] ?? `[${m.type}]`, m.image?.caption].filter(Boolean).join(" ");
        out.messages.push({ from: m.from, name: names.get(m.from) ?? null, id: m.id, body: text });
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
