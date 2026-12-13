import "server-only";
import {
  AB_TEST_PERCENTS,
  audienceSize,
  broadcastAbStats,
  broadcastEmailStats,
  BROADCAST_TEST_MAX,
  cancelBroadcast,
  createBroadcast,
  createResendBroadcast,
  deleteBroadcast,
  duplicateBroadcast,
  getBroadcast,
  getEmailTemplate,
  saveBroadcast,
  sendBroadcastTest,
  startBroadcast,
  UserFacingError,
  type BroadcastInput,
} from "@asr/core";
import { z } from "zod";
import { requireModuleAccess } from "./access";
import { subArg, type McpCtx, type ToolFn } from "./context";

/**
 * Broadcasts (docs/CONVERSATIONS.md "Broadcasts"): the same steps as the Broadcasts pages, with the same checks
 * (the Conversations module; creating and sending are for admins by RLS). Sending goes through the same queue and
 * rules (unsubscribes, Do not disturb, the account's sending limits).
 */

const tags = z.array(z.string().min(1).max(50)).max(20);
const audienceArg = z
  .object({
    tags: tags.default([]).describe("Contacts with any of these tags (empty with no other choice: every contact)"),
    exclude_tags: tags.default([]).describe("Leave out contacts with any of these"),
    smart_list_id: z.uuid().nullable().optional().describe("Only contacts in this smart list (list_smart_lists)"),
    contact_ids: z.array(z.uuid()).min(1).max(5000).nullable().optional().describe("Exactly these contacts (up to 5,000)"),
  })
  .describe("Who gets it. Use one of smart_list_id or contact_ids, or neither; tags narrow it further.");
const templateArg = z
  .object({
    name: z.string().describe("An approved WhatsApp template's name (list_whatsapp_templates)"),
    language: z.string().describe("Its language code, e.g. en or en_US"),
    params: z.array(z.string().max(500)).max(20).default([]).describe("Body {{1}}, {{2}}… values; merge fields like {{contact.first_name}} work"),
    header: z.string().max(500).default(""),
    url_buttons: z.array(z.object({ index: z.number().int().min(0).max(9), param: z.string().max(500) })).max(2).default([]),
  })
  .describe("WhatsApp broadcasts: the approved template to send");
const abTestArg = z
  .object({
    subject: z.string().min(1).max(200).describe("Version B's subject"),
    body: z.string().max(20_000).default("").describe("Version B's message (plain-text emails only; empty: the same as A)"),
    test_percent: z.number().int().refine((n) => (AB_TEST_PERCENTS as readonly number[]).includes(n), `One of ${AB_TEST_PERCENTS.join(", ")}`).default(20).describe("Share of the audience in the test, half each (100: everyone, no winner phase)"),
    winner_by: z.enum(["opens", "clicks"]).default("opens"),
    wait_hours: z.number().int().min(1).max(72).default(4),
  })
  .nullable()
  .describe("Email only: an A/B test of two subject lines; the winner goes to the rest after wait_hours. null removes it.");

const contentArgs = {
  channel: z.enum(["email", "whatsapp"]).optional().describe("email (default) or whatsapp (an approved template through the WhatsApp API)"),
  subject: z.string().max(200).optional(),
  body: z.string().max(20_000).optional().describe("Plain-text email with merge fields like {{contact.first_name | there}}"),
  email_template_id: z.uuid().nullable().optional().describe("Use a saved email template's design and subject (list_email_templates); null goes back to plain text"),
  template: templateArg.nullable().optional(),
  audience: audienceArg.optional(),
  ab_test: abTestArg.optional(),
};

type Stored = NonNullable<Awaited<ReturnType<typeof getBroadcast>>>;
type Args = {
  name?: string;
  channel?: "email" | "whatsapp";
  subject?: string;
  body?: string;
  email_template_id?: string | null;
  template?: z.infer<typeof templateArg> | null;
  audience?: z.infer<typeof audienceArg>;
  ab_test?: z.infer<typeof abTestArg>;
};

/** The stored broadcast with what was passed changed; what wasn't passed stays as it is. */
export function mergeBroadcast(b: Stored, args: Args, emailTemplate: { subject: string; design: unknown } | null): BroadcastInput {
  const stored = (b.audience ?? {}) as Record<string, unknown>;
  const audience = args.audience
    ? { tags: args.audience.tags, excludeTags: args.audience.exclude_tags, smartListId: args.audience.smart_list_id ?? null, contactIds: args.audience.contact_ids ?? null, resend: null }
    : { tags: [], excludeTags: [], smartListId: null, contactIds: null, resend: null, ...stored };
  const template =
    args.template === undefined
      ? (b.template as BroadcastInput["template"])
      : args.template && { name: args.template.name, language: args.template.language, params: args.template.params, header: args.template.header, urlButtons: args.template.url_buttons };
  const abTest =
    args.ab_test === undefined
      ? (b.abTest as BroadcastInput["abTest"])
      : args.ab_test && { subject: args.ab_test.subject, body: args.ab_test.body, testPercent: args.ab_test.test_percent, winnerBy: args.ab_test.winner_by, waitHours: args.ab_test.wait_hours };
  let design = b.design as BroadcastInput["design"];
  let templateId = b.templateId;
  let subject = args.subject ?? b.subject;
  if (args.email_template_id === null || (args.body !== undefined && args.email_template_id === undefined)) {
    design = null;
    templateId = null;
  } else if (args.email_template_id && emailTemplate) {
    design = emailTemplate.design as BroadcastInput["design"];
    templateId = args.email_template_id;
    if (args.subject === undefined && emailTemplate.subject) subject = emailTemplate.subject;
  }
  return {
    name: args.name ?? b.name,
    channel: args.channel ?? (b.channel as "email" | "whatsapp"),
    template: template ?? null,
    subject,
    body: args.body ?? b.body,
    design: design ?? null,
    templateId: templateId ?? null,
    audience: audience as BroadcastInput["audience"],
    abTest: abTest ?? null,
  };
}

export function broadcastTools(tool: ToolFn, ctx: McpCtx) {
  const account = async (sub?: string) => {
    const a = await ctx.account(sub);
    requireModuleAccess(a, "conversations");
    return a;
  };
  const url = (sub: string, id: string) => `${ctx.origin}/s/${sub}/broadcasts/${id}`;
  const load = async (sub: string, id: string) => {
    const b = await ctx.as((tx) => getBroadcast(tx, sub, id));
    if (!b) throw new UserFacingError("No broadcast with that id in this account.");
    return b;
  };
  const emailTemplateFor = async (sub: string, id: string | null | undefined) => {
    if (!id) return null;
    const t = await ctx.as((tx) => getEmailTemplate(tx, sub, id));
    if (!t) throw new UserFacingError("No email template with that id in this account.");
    return t;
  };
  /** Saves the merged draft and says how many contacts it would go to now. */
  const save = async (sub: string, id: string, args: Args) => {
    const b = await load(sub, id);
    const input = mergeBroadcast(b, args, await emailTemplateFor(sub, args.email_template_id));
    const audience = await ctx.as(async (tx) => {
      await saveBroadcast(tx, sub, id, input);
      return audienceSize(tx, sub, input.audience, input.channel ?? "email");
    });
    return { id, audience, url: url(sub, id) };
  };

  tool(
    "get_broadcast",
    "One broadcast: its name, channel, status, subject and message (or WhatsApp template), audience, A/B test, schedule, delivery counts and up to 50 failed recipients; for email, sent, delivered, opened, clicked, bounced and unsubscribed, and each A/B version's results. For each email's opens and clicks use get_email_events with broadcast_id.",
    { ...subArg, broadcast_id: z.uuid() },
    async ({ sub_account_id, broadcast_id }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      const b = await load(sub, broadcast_id);
      const [stats, ab] = await ctx.as((tx) =>
        Promise.all([
          b.channel === "email" ? broadcastEmailStats(tx, sub, broadcast_id) : Promise.resolve(null),
          b.channel === "email" && b.abTest ? broadcastAbStats(tx, sub, broadcast_id) : Promise.resolve(null),
        ]),
      );
      const { design, ...rest } = b;
      return { ...rest, designed: Boolean(design), stats, abTest: b.abTest ? { ...(b.abTest as object), results: ab } : null, url: url(sub, broadcast_id) };
    },
    { readOnly: true },
  );

  tool(
    "create_broadcast",
    "Create a draft email or WhatsApp broadcast (admins), with its content and audience if given. Nothing is sent: check it, send_broadcast_test, then send_broadcast. Returns its id and how many contacts it would go to now (email: contacts with an email who haven't unsubscribed; WhatsApp: a phone number with a country code).",
    { ...subArg, name: z.string().min(1).max(120), ...contentArgs },
    async ({ sub_account_id, name, ...args }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      await emailTemplateFor(sub, args.email_template_id);
      const id = await ctx.as((tx) => createBroadcast(tx, a.scope, name));
      return save(sub, id, { name, ...args });
    },
  );

  tool(
    "update_broadcast",
    "Change a draft or scheduled-but-not-started broadcast: name, content, audience or A/B test. Only what's passed changes (audience and ab_test are replaced as a whole). Returns how many contacts it would go to now.",
    { ...subArg, broadcast_id: z.uuid(), name: z.string().min(1).max(120).optional(), ...contentArgs },
    async ({ sub_account_id, broadcast_id, ...args }) => {
      const a = await account(sub_account_id);
      return save(a.scope.subAccountId, broadcast_id, args);
    },
  );

  tool(
    "send_broadcast_test",
    `Send a test of an email broadcast to up to ${BROADCAST_TEST_MAX} addresses (comma separated), with the merge fields filled from the first matching contact. Nothing goes to the audience. Returns the addresses it went to.`,
    { ...subArg, broadcast_id: z.uuid(), to: z.string().min(3).max(1000) },
    async ({ sub_account_id, broadcast_id, to }) => {
      const a = await account(sub_account_id);
      return ctx.as((tx) => sendBroadcastTest(tx, ctx.service, { subAccountId: a.scope.subAccountId, userId: ctx.userId }, broadcast_id, to));
    },
  );

  tool(
    "send_broadcast",
    "Send a broadcast now, or schedule it with scheduled_at (ISO time in the future). Admins only. It goes to everyone in its audience (unsubscribed and Do not disturb contacts are skipped) and can't be taken back once sending starts. Ask the user first and tell them how many contacts it goes to. Returns that number.",
    { ...subArg, broadcast_id: z.uuid(), scheduled_at: z.iso.datetime({ offset: true }).optional() },
    async ({ sub_account_id, broadcast_id, scheduled_at }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      const recipients = await ctx.as((tx) => startBroadcast(tx, sub, broadcast_id, ctx.origin, scheduled_at ? new Date(scheduled_at) : null));
      return { recipients, scheduledAt: scheduled_at ?? null, url: url(sub, broadcast_id) };
    },
    { destructive: true },
  );

  tool(
    "cancel_broadcast",
    "Stop a scheduled or sending broadcast (admins): messages not sent yet are dropped; ones already sent stay sent.",
    { ...subArg, broadcast_id: z.uuid() },
    async ({ sub_account_id, broadcast_id }) => {
      const a = await account(sub_account_id);
      await load(a.scope.subAccountId, broadcast_id);
      await ctx.as((tx) => cancelBroadcast(tx, broadcast_id));
      return { ok: true };
    },
    { destructive: true },
  );

  tool(
    "resend_broadcast",
    "A new draft email broadcast with the same content for the people who didn't open (who: not_opened) or didn't click (not_clicked) a sent email broadcast. Send it with send_broadcast.",
    { ...subArg, broadcast_id: z.uuid(), who: z.enum(["not_opened", "not_clicked"]).default("not_opened") },
    async ({ sub_account_id, broadcast_id, who }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      const id = await ctx.as((tx) => createResendBroadcast(tx, a.scope, broadcast_id, who));
      return { id, url: url(sub, id) };
    },
  );

  tool(
    "duplicate_broadcast",
    "A draft copy of a broadcast (content, audience and A/B test; name gets \"(copy)\").",
    { ...subArg, broadcast_id: z.uuid() },
    async ({ sub_account_id, broadcast_id }) => {
      const a = await account(sub_account_id);
      const id = await ctx.as((tx) => duplicateBroadcast(tx, a.scope, broadcast_id));
      return { id, url: url(a.scope.subAccountId, id) };
    },
  );

  tool(
    "delete_broadcast",
    "Delete a broadcast (admins). Messages it already sent stay in the contacts' conversations. Ask the user first.",
    { ...subArg, broadcast_id: z.uuid() },
    async ({ sub_account_id, broadcast_id }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      await load(sub, broadcast_id);
      await ctx.as((tx) => deleteBroadcast(tx, sub, broadcast_id));
      return { ok: true };
    },
    { destructive: true },
  );
}
