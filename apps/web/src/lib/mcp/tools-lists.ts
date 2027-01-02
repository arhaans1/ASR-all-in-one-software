import "server-only";
import {
  REPORT_PRESETS,
  canManage,
  chatEmbedCode,
  contactFilterSchema,
  createSmartList,
  createTag,
  createTriggerLink,
  deleteTag,
  findDuplicateGroups,
  getContact,
  mergeContacts,
  renameTag,
  tagUses,
  DEAL_STATUSES,
  LIFECYCLE_STAGES,
  deleteSmartList,
  deleteTriggerLink,
  FIELD_OPS,
  getChatWidget,
  getSmartList,
  moveSmartList,
  listSmartLists,
  listTriggerLinks,
  saveChatWidget,
  updateSmartList,
  UserFacingError,
  WEEKDAYS,
  type ContactFilter,
} from "@asr/core";
import { z } from "zod";
import { requireModuleAccess } from "./access";
import { subArg, type McpCtx, type ToolFn } from "./context";

/**
 * Smart lists (docs/CONTACTS.md "Smart lists"), trigger links (docs/AUTOMATIONS-MCP.md "Trigger links") and the website
 * chat widget (docs/CONVERSATIONS.md "Website chat widget"), with the same checks as their pages.
 */

const tags = z.array(z.string().min(1).max(50)).max(20).optional();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional();
/** A smart list's filters, in the connector's snake_case; the same filters as the contacts list. */
export const filterArg = z
  .object({
    query: z.string().max(200).optional().describe("Name, email or phone contains"),
    tags_all: tags.describe("Has every one of these tags"),
    tags_any: tags.describe("Has at least one of these tags"),
    tags_none: tags.describe("Has none of these tags"),
    source: z.string().max(100).optional(),
    created_from: day.describe("Added on or after, YYYY-MM-DD (the account's time zone)"),
    created_to: day.describe("Added on or before, YYYY-MM-DD"),
    created_preset: z.enum(REPORT_PRESETS).optional().describe("Added in these days, always up to date (the account's time zone); not with created_from / created_to"),
    created_within_days: z.number().int().min(1).max(3650).optional().describe("Added in the last N days"),
    has: z.array(z.enum(["email", "phone"])).max(2).optional(),
    missing: z.array(z.enum(["email", "phone"])).max(2).optional(),
    emailable: z.boolean().optional().describe("Can get marketing email (has an email, not unsubscribed, no bounce, email Do not disturb off)"),
    dnd: z.array(z.enum(["email", "whatsapp"])).max(2).optional().describe("Do not disturb is on for any of these"),
    owner: z.string().max(40).optional().describe('"none" for no owner, or a team member\'s user id (list_account_people)'),
    field_conditions: z
      .array(z.object({ key: z.string().regex(/^[a-z0-9_]{1,64}$/), op: z.enum(FIELD_OPS), value: z.string().max(200).default("") }))
      .max(10)
      .optional()
      .describe("All must match; the same as search_contacts"),
    deal: z
      .object({ pipeline_id: z.uuid().optional(), stage_id: z.uuid().optional(), status: z.enum(DEAL_STATUSES).optional(), none: z.boolean().optional() })
      .optional()
      .describe("Has a deal matching every part given; none: true = no deal"),
    stages: z
      .array(z.enum(LIFECYCLE_STAGES))
      .max(4)
      .optional()
      .describe("Lifecycle stage is any of these (set automatically: customer = paid or won a deal in the last 12 months, past_customer = earlier, prospect = open deal, lead = the rest)"),
  })
  .describe("At least one filter");

/** The connector's filter as core stores it; errors name the problem. */
export function toFilter(f: z.infer<typeof filterArg>): ContactFilter {
  const raw = {
    q: f.query,
    tagsAll: f.tags_all,
    tagsAny: f.tags_any,
    tagsNone: f.tags_none,
    source: f.source,
    createdFrom: f.created_from,
    createdTo: f.created_to,
    createdPreset: f.created_preset,
    createdWithinDays: f.created_within_days,
    has: f.has,
    missing: f.missing,
    emailable: f.emailable,
    dnd: f.dnd,
    owner: f.owner,
    fields: f.field_conditions,
    deal: f.deal && { pipelineId: f.deal.pipeline_id, stageId: f.deal.stage_id, status: f.deal.status, none: f.deal.none },
    stages: f.stages,
  };
  const parsed = contactFilterSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    throw new UserFacingError(`Filter ${issue.path.join(".") || ""}: ${issue.message}`.replace("Filter : ", "Filter: "));
  }
  return parsed.data;
}

export function listTools(tool: ToolFn, ctx: McpCtx) {
  // ── Smart lists ──
  const listsUrl = (sub: string, id?: string) => `${ctx.origin}/s/${sub}/contacts${id ? `?list=${id}` : ""}`;
  const contactsAccount = async (sub?: string) => {
    const a = await ctx.account(sub);
    requireModuleAccess(a, "contacts");
    return a;
  };

  tool(
    "list_smart_lists",
    "The client account's smart lists (saved contact filters the team shares), in order, each with its filters and how many contacts match now. Search a list's contacts with search_contacts and smart_list_id.",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await contactsAccount(sub_account_id);
      const lists = await ctx.as((tx) => listSmartLists(tx, a.scope.subAccountId));
      return lists.map((l) => ({ ...l, url: listsUrl(a.scope.subAccountId, l.id) }));
    },
    { readOnly: true },
  );

  tool(
    "save_smart_list",
    "Save a smart list (needs \"Edit contacts\"), or change one with smart_list_id: name and / or filters (filters replace the old ones). Members are worked out when it's opened, so contacts join and leave as they change. Up to 50 per account; names are unique. move (up / down, with smart_list_id) changes its place in the list.",
    { ...subArg, smart_list_id: z.uuid().optional(), name: z.string().min(1).max(80).optional(), filter: filterArg.optional(), move: z.enum(["up", "down"]).optional() },
    async ({ sub_account_id, smart_list_id, name, filter, move }) => {
      const a = await contactsAccount(sub_account_id);
      const sub = a.scope.subAccountId;
      const f = filter ? toFilter(filter) : undefined;
      if (smart_list_id) {
        if (name === undefined && f === undefined && !move) throw new UserFacingError("Pass a new name, filter or move.");
        await ctx.as(async (tx) => {
          if (!(await getSmartList(tx, sub, smart_list_id))) throw new UserFacingError("No smart list with that id (list_smart_lists shows them).");
          if (name !== undefined || f !== undefined) await updateSmartList(tx, sub, smart_list_id, { name, filter: f });
          if (move) await moveSmartList(tx, sub, smart_list_id, move);
        });
        return { id: smart_list_id, url: listsUrl(sub, smart_list_id) };
      }
      if (move) throw new UserFacingError("move needs smart_list_id.");
      if (!name || !f) throw new UserFacingError("A new smart list needs a name and a filter.");
      const id = await ctx.as((tx) => createSmartList(tx, a.scope, name, f));
      return { id, url: listsUrl(sub, id) };
    },
  );

  tool(
    "delete_smart_list",
    "Delete a smart list (needs \"Edit contacts\"). Only the saved filter goes; the contacts stay.",
    { ...subArg, smart_list_id: z.uuid() },
    async ({ sub_account_id, smart_list_id }) => {
      const a = await contactsAccount(sub_account_id);
      await ctx.as((tx) => deleteSmartList(tx, a.scope.subAccountId, smart_list_id));
      return { ok: true };
    },
    { destructive: true },
  );

  // ── Tags (docs/CONTACTS.md "Tags") ──
  const tagAdmin = async (sub?: string) => {
    const a = await ctx.account(sub);
    requireModuleAccess(a, "contacts", { admin: "Only admins can rename or delete tags." });
    return a;
  };

  tool(
    "get_tag_uses",
    "What uses a tag besides contacts: automations, smart lists, broadcasts not sent yet, forms, calendars, products and webinars. Check before renaming or deleting it.",
    { ...subArg, tag: z.string().min(1).max(50) },
    async ({ sub_account_id, tag }) => {
      const a = await contactsAccount(sub_account_id);
      return { uses: await ctx.as((tx) => tagUses(tx, a.scope.subAccountId, tag)) };
    },
    { readOnly: true },
  );

  tool(
    "create_tag",
    "Add a tag to the account's tag list before any contact has it (needs \"Edit contacts\"), so it can be picked in automations, forms and smart lists. If the tag already exists (any case) nothing changes and created is false. Use tag_contacts to put it on contacts.",
    { ...subArg, name: z.string().min(1).max(50) },
    async ({ sub_account_id, name }) => {
      const a = await contactsAccount(sub_account_id);
      return ctx.as((tx) => createTag(tx, { ...a.scope, userId: ctx.userId }, name));
    },
  );

  tool(
    "update_tag",
    "Rename a tag everywhere (admins only): the same as rename_tag, with the tag and its new name. Renaming into a tag that exists merges the two. Returns how many contacts and other items changed.",
    { ...subArg, tag: z.string().min(1).max(50), name: z.string().min(1).max(50) },
    async ({ sub_account_id, tag, name }) => {
      const a = await tagAdmin(sub_account_id);
      return ctx.as((tx) => renameTag(tx, a.scope.subAccountId, tag, name));
    },
  );

  tool(
    "rename_tag",
    "Rename a tag on every contact and wherever it's used (automations, smart lists, unsent broadcasts, forms, calendars, products, webinars), admins only. Renaming into a tag that exists merges the two. \"Tag added\" automations don't start for it. Returns how many contacts and other items changed.",
    { ...subArg, from: z.string().min(1).max(50), to: z.string().min(1).max(50) },
    async ({ sub_account_id, from, to }) => {
      const a = await tagAdmin(sub_account_id);
      return ctx.as((tx) => renameTag(tx, a.scope.subAccountId, from, to));
    },
  );

  tool(
    "delete_tag",
    "Delete a tag: take it off every contact and out of the tag list (admins). What else uses it (get_tag_uses) stays as it is, and \"Tag removed\" automations don't start. Ask the user first.",
    { ...subArg, tag: z.string().min(1).max(50) },
    async ({ sub_account_id, tag }) => {
      const a = await tagAdmin(sub_account_id);
      return { contacts: await ctx.as((tx) => deleteTag(tx, a.scope.subAccountId, tag)) };
    },
    { destructive: true },
  );

  // ── Duplicate contacts (docs/CONTACTS.md "Duplicates") ──
  tool(
    "find_duplicate_contacts",
    "Groups of possible duplicate contacts in the account (up to 100): the same phone number (last 10 digits), then the same full name; oldest first. Each contact has its email, phone, source, tags and when it was added.",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await contactsAccount(sub_account_id);
      const groups = await ctx.as((tx) => findDuplicateGroups(tx, a.scope.subAccountId));
      return { groups, url: `${ctx.origin}/s/${a.scope.subAccountId}/contacts/duplicates` };
    },
    { readOnly: true },
  );

  tool(
    "merge_contacts",
    'Merge contacts into the one to keep (needs "Edit contacts" and "Delete contacts"): their notes, deals, bookings, orders, messages, automation runs, courses and the rest move over, blank details are filled in, tags combined, their emails are kept as other emails that still sign in, and the others are deleted. Nothing is sent and no automation starts. This can\'t be undone: show the user the contacts and which one is kept first. Up to 10 at a time.',
    { ...subArg, keep_id: z.uuid(), merge_ids: z.array(z.uuid()).min(1).max(10) },
    async ({ sub_account_id, keep_id, merge_ids }) => {
      const a = await contactsAccount(sub_account_id);
      const sub = a.scope.subAccountId;
      const merged = await ctx.as(async (tx) => {
        for (const id of [keep_id, ...merge_ids]) if (!(await getContact(tx, sub, id))) throw new UserFacingError(`No contact with id ${id} in this account.`);
        return mergeContacts(tx, keep_id, merge_ids);
      });
      return { merged, kept: keep_id, url: `${ctx.origin}/s/${sub}/contacts/${keep_id}` };
    },
    { destructive: true },
  );

  // ── Trigger links ──
  const linksUrl = (sub: string) => `${ctx.origin}/s/${sub}/automations/links`;
  const automationsAccount = async (sub?: string) => {
    const a = await ctx.account(sub);
    requireModuleAccess(a, "automations");
    return a;
  };

  tool(
    "list_trigger_links",
    "Trigger links: tracked links for emails and WhatsApp messages. Put the merge_tag (e.g. {{trigger_link.webinar}}) in a message; each contact gets their own link, and a click is noted on the contact, starts \"Trigger link clicked\" automations and opens the destination. With clicks and people (distinct contacts).",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await automationsAccount(sub_account_id);
      const links = await ctx.as((tx) => listTriggerLinks(tx, a.scope.subAccountId));
      return { links: links.map((l) => ({ ...l, mergeTag: `{{trigger_link.${l.slug}}}` })), url: linksUrl(a.scope.subAccountId) };
    },
    { readOnly: true },
  );

  tool(
    "create_trigger_link",
    "Create a trigger link (admins with Automations): name, destination_url (https://…) and optional slug (from the name if left out; lowercase letters, numbers and dashes). Returns the merge tag to put in emails and WhatsApp messages. Links can't be edited; delete and create again.",
    { ...subArg, name: z.string().min(1).max(120), destination_url: z.string().max(2000), slug: z.string().max(49).optional() },
    async ({ sub_account_id, name, destination_url, slug }) => {
      const a = await automationsAccount(sub_account_id);
      if (!canManage(a.level)) throw new UserFacingError("Only admins can create trigger links.");
      const link = await ctx.as((tx) => createTriggerLink(tx, a.scope, { name, destinationUrl: destination_url, slug: slug ?? "" }));
      return { ...link, mergeTag: `{{trigger_link.${link.slug}}}`, url: linksUrl(a.scope.subAccountId) };
    },
  );

  tool(
    "delete_trigger_link",
    "Delete a trigger link (admins with Automations). Messages already sent with it stop working, and \"Trigger link clicked\" automations for it never start again. Ask the user first.",
    { ...subArg, link_id: z.uuid() },
    async ({ sub_account_id, link_id }) => {
      const a = await automationsAccount(sub_account_id);
      if (!canManage(a.level)) throw new UserFacingError("Only admins can delete trigger links.");
      await ctx.as((tx) => deleteTriggerLink(tx, a.scope.subAccountId, link_id));
      return { ok: true };
    },
    { destructive: true },
  );

  // ── Website chat widget ──
  const channelsUrl = (sub: string) => `${ctx.origin}/s/${sub}/conversations/channels?tab=chat`;
  const hoursArg = z
    .object({
      on: z.boolean(),
      days: z.array(z.enum(WEEKDAYS)).max(7).optional(),
      from: z.string().regex(/^\d{2}:\d{2}$/).optional().describe("HH:MM, the account's time zone"),
      to: z.string().regex(/^\d{2}:\d{2}$/).optional(),
    })
    .describe("Office hours: outside them the widget says the team is away and when it's back");

  tool(
    "get_chat_widget",
    "The website chat widget's settings (on / off, title, greeting, colour, asks for a phone, office hours, away message, bubble position) and the embed code to paste before </body> on any website. Chats land in Conversations. null if it isn't set up.",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "conversations");
      const w = await ctx.as((tx) => getChatWidget(tx, a.scope.subAccountId));
      return { widget: w && { ...w.settings, embedCode: chatEmbedCode(ctx.origin, w.id) }, url: channelsUrl(a.scope.subAccountId) };
    },
    { readOnly: true },
  );

  tool(
    "update_chat_widget",
    "Set up the website chat widget or change it (admins with Conversations). Only what you pass changes. Returns the embed code.",
    {
      ...subArg,
      enabled: z.boolean().optional(),
      title: z.string().max(60).optional(),
      greeting: z.string().max(300).optional().describe("The first message visitors see"),
      color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
      ask_phone: z.boolean().optional().describe("Ask for a phone number as well as an email"),
      hours: hoursArg.optional(),
      away_message: z.string().max(300).optional(),
      position: z.enum(["left", "right"]).optional(),
    },
    async ({ sub_account_id, enabled, title, greeting, color, ask_phone, hours, away_message, position }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "conversations", { admin: "Only admins can set up the chat widget." });
      const sub = a.scope.subAccountId;
      const id = await ctx.as(async (tx) => {
        const cur = (await getChatWidget(tx, sub))?.settings;
        return saveChatWidget(tx, a.scope, {
          enabled: enabled ?? cur?.enabled ?? true,
          title: title ?? cur?.title ?? "",
          greeting: greeting ?? cur?.greeting ?? "",
          color: color ?? cur?.color,
          askPhone: ask_phone ?? cur?.askPhone ?? false,
          hours: { ...cur?.hours, ...Object.fromEntries(Object.entries(hours ?? {}).filter(([, v]) => v !== undefined)) },
          awayMessage: away_message ?? cur?.awayMessage ?? "",
          position: position ?? cur?.position ?? "right",
        });
      });
      return { ok: true, embedCode: chatEmbedCode(ctx.origin, id), url: channelsUrl(sub) };
    },
  );
}
