/**
 * Two-way email: the client connects their own mailbox over IMAP (read-only use). Replies from their
 * contacts (INBOX) and emails the client sends from Gmail / Outlook itself (the Sent folder) appear in
 * Conversations. Synced from the jobs tick; only mail after connecting is imported, nothing is marked
 * as read or changed in the mailbox, and each email is stored once.
 */
import { messagingChannels, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { lookup as dnsLookup } from "node:dns/promises";
import type { AddressObject, Attachment } from "mailparser";
import { loadMailparser } from "./lazy-modules";
import { z } from "zod";
import { decryptSecret, encryptSecret } from "./ai";
import { isPermissionDenied, UserFacingError } from "./errors";
import { isPrivateAddress } from "./webhook-out";
import { ATTACHMENT_MAX_BYTES, ATTACHMENT_TYPES, ATTACHMENTS_MAX_COUNT, formatBytes, newAttachmentPath, serverStorageConfigured, uploadAttachmentAsServer, type MessageAttachment } from "./attachments";

type Scope = { agencyId: string; subAccountId: string; userId: string };
type Run = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;

export type ImapSettings = { host: string; port: number; user: string };
/** Where the Sent folder sync got to (its path is found once, by the \Sent flag or a usual name). */
export type SentState = { path: string | null; uidValidity: string | null; lastUid: number | null };
export type ImapState = { uidValidity: string | null; lastUid: number | null; sent?: SentState };
export type FetchedSent = { path: string; uidValidity: string; lastUid: number; messages: Buffer[] };
export type FetchedMail = { uidValidity: string; lastUid: number; messages: Buffer[]; sent?: FetchedSent | null };
/**
 * Connects, checks the login, and returns new messages after `state` (none on the first run) from
 * INBOX and, when `state.sent` is given, from the Sent folder (null when the mailbox has none).
 */
export type ImapFetcher = (s: ImapSettings, password: string, state: ImapState, limit: number) => Promise<FetchedMail>;
type Lookup = (host: string) => Promise<string[]>;

const defaultLookup: Lookup = async (host) => (await dnsLookup(host, { all: true })).map((a) => a.address);

export const imapChannelInput = z.object({
  address: z.email("Enter the mailbox's email address").max(200),
  host: z.string().trim().toLowerCase().min(3, "Enter the IMAP server").max(200).regex(/^[a-z0-9.-]+\.[a-z]{2,}$/i, "Enter a server name like imap.gmail.com"),
  port: z.coerce.number().int().refine((p) => p === 993 || p === 143, "Use port 993 (or 143)").default(993),
  user: z.string().trim().min(1, "Enter the username").max(200),
  password: z.string().min(1, "Enter the password").max(500),
  createContacts: z.boolean().default(false),
});

async function checkHost(host: string, lookup: Lookup) {
  let addresses: string[];
  try {
    addresses = await lookup(host);
  } catch {
    throw new UserFacingError(`Couldn't find the server ${host}.`);
  }
  if (!addresses.length || addresses.some(isPrivateAddress)) throw new UserFacingError("That server isn't public.");
}

/** Usual Sent folder names when the server doesn't flag it (\Sent special use, RFC 6154). */
const SENT_NAMES = ["[Gmail]/Sent Mail", "[Google Mail]/Sent Mail", "Sent", "Sent Items", "Sent Messages", "Sent Mail", "INBOX.Sent", "INBOX/Sent"];

/** The mailbox's Sent folder: the one flagged \Sent, else a usual name; null when there is none. */
export function pickSentFolder(boxes: { path: string; specialUse?: string; flags?: Set<string> }[]): string | null {
  const flagged = boxes.find((b) => b.specialUse === "\\Sent" || b.flags?.has("\\Sent"));
  if (flagged) return flagged.path;
  for (const name of SENT_NAMES) {
    const b = boxes.find((x) => x.path.toLowerCase() === name.toLowerCase());
    if (b) return b.path;
  }
  return null;
}

type Flow = InstanceType<(typeof import("imapflow"))["ImapFlow"]>;

/** New messages in one folder after (uidValidity, lastUid), opened read-only (EXAMINE: nothing is marked as read). */
async function readFolder(client: Flow, path: string, uidValidityBefore: string | null, lastUidBefore: number | null, limit: number) {
  const lock = await client.getMailboxLock(path, { readOnly: true });
  try {
    const mb = client.mailbox;
    if (!mb) throw new Error(`No ${path}`);
    const uidValidity = String(mb.uidValidity);
    const top = mb.uidNext - 1;
    // First sync, or the folder was rebuilt: start from now.
    if (uidValidityBefore !== uidValidity || lastUidBefore === null || lastUidBefore > top) return { uidValidity, lastUid: top, messages: [] as Buffer[] };
    if (top <= lastUidBefore) return { uidValidity, lastUid: lastUidBefore, messages: [] as Buffer[] };
    const messages: Buffer[] = [];
    let lastUid = lastUidBefore;
    for await (const msg of client.fetch(`${lastUidBefore + 1}:*`, { uid: true, size: true, source: { maxLength: 2_000_000 } }, { uid: true })) {
      if (msg.uid <= lastUidBefore) continue;
      if (messages.length >= limit) break;
      lastUid = Math.max(lastUid, msg.uid);
      if (msg.source && (msg.size ?? 0) <= 2_000_000) messages.push(msg.source);
    }
    return { uidValidity, lastUid, messages };
  } finally {
    lock.release();
  }
}

/** imapflow: INBOX (and the Sent folder), read-only peeks, at most `limit` new messages of up to 2 MB each per folder. */
export const imapFetcher: ImapFetcher = async (s, password, state, limit) => {
  const { ImapFlow } = await import("imapflow");
  const client = new ImapFlow({ host: s.host, port: s.port, secure: s.port === 993, auth: { user: s.user, pass: password }, logger: false, socketTimeout: 20_000, greetingTimeout: 10_000, connectionTimeout: 10_000 });
  await client.connect();
  try {
    const inbox = await readFolder(client, "INBOX", state.uidValidity, state.lastUid, limit);
    if (!state.sent) return inbox;
    let sent: FetchedSent | null = null;
    const find = async () => pickSentFolder(await client.list());
    let path = state.sent.path ?? (await find());
    if (path) {
      const known = state.sent.path === path ? state.sent : { uidValidity: null, lastUid: null };
      try {
        sent = { path, ...(await readFolder(client, path, known.uidValidity, known.lastUid, limit)) };
      } catch {
        // The remembered folder was renamed or removed: look it up again and start from now.
        path = await find();
        sent = path ? { path, ...(await readFolder(client, path, null, null, limit)) } : null;
      }
    }
    return { ...inbox, sent };
  } finally {
    await client.logout().catch(() => client.close());
  }
};

/** Connects (or replaces) the mailbox; the login is checked first. */
export async function connectImapChannel(tx: UserTx, scope: Scope, input: z.input<typeof imapChannelInput>, deps: { fetcher?: ImapFetcher; lookup?: Lookup } = {}) {
  const d = imapChannelInput.parse(input);
  await checkHost(d.host, deps.lookup ?? defaultLookup);
  let first: FetchedMail;
  try {
    first = await (deps.fetcher ?? imapFetcher)({ host: d.host, port: d.port, user: d.user }, d.password, { uidValidity: null, lastUid: null, sent: { path: null, uidValidity: null, lastUid: null } }, 0);
  } catch (error) {
    throw new UserFacingError(`Couldn't sign in to the mailbox: ${((error as { responseText?: string }).responseText ?? (error as Error).message ?? "unknown error").slice(0, 160)}`);
  }
  const sent: Record<string, string | number> = first.sent ? { sentPath: first.sent.path, sentUidValidity: first.sent.uidValidity, sentLastUid: first.sent.lastUid } : {};
  const settings = { host: d.host, port: d.port, user: d.user, createContacts: d.createContacts, uidValidity: first.uidValidity, lastUid: first.lastUid, ...sent, lastSyncAt: new Date().toISOString() };
  const values = { address: d.address.toLowerCase(), settings, encryptedSecret: encryptSecret(d.password), lastError: null };
  try {
    await tx
      .insert(messagingChannels)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, kind: "imap", createdBy: scope.userId, ...values })
      .onConflictDoUpdate({ target: [messagingChannels.subAccountId, messagingChannels.kind], targetWhere: sql`kind <> 'whatsapp_qr'`, set: values });
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only admins can connect a mailbox.");
    throw error;
  }
}

// ── Parsing ─────────────────────────────────────────────────────────────────────────────

export type InboundFile = { filename: string; contentType: string; content: Buffer; size: number };
export type InboundEmail = { from: string; name: string | null; subject: string; text: string; messageId: string; automated: boolean; files: InboundFile[]; refs: string[] };

/** Cuts the quoted history from a reply ("On … wrote:", "-----Original Message-----", "> …"). */
export function stripQuotedReply(text: string) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let end = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!.trim();
    const joined = `${l} ${lines[i + 1]?.trim() ?? ""}`;
    if (/^-{2,}\s*Original Message\s*-{2,}$/i.test(l) || /^_{10,}$/.test(l) || /^From: .+/i.test(l) && /^(Sent|Date): /i.test(lines[i + 1]?.trim() ?? "") || /^On .{4,200} wrote:$/i.test(l) || (/^On .{4,200}$/i.test(l) && /wrote:$/i.test(joined))) {
      end = i;
      break;
    }
  }
  const kept = lines.slice(0, end);
  while (kept.length && (kept.at(-1)!.trim() === "" || kept.at(-1)!.trim().startsWith(">"))) kept.pop();
  const out = kept.join("\n").trim();
  return out || text.trim();
}

export async function parseInboundEmail(raw: Buffer | string): Promise<InboundEmail | null> {
  const { simpleParser } = await loadMailparser();
  const m = await simpleParser(raw,{ skipImageLinks: true, skipTextToHtml: true });
  const from = m.from?.value?.[0];
  if (!from?.address) return null;
  // Raw header values (mailparser turns some headers into objects).
  const header = (k: string) => (m.headerLines.find((h) => h.key === k)?.line.replace(/^[^:]*:\s*/, "") ?? "").trim().toLowerCase();
  const automated =
    (header("auto-submitted") !== "" && header("auto-submitted") !== "no") ||
    /^(bulk|junk|list|auto_reply)$/.test(header("precedence")) ||
    header("list-id") !== "" ||
    /^(mailer-daemon|postmaster|no-?reply|do-?not-?reply)@/i.test(from.address);
  const text = stripQuotedReply(m.text ?? "").slice(0, 10_000);
  return {
    from: from.address.toLowerCase(),
    name: from.name || null,
    subject: (m.subject ?? "").slice(0, 200),
    text,
    messageId: (m.messageId ?? `${from.address}-${m.date?.getTime() ?? Date.now()}`).slice(0, 250),
    automated,
    files: realFiles(m.attachments),
    refs: threadRefs(m.inReplyTo, m.references),
  };
}

/** The Message-IDs an email replies to (In-Reply-To, then References), at most 50. */
function threadRefs(inReplyTo: string | undefined, references: string | string[] | undefined) {
  const all = [inReplyTo ?? "", ...(Array.isArray(references) ? references : [references ?? ""])].flatMap((r) => r.match(MESSAGE_ID) ?? []);
  return [...new Set(all)].slice(0, 50);
}

/** Real attachments only (not inline images in signatures). */
function realFiles(list: Attachment[] | undefined): InboundFile[] {
  return (list ?? [])
    .filter((a) => a.contentDisposition !== "inline" && a.filename)
    .map((a) => ({ filename: a.filename!, contentType: (a.contentType || "application/octet-stream").toLowerCase(), content: a.content, size: a.size ?? a.content.length }));
}

/** An email from the mailbox's Sent folder: who it went to (To, then Cc), and what it replies to. */
export type SentEmail = { recipients: string[]; subject: string; text: string; messageId: string | null; refs: string[]; files: InboundFile[] };

const MESSAGE_ID = /<[^<>\s]+>/g;

export async function parseSentEmail(raw: Buffer | string): Promise<SentEmail | null> {
  const { simpleParser } = await loadMailparser();
  const m = await simpleParser(raw,{ skipImageLinks: true, skipTextToHtml: true });
  const addresses = (field: AddressObject | AddressObject[] | undefined) =>
    (Array.isArray(field) ? field : field ? [field] : []).flatMap((a) => a.value).flatMap((v) => (v.group ? v.group : [v])).map((v) => v.address?.toLowerCase() ?? "").filter(Boolean);
  const recipients = [...new Set([...addresses(m.to), ...addresses(m.cc)])];
  if (!recipients.length) return null;
  return {
    recipients: recipients.slice(0, 50),
    subject: (m.subject ?? "").slice(0, 200),
    text: stripQuotedReply(m.text ?? "").slice(0, 10_000),
    messageId: m.messageId?.slice(0, 250) ?? null,
    refs: threadRefs(m.inReplyTo, m.references),
    files: realFiles(m.attachments),
  };
}

// ── Sync (server side, withService) ─────────────────────────────────────────────────────

type DueChannel = {
  id: string;
  sub_account_id: string;
  address: string;
  settings: ImapSettings & ImapState & { createContacts?: boolean; sentPath?: string | null; sentUidValidity?: string | null; sentLastUid?: number | null };
  encrypted_secret: string;
};

/** `imported`: replies from contacts (INBOX); `sent`: emails sent from the mailbox itself (Sent folder). */
export type InboxSyncResult = { mailboxes: number; imported: number; sent: number; skipped: number; failed: number };

/**
 * Saves allowed files (images, PDF, Office…, ≤ 10 MB, up to 5) when the server can write to Storage;
 * anything not saved is listed by name in the message instead.
 */
export async function storeInboundFiles(subAccountId: string, files: InboundFile[], upload: typeof uploadAttachmentAsServer | undefined) {
  const attachments: MessageAttachment[] = [];
  const notes: string[] = [];
  const canStore = !!upload || serverStorageConfigured();
  for (const f of files) {
    const allowed = (ATTACHMENT_TYPES as readonly string[]).includes(f.contentType) && f.size <= ATTACHMENT_MAX_BYTES && attachments.length < ATTACHMENTS_MAX_COUNT;
    if (canStore && allowed) {
      const path = newAttachmentPath(subAccountId, f.filename);
      try {
        await (upload ?? uploadAttachmentAsServer)(path, f.content, f.contentType);
        attachments.push({ path, name: f.filename.slice(0, 200), size: f.size, type: f.contentType });
        continue;
      } catch (error) {
        console.error("inbound attachment upload failed", (error as Error).message);
      }
    }
    notes.push(`📎 ${f.filename} (${formatBytes(f.size)}) — open it in your mailbox`);
  }
  return { attachments, notes };
}

/** A text[] parameter (sent as JSON, so any character in an address or Message-ID survives). */
const textArray = (a: string[]) => sql`array(select jsonb_array_elements_text(${JSON.stringify(a)}::jsonb))`;

/** Pulls new mail for mailboxes not synced in the last 2 minutes (a few per run, oldest first). */
export async function runInboxSync(run: Run, deps: { fetcher?: ImapFetcher; lookup?: Lookup; limit?: number; deadline?: number; upload?: typeof uploadAttachmentAsServer } = {}): Promise<InboxSyncResult> {
  const result: InboxSyncResult = { mailboxes: 0, imported: 0, sent: 0, skipped: 0, failed: 0 };
  const due = await run((tx) => tx.execute<DueChannel>(sql`select * from app.imap_channels_due(5)`));
  for (const ch of due) {
    if (deps.deadline && Date.now() > deps.deadline) break;
    result.mailboxes += 1;
    const s = ch.settings;
    try {
      await checkHost(s.host, deps.lookup ?? defaultLookup);
      const sentBefore: SentState = { path: s.sentPath ?? null, uidValidity: s.sentUidValidity ?? null, lastUid: s.sentLastUid == null ? null : Number(s.sentLastUid) };
      const fetched = await (deps.fetcher ?? imapFetcher)(
        { host: s.host, port: Number(s.port), user: s.user },
        decryptSecret(ch.encrypted_secret),
        { uidValidity: s.uidValidity ?? null, lastUid: s.lastUid ?? null, sent: sentBefore },
        deps.limit ?? 25,
      );
      for (const raw of fetched.messages) {
        const mail = await parseInboundEmail(raw).catch(() => null);
        if (!mail || mail.automated || mail.from === ch.address.toLowerCase() || (!mail.text && !mail.files.length)) {
          result.skipped += 1;
          continue;
        }
        const { attachments, notes } = await storeInboundFiles(ch.sub_account_id, mail.files, deps.upload);
        const body = [mail.text, ...notes].filter(Boolean).join("\n\n");
        const [row] = await run((tx) =>
          tx.execute<{ id: string | null }>(
            sql`select app.record_inbound_email(${ch.id}::uuid, ${mail.from}, ${mail.name}, ${mail.subject || null}, ${body}, ${`${ch.id}:${mail.messageId}`}, ${JSON.stringify(attachments)}::jsonb) as id`,
          ),
        );
        if (row?.id) result.imported += 1;
        else result.skipped += 1;
      }
      // Emails the client sent from the mailbox itself (Gmail / Outlook): outbound, "sent from mailbox".
      for (const raw of fetched.sent?.messages ?? []) {
        const mail = await parseSentEmail(raw).catch(() => null);
        if (!mail?.messageId || (!mail.text && !mail.files.length)) {
          result.skipped += 1;
          continue;
        }
        const [row] = await run((tx) =>
          tx.execute<{ id: string | null }>(
            sql`select app.record_mailbox_sent_email(${ch.id}::uuid, ${textArray(mail.recipients)}, ${mail.subject || null}, ${mail.text}, ${mail.messageId}, ${textArray(mail.refs)}, '[]'::jsonb) as id`,
          ),
        );
        if (!row?.id) {
          result.skipped += 1; // not to a contact, already stored, or sent by the app itself
          continue;
        }
        result.sent += 1;
        if (mail.files.length) {
          const { attachments, notes } = await storeInboundFiles(ch.sub_account_id, mail.files, deps.upload);
          await run((tx) => tx.execute(sql`select app.set_mailbox_message_files(${row.id}::uuid, ${JSON.stringify(attachments)}::jsonb, ${notes.join("\n\n") || null})`));
        }
      }
      if (fetched.sent) await run((tx) => tx.execute(sql`select app.set_imap_sent_state(${ch.id}::uuid, ${fetched.sent!.path}, ${fetched.sent!.uidValidity}, ${fetched.sent!.lastUid})`));
      await run((tx) => tx.execute(sql`select app.set_imap_state(${ch.id}::uuid, ${fetched.uidValidity}, ${fetched.lastUid}, null)`));
    } catch (error) {
      result.failed += 1;
      const text = error instanceof UserFacingError ? error.message : ((error as { responseText?: string }).responseText ?? (error as Error).message ?? "Sync failed");
      await run((tx) => tx.execute(sql`select app.set_imap_state(${ch.id}::uuid, ${s.uidValidity ?? null}, ${s.lastUid ?? null}, ${`Couldn't read the mailbox: ${text}`.slice(0, 300)})`));
    }
  }
  return result;
}
