/**
 * One WhatsApp Web session per QR channel (client account). Shows a QR until the client scans it,
 * reconnects after drops, puts incoming messages and delivery receipts into the inbox, and sends.
 */
import makeWASocket, { Browsers, BufferJSON, DisconnectReason, downloadContentFromMessage, fetchLatestBaileysVersion, type AuthenticationState, type BinaryNode, type proto, type WAMessageKey, type WAVersion, type WASocket } from "@whiskeysockets/baileys";
import { decryptSecret, encryptSecret } from "@asr/core";
import pino from "pino";
import { dbAuthState } from "./auth-state";
import { baileysRetryLine, describeRetryReceipt, RetryLog, type RetryStep } from "./retry-log";
import { jidKind, SentMessages } from "./sent-messages";
import type { QrStatus, WorkerStore } from "./store";

/** The parts of a Baileys socket we use (so tests can pass a fake). */
export type SocketLike = Pick<WASocket, "ev" | "sendMessage" | "logout" | "end"> & {
  user?: { id: string } | null;
  /** The groups the number is in (WhatsApp groups: docs/CONVERSATIONS.md). */
  groupFetchAllParticipating?: () => Promise<Record<string, { id: string; subject?: string | null; size?: number | null; participants?: unknown[] | null }>>;
};
/**
 * getMessage: a sent message by its key, for Baileys to send again when the recipient's phone asks (sent-messages.ts).
 * onRetry: each step of handling a retry receipt, for the diagnostics (retry-log.ts).
 */
export type SocketOptions = {
  getMessage: (key: WAMessageKey) => Promise<proto.IMessage | undefined>;
  onRetry?: (step: RetryStep, id: string | null | undefined, detail: string) => void;
};
export type SocketFactory = (auth: AuthenticationState, version?: WAVersion, options?: SocketOptions) => SocketLike;

/**
 * WhatsApp rejects old WhatsApp Web versions with a 405 "Connection Failure" before any QR is shown, and the version
 * bundled with Baileys goes stale. Ask for the current one (cached for 6 hours); fall back to the bundled one.
 */
let versionCache: { version: WAVersion; at: number } | null = null;
export async function currentWaVersion(fetchLatest: typeof fetchLatestBaileysVersion = fetchLatestBaileysVersion): Promise<WAVersion | undefined> {
  if (versionCache && Date.now() - versionCache.at < 6 * 3600_000) return versionCache.version;
  try {
    const { version, isLatest } = await fetchLatest();
    if (isLatest) versionCache = { version, at: Date.now() };
    return version;
  } catch {
    return versionCache?.version;
  }
}

const PINO_LEVELS: Record<string, number> = { trace: 10, debug: 20, info: 30, warn: 40, error: 50, fatal: 60, silent: Infinity };

/**
 * Baileys' logger: prints at WA_LOG_LEVEL (default warn), and hands its lines about retry receipts (mostly "debug") to
 * onRetry whatever the level. Other debug lines stop in the hook, before pino formats them.
 */
export function baileysLogger(onRetry?: SocketOptions["onRetry"], level = process.env.WA_LOG_LEVEL ?? "warn", destination?: pino.DestinationStream) {
  const threshold = PINO_LEVELS[level] ?? PINO_LEVELS.warn!;
  const options: pino.LoggerOptions = {
    level: onRetry && threshold > PINO_LEVELS.debug! ? "debug" : level,
    hooks: {
      logMethod(args, method, lvl) {
        if (onRetry) {
          const line = baileysRetryLine(args as unknown[]);
          if (line) {
            onRetry(line.step, line.id, line.detail);
            return;
          }
        }
        if (lvl >= threshold) method.apply(this, args);
      },
    },
  };
  return destination ? pino(options, destination) : pino(options);
}

/** The real Baileys socket (tests pass `overrides`, e.g. a local WebSocket address). */
export function makeBaileysSocket(auth: AuthenticationState, version?: WAVersion, options?: SocketOptions, overrides: Partial<Parameters<typeof makeWASocket>[0]> = {}): SocketLike {
  const sock = makeWASocket({
    auth,
    ...(version ? { version } : {}),
    // Without it a retry receipt addressed by "@lid" finds nothing to resend: "Waiting for this message" for good.
    ...(options?.getMessage ? { getMessage: options.getMessage } : {}),
    browser: Browsers.ubuntu("ASR All-in-One"),
    printQRInTerminal: false,
    syncFullHistory: false,
    markOnlineOnConnect: false,
    logger: baileysLogger(options?.onRetry),
    ...overrides,
  });
  // Every retry receipt as it arrives (Baileys handles it on its own listener).
  const onRetry = options?.onRetry;
  if (onRetry) {
    sock.ws.on("CB:receipt", (node: BinaryNode) => {
      if (node.attrs.type !== "retry") return;
      const { id, detail } = describeRetryReceipt(node);
      onRetry("receipt", id, detail);
    });
  }
  return sock as unknown as SocketLike;
}

export const baileysFactory: SocketFactory = (auth, version, options) => makeBaileysSocket(auth, version, options);

/** A file the app wants sent: a short-lived https link to it, its name and type. */
export type FileLink = { url: string; filename: string; contentType: string };

/** WhatsApp's own limit for photos and voice notes is 16 MB; the app allows 10 MB per file. */
export const FILE_MAX_BYTES = 16 * 1024 * 1024;

export async function downloadFile(file: FileLink, f: typeof fetch = fetch): Promise<Buffer> {
  let url: URL;
  try {
    url = new URL(file.url);
  } catch {
    throw new Error(`Couldn't read the file ${file.filename}.`);
  }
  if (url.protocol !== "https:") throw new Error(`Couldn't read the file ${file.filename}.`);
  let res: Response;
  try {
    res = await f(url, { signal: AbortSignal.timeout(30_000), redirect: "error" });
  } catch {
    throw new Error(`Couldn't download the file ${file.filename}. Try again.`);
  }
  if (!res.ok) throw new Error(`Couldn't download the file ${file.filename} (the link may have expired). Try again.`);
  if (Number(res.headers.get("content-length") ?? 0) > FILE_MAX_BYTES) throw new Error(`${file.filename} is too big for WhatsApp (16 MB at most).`);
  const data = Buffer.from(await res.arrayBuffer());
  if (data.length > FILE_MAX_BYTES) throw new Error(`${file.filename} is too big for WhatsApp (16 MB at most).`);
  if (data.length === 0) throw new Error(`The file ${file.filename} is empty.`);
  return data;
}

/** The Baileys message for one file: photos and videos show inline, audio plays, anything else is a document. */
export function fileContent(file: FileLink & { data: Buffer }, caption: string) {
  const type = file.contentType.toLowerCase();
  const withCaption = caption ? { caption } : {};
  if (type === "image/jpeg" || type === "image/png" || type === "image/webp") return { image: file.data, mimetype: type, ...withCaption };
  if (type === "video/mp4" || type === "video/3gpp") return { video: file.data, mimetype: type, ...withCaption };
  if (type.startsWith("audio/")) return { audio: file.data, mimetype: type === "audio/ogg" ? "audio/ogg; codecs=opus" : type, ptt: type === "audio/ogg" };
  return { document: file.data, mimetype: type || "application/octet-stream", fileName: file.filename, ...withCaption };
}

export type Snapshot = { status: QrStatus; qr: string | null; phone: string | null; error: string | null };

type Session = Snapshot & { sock: SocketLike | null; stopped: boolean; retries: number; timer: ReturnType<typeof setTimeout> | null; linked?: boolean };

/** A number that was never linked stops after this many drops (each QR batch expiring is one): scan again to retry. */
export const MAX_UNLINKED_RETRIES = 5;
/** A linked number stops after this many drops in a row (about half an hour at the 1-minute cap): click Reconnect. */
export const MAX_LINKED_RETRIES = 30;

const RECEIPTS: Record<number, "sent" | "delivered" | "read"> = { 2: "sent", 3: "delivered", 4: "read", 5: "read" };

/** A WhatsApp group's id: "120363012345678901@g.us" (older groups: "<creator>-<time>@g.us"). */
export const GROUP_JID = /^[0-9]+(-[0-9]+)?@g\.us$/;

/** Who a message goes to: a group as it is, a phone number (with country code) as a WhatsApp user. */
export function recipientJid(to: string): string {
  const v = to.trim();
  if (GROUP_JID.test(v)) return v;
  const digits = v.replace(/\D/g, "");
  if (digits.length < 8 || digits.length > 15) throw new Error("That phone number needs a country code, e.g. +91…");
  return `${digits}@s.whatsapp.net`;
}

/** Group messages waiting per number at most (each waits for the one before: see SessionManager.paced). */
export const GROUP_QUEUE_MAX = 5;

/** "919876543210:12@s.whatsapp.net" → "+919876543210" */
export const phoneFromJid = (jid: string | undefined | null) => {
  const digits = (jid ?? "").split("@")[0]!.split(":")[0]!.replace(/\D/g, "");
  return digits ? `+${digits}` : null;
};

/** The text of an incoming message (captions for media; a label for anything else). */
export function messageText(m: { message?: Record<string, unknown> | null }): string | null {
  const inner = ((m.message ?? {}) as { documentWithCaptionMessage?: { message?: Record<string, unknown> } }).documentWithCaptionMessage?.message;
  const msg = (inner ?? m.message ?? {}) as Record<string, { text?: string; caption?: string } | string | undefined>;
  if (typeof msg.conversation === "string") return msg.conversation;
  const pick = (k: string) => (typeof msg[k] === "object" ? (msg[k] as { text?: string; caption?: string }) : undefined);
  const text = pick("extendedTextMessage")?.text ?? pick("imageMessage")?.caption ?? pick("videoMessage")?.caption ?? pick("documentMessage")?.caption;
  if (text) return text;
  if (msg.imageMessage) return "[Photo]";
  if (msg.videoMessage) return "[Video]";
  if (msg.audioMessage) return "[Voice message]";
  if (msg.documentMessage) return "[Document]";
  if (msg.stickerMessage) return "[Sticker]";
  if (msg.locationMessage) return "[Location]";
  if (msg.contactMessage) return "[Contact card]";
  return null; // protocol messages, reactions, etc.
}

const MEDIA_KEYS = { imageMessage: "image", videoMessage: "video", audioMessage: "audio", documentMessage: "document", stickerMessage: "sticker" } as const;
export type MediaKind = (typeof MEDIA_KEYS)[keyof typeof MEDIA_KEYS];
/** Only what's needed to download the file later (no thumbnails, quoted messages or captions). */
const KEEP = ["url", "directPath", "mediaKey", "mimetype", "fileLength", "fileSha256", "fileEncSha256", "fileName", "mediaKeyTimestamp"] as const;

/**
 * An incoming photo, video, voice note, document or sticker: its kind, type, name and a sealed reference
 * (encrypted with APP_ENCRYPTION_KEY) that the app hands back to POST /sessions/:id/media to fetch the file.
 */
export function mediaRef(m: { message?: Record<string, unknown> | null }): { kind: MediaKind; mimeType: string; filename: string | null; raw: string } | null {
  let msg = (m.message ?? {}) as Record<string, unknown>;
  const wrapped = (msg.documentWithCaptionMessage as { message?: Record<string, unknown> } | undefined)?.message;
  if (wrapped) msg = wrapped;
  for (const [key, kind] of Object.entries(MEDIA_KEYS) as [keyof typeof MEDIA_KEYS, MediaKind][]) {
    const part = msg[key] as Record<string, unknown> | undefined;
    if (!part || typeof part !== "object" || !part.mediaKey || !(part.directPath || part.url)) continue;
    const slim = Object.fromEntries(KEEP.filter((k) => part[k] != null).map((k) => [k, part[k]]));
    return {
      kind,
      mimeType: typeof part.mimetype === "string" ? part.mimetype : "",
      filename: typeof part.fileName === "string" && part.fileName.trim() ? part.fileName.slice(0, 200) : null,
      raw: encryptSecret(JSON.stringify(slim, BufferJSON.replacer)),
    };
  }
  return null;
}

/** Downloads a file from WhatsApp's servers; "tooBig" once it passes maxBytes. */
export type MediaDownloader = (message: Record<string, unknown>, kind: MediaKind, maxBytes: number) => Promise<Buffer | "tooBig">;

export const baileysDownload: MediaDownloader = async (message, kind, maxBytes) => {
  const stream = await downloadContentFromMessage(message as Parameters<typeof downloadContentFromMessage>[0], kind);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    size += (chunk as Buffer).length;
    if (size > maxBytes) {
      stream.destroy();
      return "tooBig";
    }
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
};

/** Opens a sealed reference from mediaRef (null if it isn't one). */
export function openMediaRef(raw: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(decryptSecret(raw), BufferJSON.reviver) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export class SessionManager {
  private sessions = new Map<string, Session>();
  /** Copies of sent messages, for retries (sent-messages.ts). */
  readonly sent: SentMessages;
  /** What happened to each retry receipt, per channel (retry-log.ts, GET /sessions/:id/retries). */
  readonly retries: RetryLog;
  constructor(
    private store: WorkerStore,
    private factory: SocketFactory = baileysFactory,
    private log: (msg: string, extra?: unknown) => void = (msg, extra) => console.log(`[wa] ${msg}`, extra ?? ""),
    /** Pause before reconnect attempt n (tests pass a short one). */
    private backoff: (retries: number) => number = (retries) => Math.min(60_000, 1000 * 2 ** Math.min(retries, 6)),
    /** Pause between a number's group messages: 3–6 s for text, 7–10 s with files (sending to groups fast gets numbers banned). */
    private groupGap: (media: boolean) => number = (media) => (media ? 7000 : 3000) + Math.random() * 3000,
    warn: (msg: string, extra?: unknown) => void = (msg, extra) => console.warn(`[wa] ${msg}`, extra ?? ""),
  ) {
    this.sent = new SentMessages(store, log, warn);
    this.retries = new RetryLog((line) => log(line));
  }

  private groupQueue = new Map<string, { tail: Promise<unknown>; waiting: number; last: number }>();

  /** Sends to a group after the pause since this number's last group message (one at a time per number). */
  private paced<T>(channelId: string, media: boolean, fn: () => Promise<T>): Promise<T> {
    const q = this.groupQueue.get(channelId) ?? { tail: Promise.resolve(), waiting: 0, last: 0 };
    if (q.waiting >= GROUP_QUEUE_MAX) return Promise.reject(new Error("Too many group messages at once from this number. Try again in a minute."));
    q.waiting += 1;
    this.groupQueue.set(channelId, q);
    const run = q.tail
      .catch(() => undefined)
      .then(async () => {
        const wait = q.last + this.groupGap(media) - Date.now();
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
        try {
          return await fn();
        } finally {
          q.last = Date.now();
          q.waiting -= 1;
        }
      });
    q.tail = run;
    return run;
  }

  /** The groups the linked number is in: id, name and member count. */
  async groups(channelId: string): Promise<{ jid: string; name: string; size: number }[]> {
    const s = this.sessions.get(channelId);
    if (!s?.sock || s.status !== "connected") throw new Error("WhatsApp isn't linked. Scan the QR under Conversations → Channels.");
    if (!s.sock.groupFetchAllParticipating) throw new Error("This WhatsApp session can't list groups.");
    const all = await s.sock.groupFetchAllParticipating();
    return Object.values(all ?? {})
      .filter((g) => GROUP_JID.test(g?.id ?? ""))
      .map((g) => ({ jid: g.id, name: String(g.subject ?? "").slice(0, 100) || "WhatsApp group", size: Number(g.size ?? g.participants?.length ?? 0) || 0 }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  snapshot(channelId: string): Snapshot {
    const s = this.sessions.get(channelId);
    return s ? { status: s.status, qr: s.qr, phone: s.phone, error: s.error } : { status: "disconnected", qr: null, phone: null, error: null };
  }

  /** Reconnects every channel that was linked before a restart. */
  async resume() {
    for (const ch of await this.store.channels()) if (ch.status === "connected") await this.start(ch.id).catch((e) => this.log(`resume ${ch.id} failed`, e));
  }

  /** Starts (or restarts) a session; resolves once there's a QR, a connection, or 10 s pass. */
  async start(channelId: string): Promise<Snapshot> {
    const existing = this.sessions.get(channelId);
    if (existing && !existing.stopped && (existing.status === "connected" || existing.status === "qr")) return this.snapshot(channelId);
    const session: Session = existing ?? { status: "connecting", qr: null, phone: null, error: null, sock: null, stopped: false, retries: 0, timer: null };
    session.stopped = false;
    this.sessions.set(channelId, session);
    await this.connect(channelId, session);
    for (let i = 0; i < 40 && session.status === "connecting"; i++) await new Promise((r) => setTimeout(r, 250));
    return this.snapshot(channelId);
  }

  private async connect(channelId: string, s: Session) {
    const { state, saveCreds } = await dbAuthState(this.store, channelId);
    s.linked = Boolean(state.creds?.me?.id);
    s.status = "connecting";
    s.error = null;
    await this.store.setState(channelId, "connecting", null, null);
    const sock = this.factory(state, this.factory === baileysFactory ? await currentWaVersion() : undefined, {
      getMessage: async (key) => {
        const { message, source } = await this.sent.lookup(channelId, key);
        this.retries.add(channelId, "lookup", key.id, source === "none" ? `no copy (asked by ${jidKind(key.remoteJid)})` : source === "error" ? "couldn't read the copy" : `copy found in ${source} (asked by ${jidKind(key.remoteJid)})`);
        return message;
      },
      onRetry: (step, id, detail) => this.retries.add(channelId, step, id, detail),
    });
    s.sock = sock;
    sock.ev.on("creds.update", () => void saveCreds().catch((e) => this.log("saving creds failed", e)));
    sock.ev.on("connection.update", (u) => void this.onConnection(channelId, s, sock, u));
    sock.ev.on("messages.upsert", (u) => void this.onMessages(channelId, u).catch((e) => this.log("inbound failed", e)));
    sock.ev.on("messages.update", (updates) => {
      for (const u of updates) {
        const st = u.update?.status;
        const mapped = typeof st === "number" ? RECEIPTS[st] : undefined;
        if (mapped && u.key.fromMe && u.key.id) void this.store.receipt(u.key.id, mapped).catch(() => {});
      }
    });
  }

  private async onConnection(channelId: string, s: Session, sock: SocketLike, u: { connection?: string; qr?: string; lastDisconnect?: { error?: unknown } }) {
    if (s.sock !== sock) return; // an old socket
    if (u.qr) {
      s.status = "qr";
      s.qr = u.qr;
      await this.store.setState(channelId, "qr", null, null);
    }
    if (u.connection === "open") {
      s.status = "connected";
      s.qr = null;
      s.retries = 0;
      s.phone = phoneFromJid(sock.user?.id);
      await this.store.setState(channelId, "connected", s.phone, null);
      this.log(`connected ${channelId} ${s.phone ?? ""}`);
    }
    if (u.connection === "close") {
      const code = (u.lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode;
      if (code === 405) versionCache = null; // WhatsApp refused our version: fetch it again next try
      this.log(`closed ${channelId} (code ${code ?? "none"}, attempt ${s.retries + 1})`);
      if (code === DisconnectReason.loggedOut) {
        // Unlinked from the phone (or logged out here): forget the session.
        s.stopped = true;
        s.status = "disconnected";
        s.qr = null;
        await this.store.clear(channelId);
        await this.store.setState(channelId, "disconnected", null, "WhatsApp was unlinked from the phone. Scan a new QR to link it again.");
        this.sessions.delete(channelId);
        return;
      }
      if (s.stopped) return;
      // A dropped connection or a required restart: try again with growing pauses (max 1 min), but not forever.
      if (code !== DisconnectReason.restartRequired) s.retries += 1;
      const linked = s.linked || Boolean(s.phone);
      if (s.retries > (linked ? MAX_LINKED_RETRIES : MAX_UNLINKED_RETRIES)) {
        s.stopped = true;
        s.status = "disconnected";
        s.qr = null;
        this.sessions.delete(channelId);
        if (linked) {
          // Keep the login: Reconnect picks it up again without a new QR.
          await this.store.setState(channelId, "disconnected", s.phone, `Couldn't reconnect to WhatsApp after ${MAX_LINKED_RETRIES} tries. Check the phone is online, then click Reconnect.`);
        } else {
          await this.store.clear(channelId);
          await this.store.setState(channelId, "disconnected", null, "The QR code wasn't scanned in time. Click Scan QR to try again.");
        }
        this.log(`gave up on ${channelId} after ${s.retries - 1} tries (${linked ? "linked" : "never linked"})`);
        return;
      }
      const wait = code === DisconnectReason.restartRequired ? 0 : this.backoff(s.retries);
      if (s.status !== "qr") s.status = "connecting";
      if (s.retries > 1) await this.store.setState(channelId, s.status, null, `Reconnecting to WhatsApp (attempt ${s.retries})`);
      s.timer = setTimeout(() => void this.connect(channelId, s).catch((e) => this.log("reconnect failed", e)), wait);
    }
  }

  private async onMessages(channelId: string, u: { type: string; messages: { key: { remoteJid?: string | null; fromMe?: boolean | null; id?: string | null }; pushName?: string | null; message?: unknown }[] }) {
    if (u.type !== "notify") return;
    for (const m of u.messages) {
      const jid = m.key.remoteJid ?? "";
      if (m.key.fromMe || !m.key.id) continue; // skip own messages
      const text = messageText(m as { message?: Record<string, unknown> | null });
      if (text === null) continue;
      if (GROUP_JID.test(jid)) {
        // A group: kept by the app only when the group is turned on. The sender's phone, when WhatsApp shares it.
        const key = m.key as { participant?: string | null; participantPn?: string | null; participantAlt?: string | null };
        const pn = [key.participantPn, key.participantAlt, key.participant].find((p) => p?.endsWith("@s.whatsapp.net"));
        await this.store.groupInbound(channelId, jid, pn ? phoneFromJid(pn) : null, m.pushName ?? null, text, m.key.id);
      } else {
        // A chat WhatsApp addresses by its private id ("…@lid") carries the phone number alongside (remoteJidAlt; older
        // versions: senderPn). Status updates, broadcasts and channels have neither and are skipped.
        const key = m.key as { remoteJidAlt?: string | null; senderPn?: string | null };
        const pnJid = jid.endsWith("@s.whatsapp.net") ? jid : jid.endsWith("@lid") ? [key.remoteJidAlt, key.senderPn].find((p) => p?.endsWith("@s.whatsapp.net")) : undefined;
        if (!pnJid) continue;
        const from = phoneFromJid(pnJid);
        if (!from) continue;
        await this.store.inbound(channelId, from, m.pushName ?? null, text, m.key.id);
      }
      // The file itself is fetched and saved by the app's every-minute job.
      const media = mediaRef(m as { message?: Record<string, unknown> | null });
      if (media) await this.store.inboundMedia(channelId, m.key.id, media);
    }
  }

  /** Sends a text message; returns WhatsApp's message id (used for delivery receipts). */
  async send(channelId: string, to: string, text: string): Promise<string> {
    const s = this.sessions.get(channelId);
    if (!s?.sock || s.status !== "connected") throw new Error("WhatsApp isn't linked. Scan the QR under Conversations → Channels.");
    const jid = recipientJid(to);
    const sock = s.sock;
    const started = Date.now();
    const sent = GROUP_JID.test(jid) ? await this.paced(channelId, false, () => sock.sendMessage(jid, { text })) : await sock.sendMessage(jid, { text });
    const id = sent?.key?.id;
    if (!id) throw new Error("WhatsApp didn't accept the message.");
    await this.sent.remember(channelId, sent);
    // How long Baileys took (device lists, sessions and encryption go through the database): a copy is saved after it.
    this.log(`sent ${id} (${jidKind(jid)}) in ${Date.now() - started} ms`);
    return id;
  }

  /**
   * Sends files (each as its own WhatsApp message: photo, video, voice/audio or document) with the text as the first
   * file's caption. The app passes short-lived signed links to its private storage; the worker downloads each one.
   * Returns the last message's id (used for delivery receipts).
   */
  async sendFiles(channelId: string, to: string, text: string, files: FileLink[], f: typeof fetch = fetch): Promise<string> {
    const s = this.sessions.get(channelId);
    if (!s?.sock || s.status !== "connected") throw new Error("WhatsApp isn't linked. Scan the QR under Conversations → Channels.");
    const jid = recipientJid(to);
    if (GROUP_JID.test(jid)) return this.paced(channelId, true, () => this.sendFilesTo(channelId, s.sock!, jid, text, files, f));
    return this.sendFilesTo(channelId, s.sock, jid, text, files, f);
  }

  private async sendFilesTo(channelId: string, sock: SocketLike, jid: string, text: string, files: FileLink[], f: typeof fetch): Promise<string> {
    // Download everything first, so a bad link doesn't leave the person with half the files.
    const loaded = [];
    for (const file of files) loaded.push({ ...file, data: await downloadFile(file, f) });
    let id: string | null | undefined = null;
    let caption = text.trim();
    // Voice notes and audio can't carry a caption: send the text on its own first.
    const sendOne = async (content: Parameters<SocketLike["sendMessage"]>[1]) => {
      const started = Date.now();
      const sent = await sock.sendMessage(jid, content);
      const sentId = sent?.key?.id;
      if (sentId) {
        await this.sent.remember(channelId, sent);
        this.log(`sent ${sentId} (${jidKind(jid)}) in ${Date.now() - started} ms`);
      }
      return sentId;
    };
    if (caption && loaded[0]!.contentType.startsWith("audio/")) {
      id = await sendOne({ text: caption });
      caption = "";
    }
    for (const file of loaded) {
      id = await sendOne(fileContent(file, caption));
      caption = "";
    }
    if (!id) throw new Error("WhatsApp didn't accept the message.");
    return id;
  }

  /** Unlinks the WhatsApp and forgets the session. */
  async logout(channelId: string) {
    const s = this.sessions.get(channelId);
    if (s) {
      s.stopped = true;
      if (s.timer) clearTimeout(s.timer);
      try {
        await s.sock?.logout();
      } catch {
        s.sock?.end(undefined);
      }
      this.sessions.delete(channelId);
    }
    this.retries.forget(channelId);
    await this.store.clear(channelId);
    await this.store.setState(channelId, "disconnected", null, null);
  }

  async shutdown() {
    for (const s of this.sessions.values()) {
      s.stopped = true;
      if (s.timer) clearTimeout(s.timer);
      s.sock?.end(undefined);
    }
  }
}
