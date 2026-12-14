/**
 * Inbound email on Amazon SES (like GHL's LC Email): replies to built-in email reach Conversations with
 * no client mailbox. Built-in emails carry a Reply-To on the receiving domain (SES_INBOUND_DOMAIN, e.g.
 * reply.mail.asrmediapro.com) that names the contact (or the account) and is signed with a server key,
 * so nobody can make up an address for another account. SES receives the reply (MX record + receipt
 * rule), scans it for spam and viruses, and posts it through SNS to /api/email/inbound, where the SNS
 * signature is checked, the MIME is parsed and the reply is stored in the contact's thread.
 *
 * Setup: docs/AMAZON_SES.md ("Receiving replies").
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { AwsClient } from "aws4fetch";
import { sql } from "drizzle-orm";
import type { UserTx } from "@asr/db";
import { textArray } from "./contacts";
import { parseInboundEmail, storeInboundFiles } from "./imap-inbox";
import { sesApi, sesConfig, sharedEmailDomain, type SesApi } from "./ses";
import { isSnsUrl, parseSnsMessage, verifySnsMessage } from "./sns";
import type { uploadAttachmentAsServer } from "./attachments";

type Run = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;

/** The receiving domain (its MX record points at SES), or null when inbound email isn't set up. */
export const inboundDomain = () => process.env.SES_INBOUND_DOMAIN?.trim().toLowerCase().replace(/^@/, "") || null;

/** The region SES receives email in (AWS_SES_INBOUND_REGION, else the sending region). */
export const inboundRegion = () => process.env.AWS_SES_INBOUND_REGION?.trim() || sesConfig()?.region || process.env.AWS_SES_REGION?.trim() || "ap-south-1";

/** SES in the receiving region: creates and checks reply.<domain> identities. Null without AWS keys. */
export function inboundSes(f: typeof fetch = fetch): SesApi | null {
  const cfg = sesConfig();
  return cfg ? sesApi({ ...cfg, region: inboundRegion() }, f) : null;
}

/** Replies at reply.<a sending domain> need SES receiving set up (SES_INBOUND_DOMAIN) and AWS keys. */
export const replyDomainsAvailable = () => !!inboundDomain() && !!sesConfig();

/** SNS topics allowed to post received email (AWS_SES_INBOUND_TOPIC_ARN, comma-separated). */
export const inboundTopicArns = () =>
  (process.env.AWS_SES_INBOUND_TOPIC_ARN ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

// ── Reply addresses ──────────────────────────────────────────────────────────────────────

function replyKey() {
  const raw = process.env.APP_ENCRYPTION_KEY;
  if (!raw) throw new Error("APP_ENCRYPTION_KEY is not set");
  return createHmac("sha256", Buffer.from(raw, "base64")).update("ses-inbound-reply").digest();
}
const sign = (body: string) => createHmac("sha256", replyKey()).update(body).digest("hex").slice(0, 12);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const toUuid = (h: string) => `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;

export type ReplyTarget = { kind: "contact"; contactId: string } | { kind: "account"; subAccountId: string };

/**
 * The signed reply address: c<contact id>.<sig>@domain for a contact, a<account id>.<sig>@domain for
 * the account (mail not sent to a contact). Lowercase hex only, so it survives any mail system.
 */
export function replyAddress(target: ReplyTarget, domain = inboundDomain()): string | null {
  if (!domain) return null;
  const id = target.kind === "contact" ? target.contactId : target.subAccountId;
  if (!UUID.test(id)) return null;
  const body = `${target.kind === "contact" ? "c" : "a"}${id.replace(/-/g, "").toLowerCase()}`;
  return `${body}.${sign(body)}@${domain}`;
}

/** Reads a signed reply address on any domain; null when the signature doesn't match. */
export function parseSignedReplyAddress(address: string): { target: ReplyTarget; domain: string } | null {
  const m = /^([ca])([0-9a-f]{32})\.([0-9a-f]{12})@([a-z0-9.-]+)$/.exec(address.trim().toLowerCase());
  if (!m) return null;
  const expected = Buffer.from(sign(`${m[1]}${m[2]}`));
  const given = Buffer.from(m[3]!);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  const id = toUuid(m[2]!);
  return { target: m[1] === "c" ? { kind: "contact", contactId: id } : { kind: "account", subAccountId: id }, domain: m[4]! };
}

/** Reads a reply address on this domain back; null when it isn't ours or the signature doesn't match. */
export function parseReplyAddress(address: string, domain = inboundDomain()): ReplyTarget | null {
  if (!domain) return null;
  const parsed = parseSignedReplyAddress(address);
  return parsed && parsed.domain === domain ? parsed.target : null;
}

// ── Receiving (SES → SNS → webhook, server side) ────────────────────────────────────────

type Verdict = { status?: string };
export type SesReceipt = {
  notificationType?: string;
  receipt?: {
    recipients?: string[];
    spamVerdict?: Verdict;
    virusVerdict?: Verdict;
    spfVerdict?: Verdict;
    dkimVerdict?: Verdict;
    dmarcVerdict?: Verdict;
    dmarcPolicy?: string;
    action?: { type?: string; encoding?: string; bucketName?: string; objectKey?: string };
  };
  mail?: { messageId?: string };
  content?: string;
};

/** Why SES's scan rules this email out (virus, spam, or failing DMARC with a reject/quarantine policy). */
export function inboundVerdictProblem(r: SesReceipt["receipt"]): string | null {
  if (r?.virusVerdict?.status === "FAIL") return "virus";
  if (r?.spamVerdict?.status === "FAIL") return "spam";
  if (r?.dmarcVerdict?.status === "FAIL" && /^(reject|quarantine)$/i.test(r.dmarcPolicy ?? "")) return "dmarc";
  return null;
}

/** Message-IDs to thread by, plus the SES message id inside "<id@…amazonses.com>" (built-in sends store that id). */
export function inboundThreadRefs(refs: string[]) {
  const out: string[] = [];
  for (const r of refs) {
    out.push(r);
    const ses = /^<([^@<>\s]+)@(?:[a-z0-9-]+\.)*amazonses\.com>$/i.exec(r);
    if (ses) out.push(ses[1]!);
  }
  return [...new Set(out)].slice(0, 100);
}

const MAX_EMAIL = 10_000_000;

/** Reads a stored email from the receipt rule's S3 bucket (s3:GetObject; same keys as SES). */
async function s3Object(bucket: string, key: string, f: typeof fetch = fetch): Promise<Buffer> {
  const cfg = sesConfig();
  if (!cfg) throw new Error("AWS keys aren't set");
  const region = process.env.AWS_SES_INBOUND_REGION?.trim() || cfg.region;
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) throw new Error("bad bucket name");
  const aws = new AwsClient({ accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey, region, service: "s3" });
  const path = key.split("/").map(encodeURIComponent).join("/");
  const res = await f(await aws.sign(`https://${bucket}.s3.${region}.amazonaws.com/${path}`, { method: "GET" }), { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`S3 ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_EMAIL) throw new Error("email too large");
  return buf;
}

export type InboundOutcome = "invalid" | "confirmed" | "ignored" | "rejected" | "unknown" | "stored";

export type InboundDeps = {
  topicArns?: string[];
  getCert?: (url: string) => Promise<string>;
  now?: () => Date;
  fetch?: typeof fetch;
  /** Reads the email from S3 (receipt rules with an S3 action). */
  s3?: (bucket: string, key: string) => Promise<Buffer>;
  upload?: typeof uploadAttachmentAsServer;
  /** Sends the forwarded copy (null: don't forward). */
  ses?: SesApi | null;
  domain?: string | null;
};

/**
 * The first recipient that is a signed reply address on the platform's receiving domain, or on the reply
 * subdomain (reply.<domain>) of the account's own sending domain or its agency's (app.reply_domain_allowed).
 */
async function replyTargetOf(run: Run, recipients: string[], platformDomain: string): Promise<ReplyTarget | null> {
  for (const r of recipients) {
    const parsed = parseSignedReplyAddress(r);
    if (!parsed) continue;
    if (parsed.domain === platformDomain) return parsed.target;
    if (!parsed.domain.startsWith("reply.")) continue;
    const t = parsed.target;
    const [ok] = await run((tx) =>
      tx.execute<{ ok: boolean }>(
        sql`select app.reply_domain_allowed(${parsed.domain}, ${t.kind === "account" ? t.subAccountId : null}::uuid, ${t.kind === "contact" ? t.contactId : null}::uuid) as ok`,
      ),
    );
    if (ok?.ok) return t;
  }
  return null;
}

const quote = (name: string) => (/^[\w .'-]*$/.test(name) ? `"${name}"` : `"${name.replace(/["\\\r\n]/g, "")}"`);

/** One SNS message from the receiving topic. Never throws for a bad email; logs one line per message. */
export async function handleSesInbound(run: Run, raw: string, deps: InboundDeps = {}): Promise<InboundOutcome> {
  const log = (outcome: InboundOutcome, why: string) => (console.info(`ses inbound: ${outcome} (${why})`), outcome);
  const m = parseSnsMessage(raw);
  if (!m) return log("invalid", "not an SNS message");
  if (!(deps.topicArns ?? inboundTopicArns()).includes(m.TopicArn)) return log("invalid", "topic not allowed");
  if (!(await verifySnsMessage(m, { getCert: deps.getCert, now: deps.now }))) return log("invalid", "bad signature");
  if (m.Type === "SubscriptionConfirmation") {
    if (!isSnsUrl(m.SubscribeURL)) return "invalid";
    const res = await (deps.fetch ?? fetch)(m.SubscribeURL!, { redirect: "error", signal: AbortSignal.timeout(10_000) });
    return res.ok ? log("confirmed", "subscription") : log("invalid", `confirmation failed (${res.status})`);
  }
  if (m.Type !== "Notification") return log("ignored", m.Type);

  let n: SesReceipt;
  try {
    n = JSON.parse(m.Message) as SesReceipt;
  } catch {
    return log("ignored", "message isn't JSON");
  }
  if (n.notificationType !== "Received") return log("ignored", n.notificationType ?? "not a received email");
  const problem = inboundVerdictProblem(n.receipt);
  if (problem) return log("rejected", problem);

  const domain = deps.domain !== undefined ? deps.domain : inboundDomain();
  const target = domain ? await replyTargetOf(run, n.receipt?.recipients ?? [], domain) : null;
  if (!target) return log("unknown", "no valid reply address");

  let email: Buffer;
  try {
    const action = n.receipt?.action;
    if (action?.type === "S3" && action.bucketName && action.objectKey) email = await (deps.s3 ?? ((b, k) => s3Object(b, k, deps.fetch)))(action.bucketName, action.objectKey);
    else if (typeof n.content === "string") email = Buffer.from(n.content, action?.encoding === "BASE64" ? "base64" : "utf8");
    else return log("ignored", "no email content (use an SNS action with content, or S3)");
  } catch (error) {
    console.error("ses inbound: couldn't read the email", (error as Error).message);
    throw error; // SNS retries
  }
  const mail = await parseInboundEmail(email).catch(() => null);
  if (!mail) return log("ignored", "unreadable email");
  if (mail.automated) return log("ignored", "automatic reply");
  if (!mail.text && !mail.files.length) return log("ignored", "empty");

  const contactId = target.kind === "contact" ? target.contactId : null;
  const [row] = await run((tx) =>
    tx.execute<{ message_id: string; forward_to: string | null; sub_account_id: string }>(
      sql`select * from app.record_ses_inbound(
        ${target.kind === "account" ? target.subAccountId : null}::uuid, ${contactId}::uuid, ${mail.from}, ${mail.name}, ${mail.subject || null}, ${mail.text},
        ${mail.messageId}, ${textArray(inboundThreadRefs(mail.refs))})`,
    ),
  );
  if (!row) return log("ignored", "not stored (duplicate, deleted contact, or unknown sender)");

  if (mail.files.length) {
    const { attachments, notes } = await storeInboundFiles(row.sub_account_id, mail.files, deps.upload);
    await run((tx) => tx.execute(sql`select app.set_ses_inbound_files(${row.message_id}::uuid, ${JSON.stringify(attachments)}::jsonb, ${notes.join("\n\n") || null})`));
  }

  // A copy to the account's real inbox (counted like any built-in email).
  if (row.forward_to) {
    const cfg = sesConfig();
    const ses = deps.ses !== undefined ? deps.ses : cfg ? sesApi(cfg) : null;
    if (ses) {
      try {
        const who = mail.name ? `${mail.name} <${mail.from}>` : mail.from;
        const small = mail.files.filter((f) => f.size <= 5_000_000).slice(0, 5);
        await ses.send({
          from: `${quote(`${mail.name || mail.from} (reply)`)} <replies@${sharedEmailDomain()}>`,
          to: row.forward_to,
          replyTo: mail.from,
          subject: `Fwd: ${mail.subject || "(no subject)"}`.slice(0, 200),
          text: `Reply from ${who} (also in Conversations):\n\n${mail.text}`,
          attachments: small.map((f) => ({ filename: f.filename, contentType: f.contentType, content: f.content })),
          tags: { sub_account_id: row.sub_account_id, kind: "forward" },
          configurationSet: cfg?.configurationSet ?? null,
        });
        await run((tx) => tx.execute(sql`select app.email_count_sent(${row.sub_account_id}::uuid)`));
      } catch (error) {
        console.error("ses inbound: forwarding failed", (error as Error).message);
      }
    }
  }
  return log("stored", target.kind);
}
