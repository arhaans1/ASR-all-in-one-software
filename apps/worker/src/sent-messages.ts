/**
 * Copies of the messages this worker sends, so Baileys can send one again when the recipient's phone asks (a retry
 * receipt: the phone had no Signal session yet, or couldn't decrypt it). Without them the recipient sees "Waiting for
 * this message. This may take a while." for good and the message stays at "sent".
 *
 * The phone often asks by the person's private id ("<lid>@lid") while we sent to "<phone>@s.whatsapp.net", so Baileys'
 * own recent-message cache (keyed by chat) misses and it calls `getMessage(key)`. We look the copy up by the message id
 * alone (ids are unique), first in memory (a retry can come back within a second), then in the database, where copies
 * survive a restart. They are encrypted with APP_ENCRYPTION_KEY like the login keys (store.write) and pruned after
 * SENT_KEEP_DAYS (app.wa_sent_prune).
 */
import { proto } from "@whiskeysockets/baileys";
import type { WorkerStore } from "./store";

export const SENT_PREFIX = "sent-msg-";
export const SENT_KEEP_DAYS = 7;
/** Copies kept in memory per worker (the newest win). */
export const SENT_MEMORY_MAX = 5000;

/** What Baileys' sendMessage resolves with (only the parts used here). */
export type SentLike = { key?: { id?: string | null } | null; message?: proto.IMessage | null } | undefined | null;

/** "lid", "pn" (a phone number), "group" or "other": what kind of chat a retry names, for the logs (no numbers). */
export function jidKind(jid: string | null | undefined): "lid" | "pn" | "group" | "other" {
  if (!jid) return "other";
  if (jid.endsWith("@lid")) return "lid";
  if (jid.endsWith("@s.whatsapp.net")) return "pn";
  if (jid.endsWith("@g.us")) return "group";
  return "other";
}

/** A message as base64 protobuf: the exact bytes come back, Buffers and all. */
export const encodeMessage = (m: proto.IMessage) => Buffer.from(proto.Message.encode(m).finish()).toString("base64");
export const decodeMessage = (s: string): proto.IMessage => proto.Message.decode(Buffer.from(s, "base64"));

export class SentMessages {
  private memory = new Map<string, proto.IMessage>();
  constructor(
    private store: WorkerStore,
    /** Info: copies found for retries. */
    private log: (msg: string, extra?: unknown) => void = () => {},
    /** Warnings: a retry that couldn't be answered, a copy that couldn't be saved. */
    private warn: (msg: string, extra?: unknown) => void = log,
    private max = SENT_MEMORY_MAX,
  ) {}

  private slot = (channelId: string, id: string) => `${channelId}:${id}`;

  /**
   * Keeps a copy of a message just sent: in memory at once (so an immediate retry finds it), then in the database.
   * Never throws: a copy that couldn't be saved only means a later retry can't be answered (logged).
   */
  remember(channelId: string, sent: SentLike): Promise<void> {
    const id = sent?.key?.id;
    const message = sent?.message;
    if (!id || !message) return Promise.resolve();
    const slot = this.slot(channelId, id);
    this.memory.delete(slot);
    this.memory.set(slot, message);
    while (this.memory.size > this.max) this.memory.delete(this.memory.keys().next().value!);
    let encoded: string;
    try {
      encoded = encodeMessage(message);
    } catch (e) {
      this.warn(`sent ${id}: couldn't encode a copy for retries`, (e as Error).message);
      return Promise.resolve();
    }
    return this.store.write(channelId, { [`${SENT_PREFIX}${id}`]: encoded }).catch((e: unknown) => this.warn(`sent ${id}: couldn't save a copy for retries`, (e as Error).message));
  }

  /** Baileys' getMessage for one channel: the copy by message id, whatever chat id the retry names. */
  async get(channelId: string, key: { id?: string | null; remoteJid?: string | null }): Promise<proto.IMessage | undefined> {
    return (await this.lookup(channelId, key)).message;
  }

  /** The copy and where it came from ("memory", "database"; "none" when there's no copy, "error" if unreadable). */
  async lookup(channelId: string, key: { id?: string | null; remoteJid?: string | null }): Promise<{ message?: proto.IMessage; source: "memory" | "database" | "none" | "error" }> {
    const id = key.id;
    const kind = jidKind(key.remoteJid);
    if (!id) return { source: "none" };
    const inMemory = this.memory.get(this.slot(channelId, id));
    if (inMemory) {
      this.log(`retry ${id} (${kind}): copy found in memory`);
      return { message: inMemory, source: "memory" };
    }
    try {
      const found = (await this.store.read(channelId, [`${SENT_PREFIX}${id}`]))[`${SENT_PREFIX}${id}`];
      if (found) {
        const message = decodeMessage(found);
        this.log(`retry ${id} (${kind}): copy found in the database`);
        return { message, source: "database" };
      }
    } catch (e) {
      this.warn(`retry ${id} (${kind}): couldn't read the copy`, (e as Error).message);
      return { source: "error" };
    }
    this.warn(`retry ${id} (${kind}): no copy kept, can't resend`);
    return { source: "none" };
  }

  /** Removes copies older than SENT_KEEP_DAYS on every channel; returns how many went. */
  prune(): Promise<number> {
    return this.store.pruneSent(SENT_KEEP_DAYS);
  }
}
