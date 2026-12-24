/**
 * Email services per sub-account. "builtin_ses" (default): Amazon SES on our account, from the
 * client's verified domain or a shared alias, tagged with the sub-account, with deliverability
 * events (SES → SNS → /api/email/ses-events). "custom_smtp": the client's own mailbox (Channels).
 * Platform/system emails (invitations, sign-in) keep using Resend (platform-email.ts).
 */
import { agencySendingDomains, emailSettings, emailUsage, messagingChannels, sendingDomains, subAccounts, taxProfiles, type UserTx } from "@asr/db";
import { and, asc, eq, gte, lt, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { z } from "zod";
import { decryptSecret } from "./ai";
import { clientPublicOrigin } from "./client-origin";
import { toCsv } from "./contacts";
import { registrableDomain } from "./domains";
import { isPermissionDenied, isUniqueViolation, UserFacingError } from "./errors";
import { smtpTransport, type SmtpSettings, type TransportFactory } from "./messaging-providers";
import { planOf } from "./plans";
import { sendPlatformEmail } from "./platform-email";
import { domainDnsRecords, mailFromFor, replyDnsRecords, replySubdomain, sesApi, sesConfig, SesError, sesTenantName, sharedEmailDomain, textToHtml, type SesDnsRecord, type SesApi } from "./ses";
import { isSnsUrl, parseSnsMessage, verifySnsMessage } from "./sns";
import { resolveMx } from "node:dns/promises";
import { inboundDomain, inboundRegion, inboundSes, replyAddress, replyDomainsAvailable } from "./ses-inbound";
import type { MailAttachment } from "./attachments";
import { renderEmailHtml, type EmailDesign } from "./email-design";
import { cleanDesign } from "./email-html";
import { appOrigin } from "./trigger-links";
import { emailLogoSrc, footerAddress, renderMarketingFooterHtml, renderMarketingFooterText } from "./email-footer";
import { layoutFromPlain, type EmailPresentation } from "./email-layout";
import { unsubscribeUrls } from "./unsubscribe-links";

type Scope = { agencyId: string; subAccountId: string; userId: string };
type Run = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;

export type EmailProvider = "builtin_ses" | "custom_smtp";

/** The SES client from env, or null when the AWS keys aren't set. */
export const defaultSes = (): SesApi | null => {
  const cfg = sesConfig();
  return cfg ? sesApi(cfg) : null;
};

/** Built-in sending is on once SES keys and a configuration set (for bounce/complaint events) are set. */
export const builtinEmailReady = () => !!sesConfig()?.configurationSet;

// ── Settings (as the user, RLS) ─────────────────────────────────────────────────────────

type SettingsRow = {
  provider: EmailProvider;
  domain_id: string | null;
  from_local: string | null;
  from_name: string | null;
  reply_to: string | null;
  physical_address: string | null;
  fallback_local: string;
  paused_at: Date | string | null;
  pause_reason: string | null;
  inbound_replies: boolean;
  inbound_forward_to: string | null;
  inbound_create_contacts: boolean;
};

export async function getEmailSettings(tx: UserTx, subAccountId: string) {
  let row: SettingsRow | undefined;
  try {
    [row] = await tx.execute<SettingsRow>(sql`select * from app.email_settings_for(${subAccountId}::uuid)`);
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("You don't have access to email settings here.");
    throw error;
  }
  if (!row) throw new UserFacingError("Account not found.");
  const [shared] = await tx.execute<{ domain: string | null }>(sql`select app.email_shared_domain(${subAccountId}::uuid) as domain`);
  return {
    provider: row.provider,
    domainId: row.domain_id,
    fromLocal: row.from_local,
    fromName: row.from_name,
    replyTo: row.reply_to,
    physicalAddress: row.physical_address,
    fallbackAddress: `${row.fallback_local}@${shared?.domain ?? sharedEmailDomain()}`,
    /** The agency's shared domain, when the agency has set one (else the platform's is used). */
    agencyDomain: shared?.domain ?? null,
    pausedAt: row.paused_at ? new Date(row.paused_at) : null,
    pauseReason: row.pause_reason,
    /** Replies through Amazon SES receiving: available once SES_INBOUND_DOMAIN is set. */
    inbound: {
      available: !!inboundDomain(),
      enabled: row.inbound_replies,
      forwardTo: row.inbound_forward_to,
      createContacts: row.inbound_create_contacts,
      /** The account's reply address (emails to contacts get one naming the contact). */
      accountAddress: replyAddress({ kind: "account", subAccountId }),
    },
  };
}

export const emailInboundInput = z.object({
  enabled: z.boolean(),
  forwardTo: z.union([z.literal(""), z.email("Enter a valid email address to forward to").max(200)]).default(""),
  createContacts: z.boolean().default(false),
});

/** Admins choose whether replies come back into Conversations (SES receiving), a forwarding copy, and new contacts. */
export async function saveEmailInbound(tx: UserTx, subAccountId: string, input: z.input<typeof emailInboundInput>) {
  const d = emailInboundInput.parse(input);
  await getEmailSettings(tx, subAccountId); // creates the row if needed
  const rows = await tx
    .update(emailSettings)
    .set({ inboundReplies: d.enabled, inboundForwardTo: d.forwardTo.toLowerCase() || null, inboundCreateContacts: d.createContacts })
    .where(eq(emailSettings.subAccountId, subAccountId))
    .returning({ id: emailSettings.subAccountId });
  if (!rows.length) throw new UserFacingError("Only admins can change email settings.");
}

const optional = <T extends z.ZodType>(s: T) => z.union([z.literal(""), s]).default("");

export const emailSettingsInput = z.object({
  provider: z.enum(["builtin_ses", "custom_smtp"]),
  domainId: optional(z.string().uuid()),
  fromLocal: optional(z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9._+-]{0,63}$/, "Use letters, numbers, dots or dashes before the @ (like hello)")),
  fromName: z.string().trim().max(100).default(""),
  replyTo: optional(z.email("Enter a valid reply-to address").max(200)),
  physicalAddress: z.string().trim().max(300).default(""),
});

export async function saveEmailSettings(tx: UserTx, subAccountId: string, input: z.input<typeof emailSettingsInput>) {
  const d = emailSettingsInput.parse(input);
  await getEmailSettings(tx, subAccountId); // creates the row if needed
  if (d.provider === "custom_smtp") {
    const [ch] = await tx.select({ id: messagingChannels.id }).from(messagingChannels).where(and(eq(messagingChannels.subAccountId, subAccountId), eq(messagingChannels.kind, "email")));
    if (!ch) throw new UserFacingError("Connect your own email account (SMTP) under Conversations → Channels first.");
  }
  if (d.domainId) {
    const [dom] = await tx.select({ status: sendingDomains.status }).from(sendingDomains).where(and(eq(sendingDomains.subAccountId, subAccountId), eq(sendingDomains.id, d.domainId)));
    if (!dom) throw new UserFacingError("Pick one of your sending domains.");
    if (dom.status !== "verified") throw new UserFacingError("That domain isn't verified yet. Add the DNS records, then press Verify.");
    if (!d.fromLocal) throw new UserFacingError("Enter the part before the @ for your from address (like hello).");
  }
  const rows = await tx
    .update(emailSettings)
    .set({
      provider: d.provider,
      domainId: d.domainId || null,
      // Kept without a domain too: a newly verified domain then sends from this address (app.set_sending_domain_status).
      fromLocal: d.fromLocal || null,
      fromName: d.fromName || null,
      replyTo: d.replyTo || null,
      physicalAddress: d.physicalAddress || null,
    })
    .where(eq(emailSettings.subAccountId, subAccountId))
    .returning({ id: emailSettings.subAccountId });
  if (!rows.length) throw new UserFacingError("Only admins can change email settings.");
}

/** Switching SMTP on or off from the Channels page keeps the provider in step. */
export async function setEmailProvider(tx: UserTx, subAccountId: string, provider: EmailProvider) {
  await getEmailSettings(tx, subAccountId);
  await tx.update(emailSettings).set({ provider }).where(eq(emailSettings.subAccountId, subAccountId));
}

/** Agency staff resume built-in sending after an automatic pause. */
export async function resumeEmailSending(tx: UserTx, subAccountId: string) {
  try {
    await tx.execute(sql`select app.resume_email_sending(${subAccountId}::uuid)`);
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only your agency can resume sending.");
    throw error;
  }
}

// ── Sending domains ─────────────────────────────────────────────────────────────────────

const DOMAIN = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export function normalizeDomain(raw: string) {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, "")
    .replace(/^[^@]*@/, "")
    .replace(/[/?#].*$/, "")
    .replace(/\.$/, "");
}

const sesRegion = () => sesConfig()?.region ?? process.env.AWS_SES_REGION ?? "ap-south-1";

/** Normalises and checks a domain someone wants to send from. */
function checkedDomain(rawDomain: string) {
  const domain = normalizeDomain(rawDomain);
  if (!DOMAIN.test(domain) || domain.length > 253) throw new UserFacingError("Enter a domain like yourclinic.in");
  // The registrable part (asrmediapro.com; for a mail.example.co.in, example.co.in, not every .co.in domain).
  const platform = registrableDomain(sharedEmailDomain());
  if (domain === platform || domain.endsWith(`.${platform}`)) throw new UserFacingError("That domain belongs to the platform. Use your own domain.");
  if (domain.startsWith("reply.")) throw new UserFacingError("reply.<domain> is kept for replies. Add the domain itself (or another subdomain such as mail.yourclinic.in).");
  return domain;
}

/** Creates the SES identity (Easy DKIM) and its MAIL FROM subdomain; undoes the row if SES refuses. */
async function createSesIdentity(ses: SesApi, domain: string, undo: () => Promise<unknown>) {
  let tokens: string[];
  try {
    tokens = (await ses.createDomain(domain)).dkimTokens;
  } catch (error) {
    await undo();
    throw new UserFacingError(`Amazon SES couldn't add the domain: ${(error as Error).message.slice(0, 200)}`);
  }
  const mailFrom = mailFromFor(domain);
  try {
    await ses.setMailFrom(domain, mailFrom);
  } catch (error) {
    console.warn("SES mail-from setup failed", (error as Error).message);
  }
  return { tokens, mailFrom };
}

export async function listSendingDomains(tx: UserTx, subAccountId: string) {
  const region = sesRegion();
  const rows = await tx.select().from(sendingDomains).where(eq(sendingDomains.subAccountId, subAccountId)).orderBy(asc(sendingDomains.createdAt));
  return rows.map((d) => ({ ...d, records: domainDnsRecords(d.domain, d.dkimTokens, region, d.mailFromDomain) as SesDnsRecord[], reply: replyView(d) }));
}

export async function addSendingDomain(tx: UserTx, scope: Scope, rawDomain: string, ses: SesApi | null = defaultSes()) {
  const domain = checkedDomain(rawDomain);
  if (!ses) throw new UserFacingError("The built-in email service isn't set up yet.");
  let id: string;
  try {
    const [row] = await tx
      .insert(sendingDomains)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, domain, createdBy: scope.userId })
      .returning({ id: sendingDomains.id });
    id = row!.id;
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only admins can add sending domains.");
    if (isUniqueViolation(error)) throw new UserFacingError("That domain has already been added (here, in another account or by your agency).");
    throw error;
  }
  const { tokens, mailFrom } = await createSesIdentity(ses, domain, () => tx.delete(sendingDomains).where(eq(sendingDomains.id, id)));
  await tx.execute(sql`select app.set_sending_domain_tokens(${id}::uuid, ${pgTextArray(tokens)}::text[], ${mailFrom})`);
  return { id, domain };
}

const pgTextArray = (a: string[]) => `{${a.map((x) => `"${x.replace(/["\\]/g, "")}"`).join(",")}}`;

export async function removeSendingDomain(tx: UserTx, subAccountId: string, id: string, ses: SesApi | null = defaultSes(), replySes: SesApi | null = inboundSes()) {
  const rows = await tx
    .delete(sendingDomains)
    .where(and(eq(sendingDomains.subAccountId, subAccountId), eq(sendingDomains.id, id)))
    .returning({ domain: sendingDomains.domain, replyStatus: sendingDomains.replyStatus });
  if (!rows.length) throw new UserFacingError("Only admins can remove sending domains.");
  try {
    await ses?.deleteDomain(rows[0]!.domain);
  } catch (error) {
    console.warn("SES identity delete failed", (error as Error).message);
  }
  if (rows[0]!.replyStatus) await deleteReplyIdentity(replySes, rows[0]!.domain);
}

/** Reads the domain's state from SES and stores it (server side). */
export async function checkSendingDomain(tx: UserTx, id: string, domain: string, ses: SesApi, owner: "account" | "agency" = "account") {
  let status: "pending" | "verified" | "failed" = "pending";
  let mailFrom: string | null = null;
  let error: string | null = null;
  try {
    const identity = await ses.getDomain(domain);
    if (!identity) {
      status = "failed";
      error = "This domain isn't in Amazon SES any more. Remove it and add it again.";
    } else {
      mailFrom = identity.mailFromStatus;
      if (identity.verified && identity.dkimStatus === "SUCCESS") status = "verified";
      else if (identity.dkimStatus === "FAILED") {
        status = "failed";
        error = "The DKIM records weren't found within 72 hours. Check them, then remove and add the domain again.";
      } else if (identity.dkimStatus === "TEMPORARY_FAILURE") error = "Amazon SES couldn't read the DKIM records just now. It will keep trying.";
    }
  } catch (e) {
    error = e instanceof SesError ? `Amazon SES: ${e.message.slice(0, 200)}` : "Couldn't reach Amazon SES. It will try again.";
  }
  if (owner === "agency") await tx.execute(sql`select app.set_agency_sending_domain_status(${id}::uuid, ${status}, ${mailFrom}, ${error})`);
  else await tx.execute(sql`select app.set_sending_domain_status(${id}::uuid, ${status}, ${mailFrom}, ${error})`);
  return { status, mailFromStatus: mailFrom, error };
}

/** Background check of domains waiting for DNS (from the jobs tick), and of their reply subdomains. */
export async function runSendingDomainChecks(run: Run, ses: SesApi | null = defaultSes(), replySes: SesApi | null = inboundDomain() ? inboundSes() : null, deps: ReplyCheckDeps = {}) {
  if (!ses) return 0;
  const due = await run((tx) => tx.execute<{ id: string; domain: string }>(sql`select * from app.sending_domains_to_check(20)`));
  for (const d of due) await run((tx) => checkSendingDomain(tx, d.id, d.domain, ses));
  const agencyDue = await run((tx) => tx.execute<{ id: string; domain: string }>(sql`select * from app.agency_sending_domains_to_check(10)`));
  for (const d of agencyDue) await run((tx) => checkSendingDomain(tx, d.id, d.domain, ses, "agency"));
  let replies = 0;
  if (replySes) {
    const replyDue = await run((tx) => tx.execute<{ owner: ReplyOwner; id: string; domain: string }>(sql`select * from app.reply_domains_to_check(20)`));
    for (const d of replyDue) await run((tx) => checkReplyDomain(tx, d.owner, d.id, d.domain, replySes, deps));
    replies = replyDue.length;
  }
  return due.length + agencyDue.length + replies;
}

// ── Replies at reply.<domain> (SES receiving on the client's or agency's own domain) ──────────

export type ReplyOwner = "account" | "agency";
export type ReplyCheckDeps = { resolveMx?: (host: string) => Promise<{ exchange: string; priority: number }[]> };

type ReplyColumns = { domain: string; replyStatus: string | null; replyDkimTokens: string[]; replyError: string | null; replyCheckedAt: Date | null };

/** Replies at reply.<domain> as people (and AI tools) see them, or null while they're off. */
function replyView(d: ReplyColumns) {
  if (!d.replyStatus) return null;
  const status = d.replyStatus as "pending" | "verified" | "failed";
  return {
    domain: replySubdomain(d.domain),
    status,
    error: d.replyError,
    checkedAt: d.replyCheckedAt,
    nextStep:
      status === "verified"
        ? null
        : status === "failed"
          ? "Check the reply records, then turn replies on this domain off and on again."
          : "Add the reply records (MX and DKIM) where the domain's DNS is managed, then verify. Checks also run every 10 minutes.",
    dnsRecords: replyDnsRecords(d.domain, d.replyDkimTokens, inboundRegion()),
  };
}

async function deleteReplyIdentity(replySes: SesApi | null, domain: string) {
  try {
    await replySes?.deleteDomain(replySubdomain(domain));
  } catch (error) {
    console.warn("SES reply identity delete failed", (error as Error).message);
  }
}

/**
 * Turns replies at reply.<domain> on or off for a sending domain of a client account ("account", its admins)
 * or of an agency ("agency", white_label.manage). On: SES creates reply.<domain> as an identity in the receiving
 * region (its DKIM CNAMEs and an MX record go in the domain's DNS); once the tick (or "Verify now") sees it verified
 * and the MX in place, emails sent from the domain carry Reply-To addresses on it. Off: emails go back to the
 * platform's reply address and the identity is removed.
 */
export async function setSendingDomainReplies(tx: UserTx, owner: ReplyOwner, domainId: string, on: boolean, replySes: SesApi | null = inboundSes()) {
  const table = owner === "agency" ? agencySendingDomains : sendingDomains;
  const [d] = await tx.select({ domain: table.domain, replyStatus: table.replyStatus }).from(table).where(eq(table.id, domainId));
  if (!d) throw new UserFacingError("Domain not found.");
  const fn = sql.raw(owner === "agency" ? "app.set_agency_reply_domain" : "app.set_reply_domain");
  const save = async (state: boolean, tokens: string[]) => {
    try {
      await tx.execute(sql`select ${fn}(${domainId}::uuid, ${state}, ${pgTextArray(tokens)}::text[])`);
    } catch (error) {
      if (isPermissionDenied(error)) throw new UserFacingError(owner === "agency" ? "Only the agency owner can change this." : "Only admins can change this.");
      throw error;
    }
  };
  if (!on) {
    if (!d.replyStatus) return { on: false as const, replyDomain: null };
    await save(false, []);
    await deleteReplyIdentity(replySes, d.domain);
    return { on: false as const, replyDomain: null };
  }
  if (!inboundDomain()) throw new UserFacingError("Replies into Conversations (Amazon SES receiving) aren't set up on this platform yet.");
  if (!replySes) throw new UserFacingError("The built-in email service isn't set up yet.");
  const reply = replySubdomain(d.domain);
  if (d.replyStatus && d.replyStatus !== "failed") return { on: true as const, replyDomain: reply };
  await save(true, []); // checks permission before SES is asked
  let tokens: string[];
  try {
    if (d.replyStatus === "failed") await replySes.deleteDomain(reply).catch(() => {});
    tokens = (await replySes.createDomain(reply)).dkimTokens;
  } catch (error) {
    throw new UserFacingError(`Amazon SES couldn't add ${reply}: ${(error as Error).message.slice(0, 200)}`);
  }
  await save(true, tokens);
  return { on: true as const, replyDomain: reply };
}

/** Whether reply.<domain>'s MX points at SES receiving in this region (null when DNS couldn't be read). */
async function replyMxInPlace(domain: string, region: string, lookup: NonNullable<ReplyCheckDeps["resolveMx"]>): Promise<boolean | null> {
  try {
    const mx = await lookup(replySubdomain(domain));
    return mx.some((r) => r.exchange.toLowerCase().replace(/\.$/, "") === `inbound-smtp.${region}.amazonaws.com`);
  } catch (error) {
    const code = (error as { code?: string }).code;
    return code === "ENOTFOUND" || code === "ENODATA" ? false : null;
  }
}

/** Reads reply.<domain>'s identity from SES (receiving region) and its MX record, and stores the result (server side). */
export async function checkReplyDomain(tx: UserTx, owner: ReplyOwner, id: string, domain: string, replySes: SesApi, deps: ReplyCheckDeps = {}) {
  const reply = replySubdomain(domain);
  let status: "pending" | "verified" | "failed" = "pending";
  let error: string | null = null;
  try {
    const identity = await replySes.getDomain(reply);
    if (!identity) {
      status = "failed";
      error = `${reply} isn't in Amazon SES any more. Turn replies on this domain off and on again.`;
    } else if (identity.dkimStatus === "FAILED") {
      status = "failed";
      error = "The reply DKIM records weren't found within 72 hours. Check them, then turn replies off and on again.";
    } else if (identity.dkimStatus === "SUCCESS") {
      const mx = await replyMxInPlace(domain, inboundRegion(), deps.resolveMx ?? resolveMx);
      if (mx) status = "verified";
      else error = mx === false ? `Add the MX record for ${reply} (priority 10, value inbound-smtp.${inboundRegion()}.amazonaws.com).` : "Couldn't read the MX record just now. It will try again.";
    } else if (identity.dkimStatus === "TEMPORARY_FAILURE") error = "Amazon SES couldn't read the reply DKIM records just now. It will keep trying.";
  } catch (e) {
    error = e instanceof SesError ? `Amazon SES: ${e.message.slice(0, 200)}` : "Couldn't reach Amazon SES. It will try again.";
  }
  await tx.execute(sql`select app.set_reply_domain_status(${owner}, ${id}::uuid, ${status}, ${error})`);
  return { status, error };
}

// ── Overview, partial updates and "Verify now" (the settings page and the MCP tools) ──────────

type ListedDomain = Awaited<ReturnType<typeof listSendingDomains>>[number];

/** One sending domain as people (and AI tools) see it: status, whether it's in use, the DNS records and what to do next. */
function domainView(d: ListedDomain, inUseId: string | null) {
  const nextStep =
    d.status === "verified"
      ? d.mailFromStatus === "SUCCESS"
        ? null
        : "Verified. Add the MAIL FROM records (MX and SPF) too, for the best delivery."
      : d.status === "failed"
        ? "Check the DKIM records, then remove the domain and add it again."
        : "Add the DNS records where the domain's DNS is managed, then verify. Checks also run every 10 minutes for 3 days.";
  return {
    id: d.id,
    domain: d.domain,
    status: d.status as "pending" | "verified" | "failed",
    inUse: d.id === inUseId && d.status === "verified",
    mailFromDomain: d.mailFromDomain,
    mailFromStatus: d.mailFromStatus,
    lastError: d.lastError,
    lastCheckedAt: d.lastCheckedAt,
    verifiedAt: d.verifiedAt,
    nextStep,
    dnsRecords: d.records,
    /** Replies at reply.<domain> (null while off). */
    replies: d.reply,
  };
}

/** Email settings plus the account's sending domains and the address emails go out from right now. */
export async function emailSendingOverview(tx: UserTx, subAccountId: string) {
  const settings = await getEmailSettings(tx, subAccountId);
  const domains = await listSendingDomains(tx, subAccountId);
  const ownDomain = domains.find((d) => d.id === settings.domainId && d.status === "verified");
  const builtin = settings.provider === "builtin_ses";
  const [smtp] = builtin ? [] : await tx.select({ address: messagingChannels.address }).from(messagingChannels).where(and(eq(messagingChannels.subAccountId, subAccountId), eq(messagingChannels.kind, "email")));
  const usingOwnDomain = builtin && !!ownDomain && !!settings.fromLocal;
  return {
    provider: settings.provider,
    /** The from address of emails to contacts (automations, funnels, bookings, broadcasts). */
    sendingFrom: builtin ? (usingOwnDomain ? `${settings.fromLocal}@${ownDomain!.domain}` : settings.fallbackAddress) : (smtp?.address ?? null),
    usingOwnDomain,
    fallbackAddress: settings.fallbackAddress,
    domainId: settings.domainId,
    fromLocal: settings.fromLocal,
    fromName: settings.fromName,
    replyTo: settings.replyTo,
    physicalAddress: settings.physicalAddress,
    builtinReady: builtinEmailReady(),
    pausedAt: settings.pausedAt,
    pauseReason: settings.pauseReason,
    inbound: settings.inbound,
    /** Whether replies at reply.<domain> can be turned on (SES receiving is set up on the platform). */
    replyDomainsAvailable: replyDomainsAvailable(),
    domains: domains.map((d) => domainView(d, settings.domainId)),
  };
}

export type EmailSettingsPatch = {
  provider?: EmailProvider;
  /** A verified domain of this account, or null for the shared address. */
  domainId?: string | null;
  fromLocal?: string | null;
  fromName?: string | null;
  replyTo?: string | null;
  physicalAddress?: string | null;
};

/** Changes only the given settings (the rest stay), with the same checks as the settings page. */
export async function updateEmailSettings(tx: UserTx, subAccountId: string, patch: EmailSettingsPatch) {
  const cur = await getEmailSettings(tx, subAccountId);
  let domainId = patch.domainId === undefined ? cur.domainId : patch.domainId;
  // A domain that stopped being verified isn't kept by an unrelated change (sending already uses the shared address).
  if (patch.domainId === undefined && domainId) {
    const [dom] = await tx.select({ status: sendingDomains.status }).from(sendingDomains).where(and(eq(sendingDomains.subAccountId, subAccountId), eq(sendingDomains.id, domainId)));
    if (dom?.status !== "verified") domainId = null;
  }
  const pick = (v: string | null | undefined, old: string | null) => (v === undefined ? (old ?? "") : (v ?? ""));
  await saveEmailSettings(tx, subAccountId, {
    provider: patch.provider ?? cur.provider,
    domainId: domainId ?? "",
    fromLocal: pick(patch.fromLocal, cur.fromLocal),
    fromName: pick(patch.fromName, cur.fromName),
    replyTo: pick(patch.replyTo, cur.replyTo),
    physicalAddress: pick(patch.physicalAddress, cur.physicalAddress),
  });
}

/** "Verify now": the domain is found as the person (RLS), then SES is asked and the result stored server side. */
export async function verifySendingDomainNow(
  asPerson: Run,
  service: Run,
  subAccountId: string,
  domainId: string,
  ses: SesApi | null = defaultSes(),
  replySes: SesApi | null = inboundSes(),
  deps: ReplyCheckDeps = {},
) {
  const domain = (await asPerson((tx) => listSendingDomains(tx, subAccountId))).find((d) => d.id === domainId);
  if (!domain) throw new UserFacingError("Domain not found.");
  if (!ses) throw new UserFacingError("The built-in email service isn't set up yet.");
  const result = await service((tx) => checkSendingDomain(tx, domain.id, domain.domain, ses));
  if (domain.replyStatus && replySes) await service((tx) => checkReplyDomain(tx, "account", domain.id, domain.domain, replySes, deps));
  const overview = await asPerson((tx) => emailSendingOverview(tx, subAccountId));
  return { result, overview, domain: overview.domains.find((d) => d.id === domainId) ?? null };
}

/**
 * "Verify now" on an agency sending domain: found as the person (RLS), then SES's verdict stored server side for the
 * domain and, when replies are on, for reply.<domain>.
 */
export async function verifyAgencySendingDomainNow(
  asPerson: Run,
  service: Run,
  agencyId: string,
  domainId: string,
  ses: SesApi | null = defaultSes(),
  replySes: SesApi | null = inboundSes(),
  deps: ReplyCheckDeps = {},
) {
  const domain = (await asPerson((tx) => listAgencySendingDomains(tx, agencyId))).find((d) => d.id === domainId);
  if (!domain) throw new UserFacingError("Domain not found.");
  if (!ses) throw new UserFacingError("The built-in email service isn't set up yet.");
  const result = await service((tx) => checkSendingDomain(tx, domain.id, domain.domain, ses, "agency"));
  const reply = domain.replyStatus && replySes ? await service((tx) => checkReplyDomain(tx, "agency", domain.id, domain.domain, replySes, deps)) : null;
  const after = (await asPerson((tx) => listAgencySendingDomains(tx, agencyId))).find((d) => d.id === domainId) ?? null;
  return { result, reply, domain: after };
}

// ── Agency sending domains (shared by the agency's client accounts) ────────────────────

/** The agency's domains with their DNS records (its team, RLS). */
export async function listAgencySendingDomains(tx: UserTx, agencyId: string) {
  const region = sesRegion();
  const rows = await tx.select().from(agencySendingDomains).where(eq(agencySendingDomains.agencyId, agencyId)).orderBy(asc(agencySendingDomains.createdAt));
  return rows.map((d) => ({ ...d, records: domainDnsRecords(d.domain, d.dkimTokens, region, d.mailFromDomain) as SesDnsRecord[], reply: replyView(d) }));
}

export async function addAgencySendingDomain(tx: UserTx, scope: { agencyId: string; userId: string }, rawDomain: string, ses: SesApi | null = defaultSes()) {
  const domain = checkedDomain(rawDomain);
  if (!ses) throw new UserFacingError("The built-in email service isn't set up yet.");
  let id: string;
  try {
    const [row] = await tx.insert(agencySendingDomains).values({ agencyId: scope.agencyId, domain, createdBy: scope.userId }).returning({ id: agencySendingDomains.id });
    id = row!.id;
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only the agency owner can add sending domains.");
    if (isUniqueViolation(error)) throw new UserFacingError("That domain has already been added (here or in a client account).");
    throw error;
  }
  const { tokens, mailFrom } = await createSesIdentity(ses, domain, () => tx.delete(agencySendingDomains).where(eq(agencySendingDomains.id, id)));
  await tx.execute(sql`select app.set_agency_sending_domain_tokens(${id}::uuid, ${pgTextArray(tokens)}::text[], ${mailFrom})`);
  return { id, domain };
}

export async function removeAgencySendingDomain(tx: UserTx, agencyId: string, id: string, ses: SesApi | null = defaultSes(), replySes: SesApi | null = inboundSes()) {
  const rows = await tx
    .delete(agencySendingDomains)
    .where(and(eq(agencySendingDomains.agencyId, agencyId), eq(agencySendingDomains.id, id)))
    .returning({ domain: agencySendingDomains.domain, replyStatus: agencySendingDomains.replyStatus });
  if (!rows.length) throw new UserFacingError("Only the agency owner can remove sending domains.");
  try {
    await ses?.deleteDomain(rows[0]!.domain);
  } catch (error) {
    console.warn("SES identity delete failed", (error as Error).message);
  }
  if (rows[0]!.replyStatus) await deleteReplyIdentity(replySes, rows[0]!.domain);
}

/** Makes a verified agency domain the one client accounts share (or none, with null). */
export async function setAgencyDefaultSendingDomain(tx: UserTx, agencyId: string, id: string | null) {
  try {
    await tx.execute(sql`select app.set_agency_default_sending_domain(${agencyId}::uuid, ${id}::uuid)`);
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only the agency owner can change this.");
    if ((error as { cause?: { code?: string } }).cause?.code === "22023") throw new UserFacingError("Pick a verified domain.");
    throw error;
  }
}

// ── Sending (server side, withService) ──────────────────────────────────────────────────

export type EmailToSend = {
  /** The messages row this send belongs to (null for a test email). */
  messageId: string | null;
  subAccountId: string;
  to: string;
  /** Copies (inbox emails): Cc is shown to everyone, Bcc isn't. Addresses that bounced or complained before are left out. */
  cc?: string[];
  bcc?: string[];
  subject: string;
  body: string;
  headers?: Record<string, string>;
  /** Marketing (broadcasts, automation emails): unsubscribe link, postal address and one-click headers. */
  marketing?: { contactId: string; origin?: string | null; publicOrigin?: string | null };
  /** A test email the admin asked for: allowed before deliverability events are set up. */
  test?: boolean;
  /** Files (bytes) to attach. */
  attachments?: MailAttachment[];
  /** A designed email, merge tags already filled: sent as HTML (with `body` as the text version). */
  design?: EmailDesign;
  /** Structured card for an app-written email (details, button). The stored text stays `body`. */
  presentation?: EmailPresentation | null;
  /** From the member portal: the portal's name, logos and brand colour (app.portal_look; docs/COURSES.md "Portal branding"). */
  portal?: boolean;
};

export type EmailDeps = {
  ses?: SesApi | null;
  transport?: TransportFactory;
  /** Override AWS_SES_TENANTS (tests). */
  tenants?: boolean;
};

/** The SES identity behind the shared alias domain (the domain itself, or a verified parent: AWS_SES_SHARED_IDENTITY). */
const sharedIdentity = () => (process.env.AWS_SES_SHARED_IDENTITY ?? "").trim().toLowerCase() || sharedEmailDomain();

/** A domain and its parents, nearest first (mail.x.com: mail.x.com, x.com). SES sends from a subdomain with a verified parent's identity. */
export const sesIdentityCandidates = (domain: string) => {
  const parts = domain.trim().toLowerCase().split(".").filter(Boolean);
  return parts.slice(0, -1).map((_, i) => parts.slice(i).join("."));
};

/** The SES identity a domain sends with: the domain itself if SES has it verified, else its nearest verified parent. */
async function sesIdentityFor(ses: SesApi, domain: string) {
  for (const d of sesIdentityCandidates(domain)) if ((await ses.getDomain(d))?.verified) return d;
  return domain;
}

/**
 * The client account's SES tenant, with the identity and configuration set this send uses associated
 * with it (created and associated on first use, remembered in email_settings). Null when tenants are
 * off or SES refused: the email then goes out without a tenant rather than not at all.
 * The identity is the one SES has: for mail.asrmediapro.com with only asrmediapro.com verified, that parent
 * (looked up only while it isn't associated yet, so normal sends make no SES calls).
 */
async function tenantFor(tx: UserTx, ses: SesApi, m: { subAccountId: string; agencyId: string; identity: string; configurationSet: string | null }) {
  if (!ses.ensureTenant || !ses.resourceArn) return null;
  const arn = ses.resourceArn;
  const name = sesTenantName(m.subAccountId);
  try {
    const [state] = await tx.execute<{ tenant: string | null; resources: string[] | null }>(sql`select * from app.email_tenant_state(${m.subAccountId}::uuid)`);
    const have = new Set(state?.tenant === name ? (state.resources ?? []) : []);
    const known = (await Promise.all(sesIdentityCandidates(m.identity).map((d) => arn("identity", d)))).find((a) => have.has(a));
    const identityArn = known ?? (await arn("identity", await sesIdentityFor(ses, m.identity)));
    const needed = [identityArn, ...(m.configurationSet ? [await arn("configuration-set", m.configurationSet)] : [])];
    const missing = needed.filter((arn) => !have.has(arn));
    if (missing.length || state?.tenant !== name) {
      await ses.ensureTenant(name, missing, { sub_account_id: m.subAccountId, agency_id: m.agencyId });
      await tx.execute(sql`select app.email_tenant_record(${m.subAccountId}::uuid, ${name}, ${pgTextArray(missing)}::text[])`);
    }
    return name;
  } catch (error) {
    console.warn("SES tenant setup failed; sending without a tenant", error instanceof Error ? error.message : error);
    return null;
  }
}

type SenderRow = {
  provider: EmailProvider;
  from_local: string | null;
  domain: string | null;
  from_name: string | null;
  reply_to: string | null;
  physical_address: string | null;
  fallback_local: string;
  paused: boolean;
  pause_reason: string | null;
  suppressed: boolean;
  business_name: string;
  agency_id: string;
  /** The agency's shared domain (verified), or null for the platform's. */
  shared_domain?: string | null;
  /** The agency's plan and this month's built-in sends (agency, account) and the account's cap. */
  plan?: string;
  agency_month_sent?: number;
  account_month_sent?: number;
  monthly_cap?: number | null;
};

/** The contact with the recipient's address, and whether replies come back through SES receiving (app.email_reply_target). */
type ReplyTarget = { contact_id: string | null; inbound_replies: boolean };

/**
 * Where replies to a built-in email go: the signed reply address on the receiving domain (naming the
 * contact, else the account) when inbound email is set up and the account uses it; else the account's
 * reply-to (e.g. a mailbox read over IMAP).
 */
export function builtinReplyTo(s: Pick<SenderRow, "reply_to" | "from_name" | "business_name"> & Partial<ReplyTarget>, subAccountId: string, domain = inboundDomain()) {
  if (!domain || s.inbound_replies === false) return s.reply_to;
  const address = replyAddress(s.contact_id ? { kind: "contact", contactId: s.contact_id } : { kind: "account", subAccountId }, domain);
  return address ? `${quoteName(s.from_name ?? s.business_name)} <${address}>` : s.reply_to;
}

/** Why built-in email can't go out this month (the plan's allowance or the agency's cap for the account), or null. */
export function builtinEmailLimitError(s: Pick<SenderRow, "plan" | "agency_month_sent" | "account_month_sent" | "monthly_cap">): string | null {
  const plan = planOf(s.plan);
  const allowance = plan.email;
  const n = (x: number) => x.toLocaleString("en-IN");
  if (allowance !== null && Number(s.agency_month_sent ?? 0) >= allowance) {
    return `This month's built-in email allowance (${n(allowance)} on the ${plan.label} plan) is used up. Your agency can upgrade, or send through your own email account.`;
  }
  if (s.monthly_cap && Number(s.account_month_sent ?? 0) >= s.monthly_cap) {
    return `This account's monthly email limit (${n(s.monthly_cap)}), set by your agency, is reached.`;
  }
  return null;
}

type ChannelRow = { address: string; display_name: string | null; settings: Record<string, unknown>; encrypted_secret: string };

const quoteName = (name: string) => `"${name.replace(/["\\\r\n]/g, "").slice(0, 100)}"`;

/** The footer and headers marketing email must carry (CAN-SPAM, Gmail/Yahoo bulk-sender rules). */
export function marketingCompliance(body: string, opts: { origin: string | null; contactId: string; postalAddress: string | null; businessName: string; logoUrl?: string | null; logoDarkUrl?: string | null }) {
  if (!opts.origin) return { body, headers: {} as Record<string, string>, footerHtml: undefined as string | undefined };
  const links = unsubscribeUrls(opts.origin, opts.contactId);
  const content = { businessName: opts.businessName, address: footerAddress(opts.postalAddress), unsubscribeUrl: links.page, logoUrl: opts.logoUrl, logoDarkUrl: opts.logoDarkUrl };
  return {
    body: `${body.trimEnd()}\n\n${renderMarketingFooterText(content)}`,
    headers: { "List-Unsubscribe": `<${links.oneClick}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
    footerHtml: renderMarketingFooterHtml(content),
  };
}

/**
 * Runs one read in a savepoint. A denied query aborts the Postgres transaction even after a
 * catch, and the driver remembers the error, so a failed lookup must roll back to the savepoint
 * before the send continues. Undefined means the lookup itself failed.
 */
async function readInSavepoint<T>(tx: UserTx, fn: (inner: UserTx) => Promise<T>): Promise<T | undefined> {
  try {
    return await tx.transaction(fn);
  } catch {
    return undefined;
  }
}

/**
 * The sub-account's own logos (https only): the normal one and the optional dark-mode one. Never the agency's.
 * app_service reads them through app.sub_account_email_logos (else the older app.sub_account_email_logo, else the
 * table). A missing function must not abort the send.
 */
async function subAccountLogos(tx: UserTx, subAccountId: string): Promise<{ light: string | null; dark: string | null }> {
  const both = await readInSavepoint(tx, async (inner) => {
    const [row] = await inner.execute<{ logo: string | null; logo_dark: string | null }>(sql`select * from app.sub_account_email_logos(${subAccountId}::uuid)`);
    return { light: emailLogoSrc(row?.logo), dark: emailLogoSrc(row?.logo_dark) };
  });
  if (both !== undefined) return both;
  const fromFn = await readInSavepoint(tx, async (inner) => {
    const [row] = await inner.execute<{ logo: string | null }>(sql`select app.sub_account_email_logo(${subAccountId}::uuid) as logo`);
    return emailLogoSrc(row?.logo);
  });
  if (fromFn !== undefined) return { light: fromFn, dark: null };
  const fromTable = await readInSavepoint(tx, async (inner) => {
    const [row] = await inner.select({ logoUrl: taxProfiles.logoUrl }).from(taxProfiles).where(eq(taxProfiles.subAccountId, subAccountId)).limit(1);
    return emailLogoSrc(row?.logoUrl);
  });
  return { light: fromTable ?? null, dark: null };
}

/**
 * The member portal's look for its emails (app.portal_look, app_service: portal emails are sent withService): name,
 * https logos and the brand colour. Undefined or null keeps the account's usual email look; a missing function must not
 * abort the send.
 */
async function portalEmailLook(tx: UserTx, subAccountId: string) {
  const row = await readInSavepoint(tx, async (inner) => {
    const [r] = await inner.execute<{ l: { name: string | null; logo_url: string | null; logo_dark_url: string | null; brand_color: string | null } | null }>(
      sql`select app.portal_look(${subAccountId}::uuid, false) as l`,
    );
    return r?.l ?? null;
  });
  if (!row) return null;
  const color = row.brand_color && /^#[0-9a-f]{6}$/i.test(row.brand_color) ? row.brand_color : null;
  return { name: row.name ? oneLine(row.name) : null, logo: emailLogoSrc(row.logo_url), logoDark: emailLogoSrc(row.logo_dark_url), color };
}

/** Collapses runs of spaces, tabs and line breaks into one space. */
export const oneLine = (v: string) => v.replace(/\s+/g, " ").trim();

export type EmailResult = { ok: true; providerId: string | null; via: EmailProvider; from: string } | { ok: false; error: string };

/** Sends one email for a sub-account with its chosen service. Never throws for delivery problems. */
export async function deliverEmail(tx: UserTx, m: EmailToSend, deps: EmailDeps = {}): Promise<EmailResult> {
  const [s] = await tx.execute<SenderRow>(sql`select * from app.email_sender(${m.subAccountId}::uuid, ${m.to})`);
  if (!s) return { ok: false, error: "Account not found" };
  if (s.suppressed) return { ok: false, error: "Not sent: this address bounced before or marked your emails as spam." };

  // Names are shown on one line: a stored "Yash  Get Paid Clients" (two spaces) reads as one space.
  s.business_name = oneLine(s.business_name);
  s.from_name = s.from_name == null ? null : oneLine(s.from_name) || null;
  const subject = m.subject || (m.test ? `Test email from ${s.business_name}` : "");
  const copies = await sendableCopies(tx, m);
  let body = m.body;
  let headers = { ...(m.headers ?? {}) };
  let footerHtml: string | undefined;
  let logoUrl: string | null = null;
  let logoDarkUrl: string | null = null;
  let brandColor: string | null = null;
  let brandName = s.business_name;
  if (m.marketing || !m.design) ({ light: logoUrl, dark: logoDarkUrl } = await subAccountLogos(tx, m.subAccountId));
  if (m.portal && !m.design) {
    const look = await portalEmailLook(tx, m.subAccountId);
    if (look) {
      brandName = look.name || brandName;
      logoUrl = look.logo ?? logoUrl;
      logoDarkUrl = look.logo ? look.logoDark : logoDarkUrl;
      brandColor = look.color;
    }
  }
  // The unsubscribe links (footer and List-Unsubscribe headers) open on the client's own working domain, else the app's.
  const publicOrigin = m.marketing ? (m.marketing.publicOrigin ?? (await clientPublicOrigin(tx, m.subAccountId, m.marketing.origin))) : null;
  if (m.marketing) {
    const c = marketingCompliance(body, { origin: publicOrigin, contactId: m.marketing.contactId, postalAddress: s.physical_address, businessName: s.business_name, logoUrl, logoDarkUrl });
    body = c.body;
    headers = { ...headers, ...c.headers };
    footerHtml = c.footerHtml;
  }
  // Designed emails go out as their own HTML. Plain marketing mail keeps the marketing footer wrapper.
  // Every other plain email (reminders, receipts, workflow mail, test sends) uses the shared layout.
  const rendered = m.design
    ? renderEmailHtml(cleanDesign(m.design), (x) => x, { subject, footerHtml })
    : footerHtml
      ? layoutFromPlain({
          subject,
          body: m.body,
          brandName,
          brandColor,
          logoUrl,
          logoDarkUrl,
          marketingFooterHtml: footerHtml,
        }).html
      : layoutFromPlain({
          subject,
          body,
          brandName,
          brandColor,
          logoUrl,
          logoDarkUrl,
          address: footerAddress(s.physical_address),
          reason: `You're receiving this because of your activity with ${brandName}.`,
          presentation: m.presentation,
        }).html;
  // The email's own pictures (logo badges, countdown timers) come from the same address as its links.
  const app = appOrigin();
  const pictures = app && rendered.includes(`${app}/api/email/`) ? (publicOrigin ?? (await clientPublicOrigin(tx, m.subAccountId))) : null;
  const html = app && pictures && pictures !== app ? rendered.replaceAll(`${app}/api/email/logo?`, `${pictures}/api/email/logo?`).replaceAll(`${app}/api/email/countdown?`, `${pictures}/api/email/countdown?`) : rendered;

  if (s.provider === "custom_smtp") {
    const [ch] = await tx.execute<ChannelRow>(sql`select * from app.get_messaging_channel(null, ${m.subAccountId}::uuid, 'email')`);
    if (!ch) return { ok: false, error: "Connect your email account under Conversations → Channels, or switch to the built-in email service." };
    const from = ch.display_name ? `${quoteName(ch.display_name)} <${ch.address}>` : ch.address;
    try {
      const info = await (deps.transport ?? smtpTransport)(ch.settings as unknown as SmtpSettings, decryptSecret(ch.encrypted_secret)).sendMail({ from, to: m.to, ...copies, subject, text: body, ...(html ? { html } : {}), headers, attachments: m.attachments });
      return { ok: true, providerId: info.messageId ?? null, via: "custom_smtp", from: ch.address };
    } catch (error) {
      return { ok: false, error: friendly(error, "the mail server") };
    }
  }

  if (s.paused) return { ok: false, error: `Built-in email is paused (${s.pause_reason ?? "deliverability"}). Your agency can resume it.` };
  // Test emails from the settings page always go out, so a client can check their setup.
  const overLimit = m.test ? null : builtinEmailLimitError(s);
  if (overLimit) return { ok: false, error: overLimit };
  const cfg = sesConfig();
  const ses = deps.ses !== undefined ? deps.ses : cfg ? sesApi(cfg) : null;
  // Automatic sending needs deliverability events (bounces, complaints) wired up: a configuration set.
  if (!ses || (deps.ses === undefined && !cfg?.configurationSet && !m.test)) return { ok: false, error: "The built-in email service isn't switched on yet." };
  const ownDomain = !!(s.domain && s.from_local);
  const address = ownDomain ? `${s.from_local}@${s.domain}` : `${s.fallback_local}@${s.shared_domain || sharedEmailDomain()}`;
  const configurationSet = cfg?.configurationSet ?? null;
  const tenant =
    (deps.tenants ?? cfg?.tenants)
      ? await tenantFor(tx, ses, { subAccountId: m.subAccountId, agencyId: s.agency_id, identity: ownDomain ? s.domain! : s.shared_domain || sharedIdentity(), configurationSet })
      : null;
  // Replies come back to reply.<from domain> once that's set up and verified, else to the platform's receiving domain.
  const fromDomain = ownDomain ? s.domain! : s.shared_domain || null;
  const [target] = inboundDomain()
    ? await tx.execute<ReplyTarget & { reply_domain: string | null }>(
        sql`select t.*, app.email_reply_domain(${fromDomain}::text) as reply_domain from app.email_reply_target(${m.subAccountId}::uuid, ${m.to}) t`,
      )
    : [];
  try {
    const message = {
      from: `${quoteName(s.from_name ?? s.business_name)} <${address}>`,
      to: m.to,
      ...copies,
      replyTo: builtinReplyTo({ ...s, ...target }, m.subAccountId, target?.reply_domain || inboundDomain()),
      subject,
      text: body,
      html: html ?? textToHtml(body),
      headers,
      attachments: m.attachments,
      tags: { sub_account_id: m.subAccountId, agency_id: s.agency_id, kind: m.test ? "test" : m.marketing ? "marketing" : "transactional" },
      configurationSet,
    };
    let r: { messageId: string };
    try {
      r = await ses.send({ ...message, tenant });
    } catch (error) {
      // The tenant lost an association (changed in AWS): forget what we knew and send without it this time.
      if (!(tenant && error instanceof SesError && /tenant/i.test(error.message))) throw error;
      console.warn("SES refused the tenant; sending without it", error.message);
      await tx.execute(sql`select app.email_tenant_record(${m.subAccountId}::uuid, null, null)`);
      r = await ses.send(message);
    }
    // Every recipient counts towards the account's sending limit and usage (as Amazon SES counts them).
    for (let i = 0; i < 1 + (copies.cc?.length ?? 0) + (copies.bcc?.length ?? 0); i++) await tx.execute(sql`select app.email_count_sent(${m.subAccountId}::uuid)`);
    return { ok: true, providerId: r.messageId, via: "builtin_ses", from: address };
  } catch (error) {
    return { ok: false, error: error instanceof SesError ? `Amazon SES: ${error.message.slice(0, 250)}` : friendly(error, "Amazon SES") };
  }
}

/** Cc / Bcc without the main recipient, repeats, and addresses that bounced or marked this account's email as spam. */
async function sendableCopies(tx: UserTx, m: EmailToSend): Promise<{ cc?: string[]; bcc?: string[] }> {
  if (!m.cc?.length && !m.bcc?.length) return {};
  const seen = new Set([m.to.trim().toLowerCase()]);
  const keep = async (list: string[] | undefined) => {
    const out: string[] = [];
    for (const raw of list ?? []) {
      const a = raw.trim().toLowerCase();
      if (!a || seen.has(a)) continue;
      seen.add(a);
      const [r] = await tx.execute<{ suppressed: boolean }>(sql`select suppressed from app.email_sender(${m.subAccountId}::uuid, ${a})`);
      if (r && !r.suppressed) out.push(a);
    }
    return out;
  };
  const cc = await keep(m.cc);
  const bcc = await keep(m.bcc);
  return { ...(cc.length ? { cc } : {}), ...(bcc.length ? { bcc } : {}) };
}

function friendly(error: unknown, what: string) {
  console.error("email delivery failed", error);
  const text = (error as Error).message ?? "";
  return /fetch failed|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|getaddrinfo|aborted|timeout/i.test(text) ? `Couldn't reach ${what}. Try again in a minute.` : text.slice(0, 300) || "Sending failed";
}

/** A test email from the settings page (admins; sent with the service as configured). */
export async function sendTestEmail(run: Run, subAccountId: string, to: string, deps: EmailDeps = {}) {
  const address = z.email("Enter a valid email address").parse(to.trim());
  const r = await run((tx) =>
    deliverEmail(tx, { messageId: null, subAccountId, to: address, subject: "", body: "This is a test from your email settings.\n\nIf you can read this, sending works.", test: true }, deps),
  );
  if (!r.ok) throw new UserFacingError(r.error);
  return r;
}

// ── Deliverability events (SES → SNS → webhook, withService) ────────────────────────────

type SesEvent = {
  eventType?: string;
  notificationType?: string;
  mail?: { messageId?: string; destination?: string[] };
  bounce?: { bounceType?: string; bounceSubType?: string; bouncedRecipients?: { emailAddress?: string; diagnosticCode?: string }[] };
  complaint?: { complainedRecipients?: { emailAddress?: string }[]; complaintFeedbackType?: string };
  reject?: { reason?: string };
  failure?: { errorMessage?: string };
};

type EventResult = { found: boolean; paused?: boolean; reason?: string; sub_account_name?: string; notify?: string[] };

export function snsTopicArns() {
  return (process.env.AWS_SES_SNS_TOPIC_ARN ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export type SnsOutcome = "invalid" | "confirmed" | "ignored" | "processed";

export async function handleSesNotification(
  tx: UserTx,
  raw: string,
  opts: { topicArns?: string[]; getCert?: (url: string) => Promise<string>; now?: () => Date; fetch?: typeof fetch; notify?: typeof sendPlatformEmail } = {},
): Promise<SnsOutcome> {
  const m = parseSnsMessage(raw);
  const topics = opts.topicArns ?? snsTopicArns();
  // One line per message (no personal data) so deliverability can be checked in the logs.
  if (!m) return log("invalid", "not an SNS message");
  if (!topics.includes(m.TopicArn)) return log("invalid", "topic not allowed");
  if (!(await verifySnsMessage(m, { getCert: opts.getCert, now: opts.now }))) return log("invalid", "bad signature");

  if (m.Type === "SubscriptionConfirmation") {
    if (!isSnsUrl(m.SubscribeURL)) return "invalid";
    const res = await (opts.fetch ?? fetch)(m.SubscribeURL!, { redirect: "error", signal: AbortSignal.timeout(10_000) });
    return res.ok ? log("confirmed", "subscription") : log("invalid", `confirmation failed (${res.status})`);
  }
  if (m.Type !== "Notification") return log("ignored", m.Type);

  let e: SesEvent;
  try {
    e = JSON.parse(m.Message) as SesEvent;
  } catch {
    return log("ignored", "message isn't JSON");
  }
  const type = e.eventType ?? e.notificationType;
  const messageId = e.mail?.messageId;
  if (!type || !messageId) return log("ignored", "not an SES event");
  let recipients: string[] = e.mail?.destination ?? [];
  let detail: string | null = null;
  let hard = false;
  switch (type) {
    case "Bounce":
      recipients = (e.bounce?.bouncedRecipients ?? []).map((r) => r.emailAddress ?? "").filter(Boolean);
      hard = e.bounce?.bounceType === "Permanent";
      detail = [e.bounce?.bounceSubType === "OnAccountSuppressionList" ? "on the suppression list" : e.bounce?.bounceSubType, e.bounce?.bouncedRecipients?.[0]?.diagnosticCode]
        .filter(Boolean)
        .join(" — ")
        .slice(0, 300);
      break;
    case "Complaint":
      recipients = (e.complaint?.complainedRecipients ?? []).map((r) => r.emailAddress ?? "").filter(Boolean);
      detail = e.complaint?.complaintFeedbackType ?? null;
      break;
    case "Reject":
      detail = e.reject?.reason ?? null;
      break;
    case "Rendering Failure":
      detail = e.failure?.errorMessage ?? null;
      break;
    case "Delivery":
    case "Open":
    case "Click":
      break;
    default:
      return log("ignored", type);
  }
  const [row] = await tx.execute<{ r: EventResult }>(
    sql`select app.ses_event(${messageId}, ${type}, ${pgTextArray(recipients)}::text[], ${detail}, ${hard}) as r`,
  );
  const r = row?.r;
  if (r?.paused) await notifyPaused(r, opts.notify ?? sendPlatformEmail);
  return log("processed", `${type}${hard ? " (hard)" : ""}: ${r?.found ? "message updated" : "no matching message"}${r?.paused ? ", sending paused" : ""}`);
}

function log<T extends SnsOutcome>(outcome: T, detail: string): T {
  if (process.env.NODE_ENV !== "test") console.info(`SES event ${outcome}: ${detail}`);
  return outcome;
}

async function notifyPaused(r: EventResult, send: typeof sendPlatformEmail) {
  for (const to of r.notify ?? []) {
    try {
      await send({
        to,
        subject: `Email sending paused for ${r.sub_account_name ?? "a client account"}`,
        text: `Hi,\n\nWe paused built-in email for ${r.sub_account_name ?? "one of your client accounts"} to protect deliverability:\n\n${r.reason}\n\nCheck the list they're sending to (old or bought lists bounce and get spam complaints), then resume sending from Plan & usage → Built-in email in your agency.\n\nASR Media Pro`,
      });
    } catch (error) {
      console.error("pause notice failed", error);
    }
  }
}

// ── Usage (as the user, RLS) ────────────────────────────────────────────────────────────

export type EmailUsageRow = {
  subAccountId: string;
  name: string;
  sent: number;
  delivered: number;
  bounced: number;
  complained: number;
  opened: number;
  clicked: number;
  pausedAt: Date | null;
  pauseReason: string | null;
  /** Monthly built-in email cap set by the agency (null = none). */
  monthlyCap: number | null;
  /** Deleted (before it goes for good): listed only when it sent email that month. */
  deleted: boolean;
};

/** Built-in email counts per client account for one UTC month (this month by default). */
export async function emailUsageByAccount(tx: UserTx, filter: { agencyId: string } | { subAccountId: string }, monthStart: Date = startOfUtcMonth()): Promise<EmailUsageRow[]> {
  const day = monthStart.toISOString().slice(0, 10);
  const end = new Date(Date.UTC(monthStart.getUTCFullYear(), monthStart.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
  const where = "agencyId" in filter ? eq(subAccounts.agencyId, filter.agencyId) : eq(subAccounts.id, filter.subAccountId);
  const sum = (c: AnyPgColumn) => sql<number>`coalesce(sum(${c}), 0)::int`;
  const rows = await tx
    .select({
      subAccountId: subAccounts.id,
      name: subAccounts.name,
      sent: sum(emailUsage.sent),
      delivered: sum(emailUsage.delivered),
      bounced: sum(emailUsage.bounced),
      complained: sum(emailUsage.complained),
      opened: sum(emailUsage.opened),
      clicked: sum(emailUsage.clicked),
      pausedAt: emailSettings.pausedAt,
      pauseReason: emailSettings.pauseReason,
      monthlyCap: emailSettings.monthlyCap,
      deleted: sql<boolean>`${subAccounts.deletedAt} is not null`,
    })
    .from(subAccounts)
    .leftJoin(emailUsage, and(eq(emailUsage.subAccountId, subAccounts.id), gte(emailUsage.day, day), lt(emailUsage.day, end)))
    .leftJoin(emailSettings, eq(emailSettings.subAccountId, subAccounts.id))
    .where(where)
    .groupBy(subAccounts.id, subAccounts.name, subAccounts.deletedAt, emailSettings.pausedAt, emailSettings.pauseReason, emailSettings.monthlyCap)
    // A deleted client account (before it goes for good) is listed only for the emails it sent that month, marked deleted.
    .having(sql`${subAccounts.deletedAt} is null or coalesce(sum(${emailUsage.sent}), 0) > 0`)
    .orderBy(asc(subAccounts.name));
  return rows;
}

/** The agency caps a client account's built-in email per month (null removes the cap). Needs client-plans access. */
export async function setEmailMonthlyCap(tx: UserTx, subAccountId: string, cap: number | null) {
  const value = z.number().int("Enter a whole number").positive("Enter a number above 0, or leave it empty for no limit").max(10_000_000).nullable().parse(cap);
  try {
    await tx.execute(sql`select app.set_email_monthly_cap(${subAccountId}::uuid, ${value}::int)`);
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only people who manage client plans can set email limits.");
    throw error;
  }
}

/** One month's built-in email per client account as CSV (for invoicing clients). */
export function emailUsageCsv(rows: EmailUsageRow[], monthStart: Date): string {
  const month = monthStart.toISOString().slice(0, 7);
  const total = rows.reduce((n, r) => n + r.sent, 0);
  return (
    toCsv([
      ["month", "client_account", "sent", "delivered", "bounced", "complained", "opened", "clicked", "monthly_limit"],
      ...rows.map((r) => [month, r.name, r.sent, r.delivered, r.bounced, r.complained, r.opened, r.clicked, r.monthlyCap]),
      [month, "Total", total],
    ]) + "\r\n"
  );
}

/** Platform admins: built-in emails per agency in a month. */
export async function platformEmailUsage(tx: UserTx, monthStart: Date = startOfUtcMonth()) {
  const rows = await tx.execute<{ agency_id: string; sent: number; bounced: number; complained: number }>(sql`select * from app.platform_email_usage(${monthStart.toISOString().slice(0, 10)}::date)`);
  return new Map(rows.map((r) => [r.agency_id, { sent: Number(r.sent), bounced: Number(r.bounced), complained: Number(r.complained) }]));
}

/** Parses "2026-11" into the first day of that UTC month (this month when missing or invalid). */
export function parseUsageMonth(v: string | null | undefined): Date {
  const m = /^(\d{4})-(\d{2})$/.exec(v ?? "");
  if (!m) return startOfUtcMonth();
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1));
  return Number.isNaN(d.getTime()) || d > new Date() ? startOfUtcMonth() : d;
}

export function startOfUtcMonth(d = new Date()) {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
}

export const rate = (part: number, whole: number) => (whole ? Math.round((part / whole) * 10_000) / 100 : 0);
