import "server-only";
import {
  addSendingDomain,
  defaultSes,
  emailSendingOverview,
  listSendingDomains,
  messagingChannelsOverview,
  normalizeDomain,
  removeSendingDomain,
  saveEmailInbound,
  sendTestEmail,
  setSendingDomainReplies,
  updateEmailSettings,
  UserFacingError,
  verifySendingDomainNow,
  inboundSes,
  type ReplyCheckDeps,
  type SesApi,
} from "@asr/core";
import type { UserTx } from "@asr/db";
import { z } from "zod";
import { requireModuleAccess } from "./access";
import { subArg, type McpCtx, type ToolFn } from "./context";

const ADMIN_ONLY = "Only admins can change email settings.";

/**
 * Email sending as tools, like Settings → Email sending: the from address, sender name, reply-to and postal
 * address; the account's own sending domains on the built-in Amazon SES (the DNS records to add, Verify, remove);
 * a test email; and which messaging channels are connected. The same checks as the page: Conversations in the
 * plan and an admin of the account. Runs as the person (RLS); only "Verify" reads SES and stores the result
 * server side, after the domain was found as the person.
 */
export function emailSettingsTools(tool: ToolFn, ctx: McpCtx, deps: { ses?: () => SesApi | null; replySes?: () => SesApi | null; resolveMx?: ReplyCheckDeps["resolveMx"] } = {}) {
  const ses = deps.ses ?? defaultSes;
  const replySes = deps.replySes ?? inboundSes;

  async function admin(subAccountId?: string) {
    const a = await ctx.account(subAccountId);
    requireModuleAccess(a, "conversations", { admin: ADMIN_ONLY });
    return a;
  }

  async function findDomain(tx: UserTx, sub: string, ref: { domain_id?: string; domain?: string }) {
    if (!ref.domain_id && !ref.domain) throw new UserFacingError("Pass domain_id or domain.");
    const name = ref.domain ? normalizeDomain(ref.domain) : null;
    const d = (await listSendingDomains(tx, sub)).find((x) => x.id === ref.domain_id || x.domain === name);
    if (!d) throw new UserFacingError("That domain isn't added to this client account (add_email_domain adds it).");
    return d;
  }

  const domainRef = {
    domain_id: z.uuid().optional().describe("The sending domain's id (get_email_settings)"),
    domain: z.string().max(253).optional().describe("Or the domain name, e.g. email.yourbusiness.in"),
  };

  tool(
    "get_email_settings",
    "A client account's email sending: the address emails to contacts go out from now (sendingFrom; automations, funnels, booking messages and broadcasts), the shared fallback address, from address part before the @, sender name, reply-to, postal address, and its own sending domains with status (pending / verified / failed), whether each is in use and the DNS records to add.",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await admin(sub_account_id);
      return ctx.as((tx) => emailSendingOverview(tx, a.scope.subAccountId));
    },
    { readOnly: true },
  );

  tool(
    "update_email_settings",
    "Change a client account's email sending settings. Only the fields you pass change. from_local is the part before the @ (e.g. hello) used with the account's verified domain; it can be set before the domain is verified. domain_id picks which verified domain to send from (null: the shared fallback address). Pass an empty string or null to clear from_name, reply_to or physical_address.",
    {
      ...subArg,
      from_local: z.string().max(64).nullable().optional().describe("The part before the @, e.g. hello"),
      from_name: z.string().max(100).nullable().optional().describe("Sender name shown in inboxes (default: the business name)"),
      reply_to: z.string().max(200).nullable().optional().describe("Where replies go"),
      physical_address: z.string().max(300).nullable().optional().describe("Postal address in the footer of broadcasts and automation emails (required by anti-spam laws)"),
      domain_id: z.uuid().nullable().optional().describe("A verified sending domain of this account, or null for the shared address"),
      provider: z.enum(["builtin_ses", "custom_smtp"]).optional().describe("builtin_ses (default) or custom_smtp (the account's own SMTP, connected under Channels)"),
    },
    async ({ sub_account_id, from_local, from_name, reply_to, physical_address, domain_id, provider }) => {
      const a = await admin(sub_account_id);
      const sub = a.scope.subAccountId;
      if ([from_local, from_name, reply_to, physical_address, domain_id, provider].every((v) => v === undefined)) throw new UserFacingError("Pass at least one setting to change.");
      return ctx.as(async (tx) => {
        await updateEmailSettings(tx, sub, { fromLocal: from_local, fromName: from_name, replyTo: reply_to, physicalAddress: physical_address, domainId: domain_id, provider });
        return emailSendingOverview(tx, sub);
      });
    },
  );

  tool(
    "update_email_reply_settings",
    "Whether replies to the account's emails come back into Conversations (built-in email), an address that gets a copy of each reply (forward_to; \"\" for none), and whether replies from unknown senders create contacts. Only what's passed changes; get_email_settings shows the current values under inbound.",
    {
      ...subArg,
      enabled: z.boolean().optional(),
      forward_to: z.string().max(200).optional().describe("An email address, or \"\" for none"),
      create_contacts: z.boolean().optional(),
    },
    async ({ sub_account_id, enabled, forward_to, create_contacts }) => {
      const a = await admin(sub_account_id);
      const sub = a.scope.subAccountId;
      if ([enabled, forward_to, create_contacts].every((v) => v === undefined)) throw new UserFacingError("Pass at least one setting to change.");
      return ctx.as(async (tx) => {
        const now = (await emailSendingOverview(tx, sub)).inbound;
        await saveEmailInbound(tx, sub, { enabled: enabled ?? now.enabled, forwardTo: forward_to ?? now.forwardTo ?? "", createContacts: create_contacts ?? now.createContacts });
        return (await emailSendingOverview(tx, sub)).inbound;
      });
    },
  );

  tool(
    "add_email_domain",
    "Add a sending domain (or subdomain, e.g. email.yourbusiness.in) to a client account on the built-in Amazon SES. Returns the exact DNS records to add where the domain's DNS is managed: 3 DKIM CNAMEs (required), MAIL FROM MX and SPF TXT on bounce.<domain> (recommended) and DMARC TXT (recommended). Optionally sets from_local now. Once verified (verify_email_domain, or the automatic checks every 10 minutes), the account sends from it unless it already sends from another verified domain. Idempotent: a domain already in this account is returned.",
    { ...subArg, domain: z.string().min(3).max(253), from_local: z.string().max(64).optional().describe("The part before the @ to send from once verified, e.g. hello") },
    async ({ sub_account_id, domain, from_local }) => {
      const a = await admin(sub_account_id);
      const sub = a.scope.subAccountId;
      const name = normalizeDomain(domain);
      return ctx.as(async (tx) => {
        const existing = (await listSendingDomains(tx, sub)).find((d) => d.domain === name);
        const id = existing?.id ?? (await addSendingDomain(tx, a.scope, domain, ses())).id;
        if (from_local !== undefined) await updateEmailSettings(tx, sub, { fromLocal: from_local });
        const overview = await emailSendingOverview(tx, sub);
        return { created: !existing, domain: overview.domains.find((d) => d.id === id), sendingFrom: overview.sendingFrom, fromLocal: overview.fromLocal };
      });
    },
  );

  tool(
    "verify_email_domain",
    "Check a client account's sending domain with Amazon SES now (and its reply address reply.<domain> when replies are on). Returns its status (pending / verified / failed), any problem, the DNS records, replies (status and records), and the address emails go out from after the check. DNS changes can take minutes to hours; the app also re-checks automatically.",
    { ...subArg, ...domainRef },
    async ({ sub_account_id, domain_id, domain }) => {
      const a = await admin(sub_account_id);
      const sub = a.scope.subAccountId;
      const d = await ctx.as((tx) => findDomain(tx, sub, { domain_id, domain }));
      const { result, overview, domain: view } = await verifySendingDomainNow(ctx.as, ctx.service, sub, d.id, ses(), replySes(), { resolveMx: deps.resolveMx });
      return { ...view, problem: result.error, sendingFrom: overview.sendingFrom, usingOwnDomain: overview.usingOwnDomain };
    },
  );

  tool(
    "set_email_domain_replies",
    "Turn replies at reply.<domain> on or off for one of a client account's sending domains. On: replies to emails sent from that domain come back to an address on reply.<domain> (not the platform's) and land in the account's Conversations, once its DNS records are verified. Returns the records to add where the domain's DNS is managed: an MX on reply.<domain> (Amazon SES receiving) and 3 DKIM CNAMEs. It doesn't change the domain's own email (its MX). Then verify_email_domain, or wait for the automatic checks every 10 minutes. Off: replies go to the platform's reply address again. Idempotent.",
    { ...subArg, ...domainRef, on: z.boolean() },
    async ({ sub_account_id, domain_id, domain, on }) => {
      const a = await admin(sub_account_id);
      const sub = a.scope.subAccountId;
      const d = await ctx.as((tx) => findDomain(tx, sub, { domain_id, domain }));
      await ctx.as((tx) => setSendingDomainReplies(tx, "account", d.id, on, replySes()));
      const overview = await ctx.as((tx) => emailSendingOverview(tx, sub));
      const view = overview.domains.find((x) => x.id === d.id);
      return { domain: d.domain, replies: view?.replies ?? null };
    },
  );

  tool(
    "remove_email_domain",
    "Remove a sending domain from a client account (and from Amazon SES). If it was in use, emails go out from the shared fallback address again. Ask the user first.",
    { ...subArg, ...domainRef },
    async ({ sub_account_id, domain_id, domain }) => {
      const a = await admin(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const d = await findDomain(tx, sub, { domain_id, domain });
        await removeSendingDomain(tx, sub, d.id, ses(), replySes());
        const overview = await emailSendingOverview(tx, sub);
        return { removed: d.domain, sendingFrom: overview.sendingFrom };
      });
    },
    { destructive: true },
  );

  tool(
    "send_test_email",
    "Send one test email with a client account's saved email settings to an address, and return the from address it went out from. Only send when the user asks.",
    { ...subArg, to: z.string().max(200) },
    async ({ sub_account_id, to }) => {
      const a = await admin(sub_account_id);
      const r = await sendTestEmail(ctx.service, a.scope.subAccountId, to, deps.ses ? { ses: deps.ses() } : {});
      return { sent: true, from: r.from, to: to.trim() };
    },
  );

  tool(
    "get_messaging_channels",
    "A client account's messaging channels and whether each works: email (built-in or SMTP, the from address, sending domains), WhatsApp official API (phone, setup, registration), WhatsApp (QR) numbers, a connected mailbox (IMAP) and the website chat. status is connected / needs_attention / pending / not_connected. No passwords, tokens or secrets.",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await admin(sub_account_id);
      return ctx.as((tx) => messagingChannelsOverview(tx, a.scope.subAccountId));
    },
    { readOnly: true },
  );
}
