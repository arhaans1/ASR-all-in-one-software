/**
 * Incoming WhatsApp files (Cloud API and QR). The webhook / worker stores the message with a label such as
 * "[Photo] caption" and marks the file in messages.pending_media; this runner (every-minute tick, withService)
 * downloads it and saves it into the private "attachments" bucket with the server key, so it shows on the message.
 */
import type { PendingMedia, UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { decryptSecret } from "./ai";
import { ATTACHMENT_MAX_BYTES, ATTACHMENT_TYPES, formatBytes, newAttachmentPath, serverStorageConfigured, uploadAttachmentAsServer } from "./attachments";
import { downloadWhatsAppMedia } from "./messaging-providers";
import { workerMedia } from "./whatsapp-qr";

type Due = { id: string; sub_account_id: string; channel: "whatsapp" | "whatsapp_qr"; channel_id: string | null; media: PendingMedia; created_at: Date | string };

const EXT: Record<string, string> = {
  "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif", "image/heic": "heic",
  "video/mp4": "mp4", "audio/ogg": "ogg", "audio/mpeg": "mp3", "application/pdf": "pdf", "text/plain": "txt", "text/csv": "csv",
};
const BASE: Record<PendingMedia["kind"], string> = { image: "photo", video: "video", audio: "voice-note", document: "document", sticker: "sticker" };

/** "audio/ogg; codecs=opus" → "audio/ogg" */
export const plainMime = (t: string) => t.split(";")[0]!.trim().toLowerCase();

/** The name the file is saved and shown under. */
export function inboundFileName(media: Pick<PendingMedia, "kind" | "filename">, mimeType: string, at: Date) {
  if (media.filename?.trim()) return media.filename.trim().slice(0, 150);
  const stamp = at.toISOString().slice(0, 16).replace(/[-:]/g, "").replace("T", "-");
  return `${BASE[media.kind]}-${stamp}.${EXT[mimeType] ?? "bin"}`;
}

export async function runInboundMedia(
  run: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>,
  opts: { limit?: number; fetch?: typeof fetch } = {},
): Promise<{ claimed: number; saved: number; skipped: number; failed: number }> {
  const out = { claimed: 0, saved: 0, skipped: 0, failed: 0 };
  // Without the server key nothing can be stored; leave the files waiting (they give up after 3 days).
  if (!serverStorageConfigured()) return out;
  const f = opts.fetch ?? fetch;
  const due = await run((tx) => tx.execute<Due>(sql`select * from app.inbound_media_due(${opts.limit ?? 10})`));
  out.claimed = due.length;
  for (const m of due) {
    const finish = (attachments: unknown[], note: string | null) =>
      run((tx) => tx.execute(sql`select app.set_inbound_media_files(${m.id}::uuid, ${JSON.stringify(attachments)}::jsonb, ${note})`));
    try {
      if (!m.channel_id) {
        await finish([], "(the file couldn't be saved: the channel was removed)");
        out.skipped += 1;
        continue;
      }
      let got: { data: Buffer; mimeType: string } | { tooBig: true } | { gone: true };
      if (m.channel === "whatsapp") {
        if (!m.media.mediaId) throw new Error("no media id");
        const [ch] = await run((tx) => tx.execute<{ encrypted_secret: string }>(sql`select encrypted_secret from app.get_messaging_channel(${m.channel_id}::uuid, null, null)`));
        if (!ch) throw new Error("channel not found");
        const token = (JSON.parse(decryptSecret(ch.encrypted_secret)) as { accessToken: string }).accessToken;
        got = await downloadWhatsAppMedia(m.media.mediaId, token, ATTACHMENT_MAX_BYTES, f);
      } else {
        if (!m.media.raw) throw new Error("no media reference");
        const r = await workerMedia(m.channel_id, { kind: m.media.kind, raw: m.media.raw }, ATTACHMENT_MAX_BYTES, f);
        got = Buffer.isBuffer(r) ? { data: r, mimeType: m.media.mimeType } : r;
      }
      if ("tooBig" in got) {
        await finish([], `(file over ${formatBytes(ATTACHMENT_MAX_BYTES)}: not saved, open it on the phone)`);
        out.skipped += 1;
        continue;
      }
      if ("gone" in got) {
        await finish([], "(the file is no longer available from WhatsApp)");
        out.skipped += 1;
        continue;
      }
      const type = plainMime(m.media.mimeType || got.mimeType);
      const name = inboundFileName(m.media, type, new Date(m.created_at));
      if (!(ATTACHMENT_TYPES as readonly string[]).includes(type)) {
        await finish([], `(${name}: this type of file isn't saved, open it on the phone)`);
        out.skipped += 1;
        continue;
      }
      const path = newAttachmentPath(m.sub_account_id, name);
      await uploadAttachmentAsServer(path, got.data, type, f);
      await finish([{ path, name, size: got.data.length, type }], null);
      out.saved += 1;
    } catch (error) {
      // Tried again later (a few times, with growing pauses); the label stays if it never works.
      console.error("saving an incoming WhatsApp file failed", m.id, error instanceof Error ? error.message : "error");
      out.failed += 1;
    }
  }
  return out;
}
