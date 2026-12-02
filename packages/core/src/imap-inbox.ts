/**
 * Inbound email: the client connects their own mailbox over IMAP (read-only use) and replies from
 * their contacts appear in Conversations. Synced from the jobs tick; only mail that arrives after
 * connecting is imported, messages aren't marked as read, and each email is stored once.
 */
import { messagingChannels, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { lookup as dnsLookup } from "node:dns/promises";
import { simpleParser } from "mailparser";
import { z } from "zod";
import { decryptSecret, encryptSecret } from "./ai";
import { isPermissionDenied, UserFacingError } from "./errors";
import { isPrivateAddress } from "./webhook-out";
import { ATTACHMENT_MAX_BYTES, ATTACHMENT_TYPES, ATTACHMENTS_MAX_COUNT, formatBytes, newAttachmentPath, serverStorageConfigured, uploadAttachmentAsServer, type MessageAttachment } from "./attachments";

type Scope = { agencyId: string; subAccountId: string; userId: string };
type Run = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;

export type ImapSettings = { host: string; port: number; user: string };
export type ImapState = { uidValidity: string | null; lastUid: number | null };
export type FetchedMail = { uidValidity: string; lastUid: number; messages: Buffer[] };
/** Connects, checks the login, and returns new messages after `state` (none on the first run). */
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

/** imapflow: INBOX, read-only peeks, at most `limit` new messages of up to 2 MB each. */
export const imapFetcher: ImapFetcher = async (s, password, state, limit) => {
  const { ImapFlow } = await import("imapflow");
  const client = new ImapFlow({ host: s.host, port: s.port, secure: s.port === 993, auth: { user: s.user, pass: password }, logger: false, socketTimeout: 20_000, greetingTimeout: 10_000, connectionTimeout: 10_000 });
  await client.connect();
  try {
    const lock = await client.getMailboxLock("INBOX", { readOnly: true });
    try {
      const mb = client.mailbox;
      if (!mb) throw new Error("No INBOX");
      const uidValidity = String(mb.uidValidity);
      const top = mb.uidNext - 1;
      // First sync, or the mailbox was rebuilt: start from now.
      if (state.uidValidity !== uidValidity || state.lastUid === null || state.lastUid > top) return { uidValidity, lastUid: top, messages: [] };
      if (top <= state.lastUid) return { uidValidity, lastUid: state.lastUid, messages: [] };
      const messages: Buffer[] = [];
      let lastUid = state.lastUid;
      for await (const msg of client.fetch(`${state.lastUid + 1}:*`, { uid: true, size: true, source: { maxLength: 2_000_000 } }, { uid: true })) {
        if (msg.uid <= state.lastUid) continue;
        if (messages.length >= limit) break;
        lastUid = Math.max(lastUid, msg.uid);
        if (msg.source && (msg.size ?? 0) <= 2_000_000) messages.push(msg.source);
      }
      return { uidValidity, lastUid, messages };
    } finally {
      lock.release();
    }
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
    first = await (deps.fetcher ?? imapFetcher)({ host: d.host, port: d.port, user: d.user }, d.password, { uidValidity: null, lastUid: null }, 0);
  } catch (error) {
    throw new UserFacingError(`Couldn't sign in to the mailbox: ${((error as { responseText?: string }).responseText ?? (error as Error).message ?? "unknown error").slice(0, 160)}`);
  }
  const settings = { host: d.host, port: d.port, user: d.user, createContacts: d.createContacts, uidValidity: first.uidValidity, lastUid: first.lastUid, lastSyncAt: new Date().toISOString() };
  const values = { address: d.address.toLowerCase(), settings, encryptedSecret: encryptSecret(d.password), lastError: null };
  try {
    await tx
      .insert(messagingChannels)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, kind: "imap", createdBy: scope.userId, ...values })
      .onConflictDoUpdate({ target: [messagingChannels.subAccountId, messagingChannels.kind], set: values });
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only admins can connect a mailbox.");
    throw error;
  }
}

// ── Parsing ─────────────────────────────────────────────────────────────────────────────

export type InboundFile = { filename: string; contentType: string; content: Buffer; size: number };
export type InboundEmail = { from: string; name: string | null; subject: string; text: string; messageId: string; automated: boolean; files: InboundFile[] };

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
  const m = await simpleParser(raw, { skipImageLinks: true, skipTextToHtml: true });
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
  // Real attachments only (not inline images in signatures).
  const files = (m.attachments ?? [])
    .filter((a) => a.contentDisposition !== "inline" && a.filename)
    .map((a) => ({ filename: a.filename!, contentType: (a.contentType || "application/octet-stream").toLowerCase(), content: a.content, size: a.size ?? a.content.length }));
  return { from: from.address.toLowerCase(), name: from.name || null, subject: (m.subject ?? "").slice(0, 200), text, messageId: (m.messageId ?? `${from.address}-${m.date?.getTime() ?? Date.now()}`).slice(0, 250), automated, files };
}

// ── Sync (server side, withService) ─────────────────────────────────────────────────────

type DueChannel = { id: string; sub_account_id: string; address: string; settings: ImapSettings & ImapState & { createContacts?: boolean }; encrypted_secret: string };

export type InboxSyncResult = { mailboxes: number; imported: number; skipped: number; failed: number };

/** Pulls new mail for mailboxes not synced in the last 2 minutes (a few per run, oldest first). */
/**
 * Saves allowed files (images, PDF, Office…, ≤ 10 MB, up to 5) when the server can write to Storage;
 * anything not saved is listed by name in the message instead.
 */
async function storeInboundFiles(subAccountId: string, files: InboundFile[], upload: typeof uploadAttachmentAsServer | undefined) {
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

export async function runInboxSync(run: Run, deps: { fetcher?: ImapFetcher; lookup?: Lookup; limit?: number; deadline?: number; upload?: typeof uploadAttachmentAsServer } = {}): Promise<InboxSyncResult> {
  const result: InboxSyncResult = { mailboxes: 0, imported: 0, skipped: 0, failed: 0 };
  const due = await run((tx) => tx.execute<DueChannel>(sql`select * from app.imap_channels_due(5)`));
  for (const ch of due) {
    if (deps.deadline && Date.now() > deps.deadline) break;
    result.mailboxes += 1;
    const s = ch.settings;
    try {
      await checkHost(s.host, deps.lookup ?? defaultLookup);
      const fetched = await (deps.fetcher ?? imapFetcher)({ host: s.host, port: Number(s.port), user: s.user }, decryptSecret(ch.encrypted_secret), { uidValidity: s.uidValidity ?? null, lastUid: s.lastUid ?? null }, deps.limit ?? 25);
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
      await run((tx) => tx.execute(sql`select app.set_imap_state(${ch.id}::uuid, ${fetched.uidValidity}, ${fetched.lastUid}, null)`));
    } catch (error) {
      result.failed += 1;
      const text = error instanceof UserFacingError ? error.message : ((error as { responseText?: string }).responseText ?? (error as Error).message ?? "Sync failed");
      await run((tx) => tx.execute(sql`select app.set_imap_state(${ch.id}::uuid, ${s.uidValidity ?? null}, ${s.lastUid ?? null}, ${`Couldn't read the mailbox: ${text}`.slice(0, 300)})`));
    }
  }
  return result;
}
