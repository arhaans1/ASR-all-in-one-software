/**
 * Everything the worker keeps in the database, through server-only functions (role app_service).
 * Session values are encrypted with APP_ENCRYPTION_KEY before they leave the worker.
 */
import { decryptSecret, encryptSecret } from "@asr/core";
import { getDatabase, withService, type Database } from "@asr/db";
import { sql } from "drizzle-orm";

export type QrStatus = "connecting" | "qr" | "connected" | "disconnected";

export interface WorkerStore {
  /** Plain (decrypted) JSON strings by key. */
  read(channelId: string, keys: string[]): Promise<Record<string, string>>;
  /** Plain JSON strings (encrypted here), or null to remove. */
  write(channelId: string, values: Record<string, string | null>): Promise<void>;
  clear(channelId: string): Promise<void>;
  /** Removes copies of sent messages (keys "sent-msg-<id>") older than `days` on every channel; returns how many. */
  pruneSent(days: number): Promise<number>;
  setState(channelId: string, status: QrStatus, phone: string | null, error: string | null): Promise<void>;
  channels(): Promise<{ id: string; status: string }[]>;
  inbound(channelId: string, from: string, name: string | null, body: string, providerId: string): Promise<void>;
  /** A message posted in a group (kept by the app only when the group is turned on for this number). */
  groupInbound(channelId: string, groupJid: string, from: string | null, name: string | null, body: string, providerId: string): Promise<void>;
  receipt(providerId: string, status: "sent" | "delivered" | "read" | "failed"): Promise<void>;
  /** Marks an incoming message's file to be saved by the app (the reference is sealed with APP_ENCRYPTION_KEY). */
  inboundMedia(channelId: string, providerId: string, media: { kind: string; mimeType: string; filename: string | null; raw: string }): Promise<void>;
}

export function dbStore(db?: Database): WorkerStore {
  const run = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(db ?? getDatabase(), fn);
  return {
    async read(channelId, keys) {
      if (keys.length === 0) return {};
      const arr = sql`array[${sql.join(keys.map((k) => sql`${k}`), sql`, `)}]::text[]`;
      const rows = await run((tx) => tx.execute<{ key: string; encrypted_value: string }>(sql`select * from app.wa_auth_read(${channelId}::uuid, ${arr})`));
      const out: Record<string, string> = {};
      for (const r of rows) {
        try {
          out[r.key] = decryptSecret(r.encrypted_value);
        } catch {
          // a value written with another key: treat as missing
        }
      }
      return out;
    },
    async write(channelId, values) {
      const enc = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v === null ? null : encryptSecret(v)]));
      if (Object.keys(enc).length) await run((tx) => tx.execute(sql`select app.wa_auth_write(${channelId}::uuid, ${JSON.stringify(enc)}::jsonb)`));
    },
    async clear(channelId) {
      await run((tx) => tx.execute(sql`select app.wa_auth_clear(${channelId}::uuid)`));
    },
    async pruneSent(days) {
      const [row] = await run((tx) => tx.execute<{ n: number }>(sql`select app.wa_sent_prune(${days}::int) as n`));
      return Number(row?.n ?? 0);
    },
    async setState(channelId, status, phone, error) {
      await run((tx) => tx.execute(sql`select app.wa_qr_set_state(${channelId}::uuid, ${status}, ${phone}, ${error})`));
    },
    async channels() {
      return run((tx) => tx.execute<{ id: string; status: string }>(sql`select id, status from app.wa_qr_channels()`));
    },
    async inbound(channelId, from, name, body, providerId) {
      await run((tx) => tx.execute(sql`select app.record_inbound_message(${channelId}::uuid, ${from}, ${name}, ${body}, ${providerId})`));
    },
    async groupInbound(channelId, groupJid, from, name, body, providerId) {
      await run((tx) => tx.execute(sql`select app.wa_group_inbound(${channelId}::uuid, ${groupJid}, ${from}, ${name}, ${body}, ${providerId})`));
    },
    async inboundMedia(channelId, providerId, media) {
      await run((tx) => tx.execute(sql`select app.set_inbound_media(${channelId}::uuid, ${providerId}, ${JSON.stringify(media)}::jsonb)`));
    },
    async receipt(providerId, status) {
      await run((tx) => tx.execute(sql`select app.update_message_status('whatsapp_qr', ${providerId}, ${status}, null)`));
    },
  };
}
