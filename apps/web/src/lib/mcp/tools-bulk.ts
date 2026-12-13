import "server-only";
import {
  BULK_BUILTIN_FIELDS,
  bulkAddToPipeline,
  bulkAssignDealOwner,
  bulkDeleteContacts,
  bulkDeleteOpportunities,
  bulkEnrollDealContacts,
  bulkSetDnd,
  bulkSetField,
  bulkSetOwner,
  bulkTagDealContacts,
  bulkUpdateConversations,
  bulkUpdateOpportunities,
  CONVERSATION_BULK_MAX,
  addPeopleToPortal,
  createBroadcastForContacts,
  emailPortalLinkLimit,
  getSmartList,
  LEARNING_BULK_MAX,
  matchingContactIds,
  UserFacingError,
} from "@asr/core";
import type { UserTx } from "@asr/db";
import { z } from "zod";
import { emailPortalSignIn } from "@/lib/portal-link";
import { requireModuleAccess } from "./access";
import type { McpCtx, ToolFn } from "./context";

const subArg = { sub_account_id: z.uuid().optional().describe("Client account id (from list_workspaces)") };

/** Which contacts: ticked ids, or every contact with a tag and / or in a smart list (the list's "Select all matching"). */
const contactTarget = {
  contact_ids: z.array(z.uuid()).min(1).max(5000).optional().describe("The contacts (up to 5,000)"),
  tag: z.string().trim().min(1).max(50).optional().describe("Instead of contact_ids: every contact with this tag"),
  smart_list_id: z.uuid().optional().describe("Instead of contact_ids: every contact in this smart list (list_smart_lists); with tag, both must match"),
};
type ContactTarget = { contact_ids?: string[]; tag?: string; smart_list_id?: string };

const dealIds = z.array(z.uuid()).min(1).max(500).describe("The deals (up to 500; ids from list_opportunities)");

/**
 * The bulk bars of Contacts, Deals (list view) and the Inbox as tools: the same core functions and the same module
 * checks as the app's actions, run as the person (RLS). Counts say how many changed; rows that already matched or
 * that the person can't change are left alone.
 */
export function bulkTools(tool: ToolFn, ctx: McpCtx) {
  const people = (n: number) => `${n.toLocaleString("en-IN")} ${n === 1 ? "contact" : "contacts"}`;

  async function contactIds(tx: UserTx, sub: string, t: ContactTarget): Promise<string[]> {
    const byIds = !!t.contact_ids?.length;
    const byFilter = !!(t.tag || t.smart_list_id);
    if (byIds === byFilter) throw new UserFacingError("Pass either contact_ids, or a tag and / or smart_list_id (not both).");
    if (byIds) return [...new Set(t.contact_ids)];
    const list = t.smart_list_id ? await getSmartList(tx, sub, t.smart_list_id) : null;
    if (t.smart_list_id && !list) throw new UserFacingError("No smart list with that id (list_smart_lists shows them).");
    return matchingContactIds(tx, sub, { ...(list?.filter ?? {}), ...(t.tag ? { tag: t.tag } : {}) });
  }

  const contactsAccount = async (sub: string | undefined, admin?: string) => {
    const a = await ctx.account(sub);
    requireModuleAccess(a, "contacts", admin ? { admin } : {});
    return a;
  };

  // ── Contacts ──

  tool(
    "bulk_set_contact_owner",
    "Contacts list › bulk Assign owner: sets the owner of many contacts to someone on the account's team (list_account_people), or clears it with user_id null.",
    { ...subArg, ...contactTarget, user_id: z.uuid().nullable() },
    async ({ sub_account_id, user_id, ...t }) => {
      const a = await contactsAccount(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const ids = await contactIds(tx, sub, t);
        const changed = ids.length ? await bulkSetOwner(tx, { agencyId: a.scope.agencyId, subAccountId: sub }, ids, user_id) : 0;
        return { matched: ids.length, changed, message: user_id ? `Assigned ${people(changed)}.` : `Removed the owner from ${people(changed)}.` };
      });
    },
  );

  tool(
    "bulk_set_contact_field",
    `Contacts list › bulk Update field: sets one field on many contacts. field is ${BULK_BUILTIN_FIELDS.map((f) => `${f.key} (${f.label})`).join(" or ")}, or a custom field key (list_custom_fields); value null clears it. Values are checked like the contact form (numbers, dates, options).`,
    { ...subArg, ...contactTarget, field: z.string().regex(/^[a-z0-9_]{1,64}$/), value: z.string().max(5000).nullable() },
    async ({ sub_account_id, field, value, ...t }) => {
      const a = await contactsAccount(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const ids = await contactIds(tx, sub, t);
        const changed = ids.length ? await bulkSetField(tx, sub, ids, field, value) : 0;
        return { matched: ids.length, changed, unchanged: ids.length - changed };
      });
    },
  );

  tool(
    "bulk_set_contact_dnd",
    "Contacts list › bulk Do not disturb: turns it on (on: true) or off on email, WhatsApp or both for many contacts. While it's on, nothing is sent to them on that channel (manual messages, automations, broadcasts). Each change is noted on the contact.",
    { ...subArg, ...contactTarget, channels: z.array(z.enum(["email", "whatsapp"])).min(1).max(2), on: z.boolean() },
    async ({ sub_account_id, channels, on, ...t }) => {
      const a = await contactsAccount(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const ids = await contactIds(tx, sub, t);
        const changed = ids.length ? await bulkSetDnd(tx, { agencyId: a.scope.agencyId, subAccountId: sub, userId: ctx.userId }, ids, channels, on) : 0;
        return { matched: ids.length, changed, unchanged: ids.length - changed };
      });
    },
  );

  tool(
    "bulk_add_contacts_to_pipeline",
    "Contacts list › bulk Add to pipeline: a new open deal in stage_id (list_pipelines) for each contact; contacts that already have an open deal in that pipeline are skipped. Needs Opportunities.",
    { ...subArg, ...contactTarget, stage_id: z.uuid() },
    async ({ sub_account_id, stage_id, ...t }) => {
      const a = await contactsAccount(sub_account_id);
      requireModuleAccess(a, "opportunities");
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const ids = await contactIds(tx, sub, t);
        const added = ids.length ? await bulkAddToPipeline(tx, { agencyId: a.scope.agencyId, subAccountId: sub, userId: ctx.userId }, ids, stage_id) : 0;
        return { matched: ids.length, dealsAdded: added, skipped: ids.length - added };
      });
    },
  );

  tool(
    "bulk_delete_contacts",
    "Contacts list › bulk Delete: deletes many contacts with their history. Admins only. Only when the user clearly asks, and say how many first (search_contacts with the same tag / smart list gives the total).",
    { ...subArg, ...contactTarget },
    async ({ sub_account_id, ...t }) => {
      const a = await contactsAccount(sub_account_id, "Only admins can delete contacts.");
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const ids = await contactIds(tx, sub, t);
        const deleted = ids.length ? await bulkDeleteContacts(tx, sub, ids) : 0;
        return { matched: ids.length, deleted };
      });
    },
    { destructive: true },
  );

  tool(
    "create_broadcast_for_contacts",
    "Contacts list › bulk Send broadcast: a draft broadcast to exactly these contacts (up to 5,000). Nothing is sent: write it with the broadcast tools or in the app (the returned url), then send or schedule it. Needs Conversations.",
    { ...subArg, ...contactTarget },
    async ({ sub_account_id, ...t }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "conversations");
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const ids = await contactIds(tx, sub, t);
        const id = await createBroadcastForContacts(tx, { agencyId: a.scope.agencyId, subAccountId: sub, userId: ctx.userId }, ids);
        return { broadcastId: id, recipients: ids.length, url: `${ctx.origin}/s/${sub}/broadcasts/${id}` };
      });
    },
  );

  // ── Deals ──

  const dealsAccount = async (sub: string | undefined) => {
    const a = await ctx.account(sub);
    requireModuleAccess(a, "opportunities");
    return a;
  };

  tool(
    "bulk_update_deals",
    "Deals list › bulk Move / Mark: moves many deals to stage_id and / or sets their status (open, won, lost, abandoned; lost_reason with lost). Reopened deals start over in their stage. Can start \"Deal stage changed\" / \"Deal status changed\" automations.",
    {
      ...subArg,
      deal_ids: dealIds,
      stage_id: z.uuid().optional(),
      status: z.enum(["open", "won", "lost", "abandoned"]).optional(),
      lost_reason: z.string().trim().max(500).optional(),
    },
    async ({ sub_account_id, deal_ids, stage_id, status, lost_reason }) => {
      const a = await dealsAccount(sub_account_id);
      const n = await ctx.as((tx) => bulkUpdateOpportunities(tx, a.scope.subAccountId, deal_ids, { stageId: stage_id, status, lostReason: lost_reason }));
      return { updated: n };
    },
  );

  tool(
    "bulk_assign_deal_owner",
    "Deals list › bulk Assign owner: gives many deals an owner on the account's team (list_account_people), or clears it with user_id null.",
    { ...subArg, deal_ids: dealIds, user_id: z.uuid().nullable() },
    async ({ sub_account_id, deal_ids, user_id }) => {
      const a = await dealsAccount(sub_account_id);
      const n = await ctx.as((tx) => bulkAssignDealOwner(tx, { agencyId: a.scope.agencyId, subAccountId: a.scope.subAccountId }, deal_ids, user_id));
      return { updated: n };
    },
  );

  tool(
    "bulk_tag_deal_contacts",
    "Deals list › bulk Add / Remove tag: adds (or with remove: true, removes) a tag on the contacts of many deals, each contact once. Tags can start automations.",
    { ...subArg, deal_ids: dealIds, tag: z.string().trim().min(1).max(50), remove: z.boolean().default(false) },
    async ({ sub_account_id, deal_ids, tag, remove }) => {
      const a = await dealsAccount(sub_account_id);
      const n = await ctx.as((tx) => bulkTagDealContacts(tx, a.scope.subAccountId, deal_ids, tag, remove ? "remove" : "add"));
      return { contactsChanged: n };
    },
  );

  tool(
    "bulk_add_deal_contacts_to_automation",
    "Deals list › bulk Add to automation: starts an automation that's on (set_workflow_status) for the contacts of many deals, each contact once; contacts already in it are skipped. Ask the user first: its steps may send messages.",
    { ...subArg, deal_ids: dealIds, workflow_id: z.uuid() },
    async ({ sub_account_id, deal_ids, workflow_id }) => {
      const a = await dealsAccount(sub_account_id);
      const r = await ctx.as((tx) => bulkEnrollDealContacts(tx, a.scope.subAccountId, deal_ids, workflow_id));
      return { added: r.added, contacts: r.contacts, skipped: r.contacts - r.added };
    },
  );

  tool(
    "bulk_delete_deals",
    "Deals list › bulk Delete: deletes many deals (the contacts stay). Only when the user clearly asks.",
    { ...subArg, deal_ids: dealIds },
    async ({ sub_account_id, deal_ids }) => {
      const a = await dealsAccount(sub_account_id);
      return { deleted: await ctx.as((tx) => bulkDeleteOpportunities(tx, a.scope.subAccountId, deal_ids)) };
    },
    { destructive: true },
  );

  // ── Inbox ──

  tool(
    "bulk_update_conversations",
    `Inbox › bulk actions on up to ${CONVERSATION_BULK_MAX} conversations: read, unread, close, reopen, star, unstar, or assign (user_id from list_account_people; null: nobody). Deleting is delete_conversations. Needs Conversations.`,
    {
      ...subArg,
      conversation_ids: z.array(z.uuid()).min(1).max(CONVERSATION_BULK_MAX),
      action: z.enum(["read", "unread", "close", "reopen", "star", "unstar", "assign"]),
      user_id: z.uuid().nullable().optional().describe("With assign: who gets them (null: nobody)"),
    },
    async ({ sub_account_id, conversation_ids, action, user_id }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "conversations");
      if (action === "assign" && user_id === undefined) throw new UserFacingError("Pass user_id (or null for nobody) to assign.");
      const input = action === "assign" ? { action, userId: user_id ?? null } : { action };
      return { updated: await ctx.as((tx) => bulkUpdateConversations(tx, a.scope.subAccountId, conversation_ids, input)) };
    },
  );

  // ── Courses & Community › Members & access ──

  /** A course needs Courses, a group needs Community, as on the Members page. */
  const learningAccount = async (sub: string | undefined, target: { course_id?: string; community_id?: string }) => {
    const a = await ctx.account(sub);
    if (target.course_id) requireModuleAccess(a, "courses");
    if (target.community_id) requireModuleAccess(a, "community");
    return a;
  };

  tool(
    "add_people_to_portal",
    `Courses & Community › Members & access › Add people: up to ${LEARNING_BULK_MAX} people by email (a contact is added for anyone new), given a course and / or a group (community_id: the main community or a group). send_links emails each a sign-in link to the member portal (at most ${emailPortalLinkLimit} at a time; ask the user first). For one person with a welcome email, enroll_student or add_community_member; existing contacts: give_course_to_contacts or add_contacts_to_group.`,
    {
      ...subArg,
      people: z
        .array(z.object({ email: z.email(), name: z.string().trim().max(200).optional() }))
        .min(1)
        .max(LEARNING_BULK_MAX),
      course_id: z.uuid().optional(),
      community_id: z.uuid().optional().describe("The main community or a group (list_communities)"),
      send_links: z.boolean().default(false),
    },
    async ({ sub_account_id, people: list, course_id, community_id, send_links }) => {
      if (!course_id && !community_id) throw new UserFacingError("Pass a course_id and / or community_id.");
      if (send_links && list.length > emailPortalLinkLimit) throw new UserFacingError(`Send sign-in links to at most ${emailPortalLinkLimit} people at a time.`);
      const a = await learningAccount(sub_account_id, { course_id, community_id });
      const sub = a.scope.subAccountId;
      const byEmail = new Map<string, string>();
      for (const p of list) {
        const email = p.email.trim().toLowerCase();
        if (!byEmail.get(email)) byEmail.set(email, p.name ?? "");
      }
      const unique = [...byEmail].map(([email, name]) => ({ email, name }));
      const r = await ctx.as((tx) => addPeopleToPortal(tx, { agencyId: a.scope.agencyId, subAccountId: sub }, unique, { courseId: course_id ?? null, communityId: community_id ?? null }));
      let linksSent: number | null = null;
      if (send_links) {
        linksSent = 0;
        for (const p of unique) if ((await emailPortalSignIn(sub, p.email, ctx.origin)) === "sent") linksSent++;
      }
      return { added: r.contactIds.length, newContacts: r.created, contactIds: r.contactIds, linksSent };
    },
  );
}
