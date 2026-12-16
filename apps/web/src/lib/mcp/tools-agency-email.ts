import "server-only";
import {
  addAgencySendingDomain,
  AUTH_TEST_KINDS,
  authEmailBrand,
  authEmailStatus,
  defaultSes,
  getAgencyAccess,
  inboundSes,
  listAgencySendingDomains,
  normalizeDomain,
  ownProfileEmail,
  removeAgencySendingDomain,
  sendAuthTestEmail,
  setAgencyDefaultSendingDomain,
  setSendingDomainReplies,
  UserFacingError,
  verifyAgencySendingDomainNow,
  type AuthEmailDeps,
  type ReplyCheckDeps,
  type SesApi,
} from "@asr/core";
import { z } from "zod";
import type { McpCtx, ToolFn } from "./context";

/**
 * The agency's email sending as tools, like Agency → Email sending: its sending domains on the built-in Amazon SES
 * (shared by client accounts without their own domain) and its branded sign-in emails (docs/ARCHITECTURE.md
 * "Branded sign-in emails": magic links, codes, invites and password resets for the people in its team and client
 * accounts carry its name and logo and come from noreply@ its default domain). Runs as the person (RLS); changing
 * domains needs white_label.manage (agency owners), as on the page. Only "verify" reads SES and stores the result
 * server side, after the domain was found as the person.
 */
export function agencyEmailTools(
  tool: ToolFn,
  ctx: McpCtx,
  deps: { ses?: () => SesApi | null; replySes?: () => SesApi | null; resolveMx?: ReplyCheckDeps["resolveMx"]; sendPlatform?: AuthEmailDeps["sendPlatform"] } = {},
) {
  const ses = deps.ses ?? defaultSes;
  const replySes = deps.replySes ?? inboundSes;

  async function agency(agencyId: string, manage = false) {
    const access = await ctx.as((tx) => getAgencyAccess(tx, ctx.userId, agencyId));
    if (!access || access.role === "staff") throw new UserFacingError("Only the agency owner can see the agency's email sending.");
    if (manage && !access.permissions.includes("white_label.manage")) throw new UserFacingError("Only the agency owner can change sending domains.");
    return access;
  }

  const overview = (agencyId: string) =>
    ctx.as(async (tx) => {
      const domains = await listAgencySendingDomains(tx, agencyId);
      const signIn = await authEmailStatus(tx, agencyId, { ses: ses() });
      return {
        domains: domains.map((d) => ({ id: d.id, domain: d.domain, status: d.status, usedByClientAccounts: d.isDefault, lastError: d.lastError, verifiedAt: d.verifiedAt, records: d.records, replies: d.reply })),
        signInEmails: signIn
          ? {
              on: signIn.hookOn,
              whiteLabel: signIn.whiteLabel,
              platformAgency: signIn.isPlatform,
              appDomain: signIn.appDomain,
              appDomainStatus: signIn.appDomainStatus,
              branded: signIn.branded && signIn.sesReady,
              look: signIn.look,
              from: signIn.from,
              linkHost: signIn.linkHost,
              sendingDomain: signIn.sendingDomain,
              note: !signIn.hookOn ? "Sign-in emails are still sent by the platform's default sender: the Send Email Hook isn't switched on yet." : signIn.reason,
            }
          : null,
        url: `${ctx.origin}/agency/${agencyId}/email`,
      };
    });

  const findDomain = async (agencyId: string, ref: { domain_id?: string; domain?: string }) => {
    if (!ref.domain_id && !ref.domain) throw new UserFacingError("Pass domain_id or domain.");
    const name = ref.domain ? normalizeDomain(ref.domain) : null;
    const d = (await ctx.as((tx) => listAgencySendingDomains(tx, agencyId))).find((x) => x.id === ref.domain_id || x.domain === name);
    if (!d) throw new UserFacingError("That domain isn't added to this agency (add_agency_email_domain adds it).");
    return d;
  };
  const domainRef = {
    domain_id: z.uuid().optional().describe("The domain's id (get_agency_email_settings)"),
    domain: z.string().max(253).optional().describe("Or the domain name, e.g. mail.youragency.com"),
  };

  tool(
    "get_agency_email_settings",
    "The agency's email sending: its sending domains on the built-in Amazon SES (status pending / verified / failed, the DNS records to add, which one client accounts without their own domain share), and its sign-in emails (magic links, codes, invites, password resets for people in its team and client accounts). Sign-in emails carry the agency's look only when it is white label (its own app domain is active, and it isn't the platform's agency) AND it has a verified default sending domain; then they come from noreply@ that domain and their links open on the app domain. Otherwise they are ASR Media Pro's (noreply@asrmediapro.com, links on the platform). signInEmails shows look, from, linkHost and why. Agency owners.",
    { agency_id: z.uuid() },
    async ({ agency_id }) => {
      await agency(agency_id);
      return overview(agency_id);
    },
    { readOnly: true },
  );

  tool(
    "add_agency_email_domain",
    "Add a sending domain (a subdomain like mail.youragency.com is best) to the agency on the built-in Amazon SES. Returns the DNS records to add: 3 DKIM CNAMEs (required), MAIL FROM MX and SPF TXT (recommended), DMARC TXT (recommended). Once verified, set it as the default (set_agency_default_email_domain) so client accounts and sign-in emails use it. Idempotent. Agency owners.",
    { agency_id: z.uuid(), domain: z.string().min(3).max(253) },
    async ({ agency_id, domain }) => {
      await agency(agency_id, true);
      const name = normalizeDomain(domain);
      const existing = (await ctx.as((tx) => listAgencySendingDomains(tx, agency_id))).find((d) => d.domain === name);
      if (!existing) await ctx.as((tx) => addAgencySendingDomain(tx, { agencyId: agency_id, userId: ctx.userId }, domain, ses()));
      const o = await overview(agency_id);
      return { created: !existing, domain: o.domains.find((d) => d.domain === name), url: o.url };
    },
  );

  tool(
    "verify_agency_email_domain",
    "Check an agency sending domain with Amazon SES now (and its reply address reply.<domain> when replies are on). Returns its status, any problem, the DNS records and replies. DNS changes can take minutes to hours; the app also re-checks automatically. Agency owners.",
    { agency_id: z.uuid(), ...domainRef },
    async ({ agency_id, domain_id, domain }) => {
      await agency(agency_id, true);
      const d = await findDomain(agency_id, { domain_id, domain });
      const r = await verifyAgencySendingDomainNow(ctx.as, ctx.service, agency_id, d.id, ses(), replySes(), { resolveMx: deps.resolveMx });
      const o = await overview(agency_id);
      return { domain: o.domains.find((x) => x.id === d.id), problem: r.result.error, replyProblem: r.reply?.error ?? null, signInEmails: o.signInEmails };
    },
  );

  tool(
    "set_agency_default_email_domain",
    "Use a verified agency sending domain for the agency's client accounts that have no domain of their own, and for its branded sign-in emails (noreply@ that domain). domain_id null (or neither argument) stops using one: they go back to the platform's shared domain. Agency owners.",
    { agency_id: z.uuid(), domain_id: z.uuid().nullable().optional(), domain: z.string().max(253).optional() },
    async ({ agency_id, domain_id, domain }) => {
      await agency(agency_id, true);
      const id = domain_id || domain ? (await findDomain(agency_id, { domain_id: domain_id ?? undefined, domain })).id : null;
      await ctx.as((tx) => setAgencyDefaultSendingDomain(tx, agency_id, id));
      return overview(agency_id);
    },
  );

  tool(
    "set_agency_email_domain_replies",
    "Turn replies at reply.<domain> on or off for an agency sending domain. On: replies to emails its client accounts send from that domain come back to an address on reply.<domain> (not the platform's) and land in that client account's Conversations, once its DNS records are verified. Returns the records to add: an MX on reply.<domain> (Amazon SES receiving) and 3 DKIM CNAMEs; the domain's own email (its MX) doesn't change. Then verify_agency_email_domain, or wait for the automatic checks every 10 minutes. Off: replies go to the platform's reply address again. Idempotent. Agency owners.",
    { agency_id: z.uuid(), ...domainRef, on: z.boolean() },
    async ({ agency_id, domain_id, domain, on }) => {
      await agency(agency_id, true);
      const d = await findDomain(agency_id, { domain_id, domain });
      await ctx.as((tx) => setSendingDomainReplies(tx, "agency", d.id, on, replySes()));
      const o = await overview(agency_id);
      return { domain: d.domain, replies: o.domains.find((x) => x.id === d.id)?.replies ?? null };
    },
  );

  tool(
    "remove_agency_email_domain",
    "Remove an agency sending domain (and its Amazon SES identity). If it was the default, client accounts and sign-in emails use the platform's shared address again. Ask the user first. Agency owners.",
    { agency_id: z.uuid(), ...domainRef },
    async ({ agency_id, domain_id, domain }) => {
      await agency(agency_id, true);
      const d = await findDomain(agency_id, { domain_id, domain });
      await ctx.as((tx) => removeAgencySendingDomain(tx, agency_id, d.id, ses(), replySes()));
      return { removed: d.domain, ...(await overview(agency_id)) };
    },
    { destructive: true },
  );

  tool(
    "send_test_sign_in_email",
    `Send a sample branded sign-in email (kind: ${AUTH_TEST_KINDS.join(", ")}; its link and code don't work) the way the agency's people get them: its name, logo and colour, from noreply@ its default verified domain through Amazon SES and with links on its app domain when it is white label with a verified domain; otherwise the same name, logo and colour its members get (the brand real sign-in emails use) from the platform's address, with links on the platform. Goes to the connected person's own email unless "to" is given. Returns how it went out (via ses or resend, and the From). Only send when the user asks. Agency owners.`,
    { agency_id: z.uuid(), kind: z.enum(AUTH_TEST_KINDS).default("magiclink"), to: z.email().max(200).optional().describe("Default: your own sign-in email") },
    async ({ agency_id, kind, to }) => {
      await agency(agency_id, true);
      const status = await ctx.as((tx) => authEmailStatus(tx, agency_id, { ses: ses() }));
      if (!status) throw new UserFacingError("Agency not found.");
      const address = (to ?? (await ctx.as((tx) => ownProfileEmail(tx, ctx.userId))) ?? "").trim().toLowerCase();
      if (!address) throw new UserFacingError("Pass to: your profile has no email.");
      // Like real delivery (auth-email-delivery.ts): white label + SES sends from the agency's domain with links on its
      // app domain; otherwise the agency's look from app.auth_email_brand (as the hook resolves it for its members), from
      // the platform's address with links on the platform. The owner check above ran as the person first.
      const own = status.branded && status.sesReady;
      const brand = own ? status.brand : await ctx.service((tx) => authEmailBrand(tx, { agencyId: agency_id }));
      const r = await sendAuthTestEmail(
        {
          to: address,
          kind,
          agencyName: status.brand.name,
          brand,
          domain: own ? status.sendingDomain : null,
          origin: own && status.appDomain ? `https://${status.appDomain}` : ctx.origin,
        },
        { ses: ses(), ...(deps.sendPlatform ? { sendPlatform: deps.sendPlatform } : {}) },
      );
      if (!r.id) throw new UserFacingError("Nothing could send it: neither Amazon SES nor the platform email is set up.");
      return { sent: true, to: address, kind, via: r.via, from: r.from, branded: !!brand, look: brand?.name ?? "ASR Media Pro", ownDomain: own, hookOn: status.hookOn };
    },
  );
}
