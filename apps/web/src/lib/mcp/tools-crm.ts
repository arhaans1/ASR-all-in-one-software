import "server-only";
import {
  addNote,
  bulkAddTag,
  bulkRemoveTag,
  createContact,
  createOpportunity,
  deleteContact,
  getBoard,
  getContact,
  listContactOpportunities,
  listContacts,
  listNotes,
  listPipelineSummaries,
  listStages,
  listTags,
  moveOpportunity,
  setOpportunityStatus,
  updateContact,
  UserFacingError,
  type DealStatus,
} from "@asr/core";
import { z } from "zod";
import { subArg, type McpCtx, type ToolFn } from "./context";

const contactFields = {
  first_name: z.string().max(100).optional(),
  last_name: z.string().max(100).optional(),
  email: z.string().max(200).optional(),
  phone: z.string().max(30).optional().describe("With country code, e.g. +91 98765 43210"),
  company_name: z.string().max(200).optional(),
  source: z.string().max(100).optional(),
};

/** Contacts and opportunities (deals). */
export function crmTools(tool: ToolFn, ctx: McpCtx) {
  const contactUrl = (sub: string, id: string) => `${ctx.origin}/s/${sub}/contacts/${id}`;

  tool(
    "search_contacts",
    "Find contacts by name, email or phone, or list the newest. Optionally only those with a tag.",
    { ...subArg, query: z.string().max(200).optional(), tag: z.string().max(50).optional(), limit: z.number().int().min(1).max(200).default(25), offset: z.number().int().min(0).default(0) },
    async ({ sub_account_id, query, tag, limit, offset }) => {
      const a = await ctx.account(sub_account_id);
      const r = await ctx.as((tx) => listContacts(tx, a.scope.subAccountId, { q: query, tag, limit, offset }));
      return {
        total: r.total,
        contacts: r.rows.map((c) => ({ id: c.id, firstName: c.firstName, lastName: c.lastName, email: c.email, phone: c.phone, company: c.companyName, tags: c.tags, source: c.source, createdAt: c.createdAt })),
      };
    },
    { readOnly: true },
  );

  tool(
    "get_contact",
    "A contact's details with their notes and deals.",
    { ...subArg, contact_id: z.uuid() },
    async ({ sub_account_id, contact_id }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const c = await getContact(tx, sub, contact_id);
        if (!c) throw new UserFacingError("No contact with that id.");
        const [notes, deals] = await Promise.all([listNotes(tx, sub, contact_id).catch(() => []), listContactOpportunities(tx, sub, contact_id).catch(() => [])]);
        return { ...c, url: contactUrl(sub, contact_id), notes, deals };
      });
    },
    { readOnly: true },
  );

  tool(
    "create_contact",
    "Add a contact (needs at least a name, email or phone).",
    { ...subArg, ...contactFields, tags: z.array(z.string().max(50)).max(50).default([]) },
    async ({ sub_account_id, first_name, last_name, email, phone, company_name, source, tags }) => {
      const a = await ctx.account(sub_account_id);
      const c = await ctx.as((tx) => createContact(tx, a.scope, { firstName: first_name, lastName: last_name, email, phone, companyName: company_name, source, tags }));
      return { id: c.id, url: contactUrl(a.scope.subAccountId, c.id) };
    },
  );

  tool(
    "update_contact",
    "Change a contact's details. Only the fields you pass change.",
    { ...subArg, contact_id: z.uuid(), ...contactFields },
    async ({ sub_account_id, contact_id, ...f }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const c = await getContact(tx, sub, contact_id);
        if (!c) throw new UserFacingError("No contact with that id.");
        await updateContact(tx, sub, contact_id, {
          firstName: f.first_name ?? c.firstName,
          lastName: f.last_name ?? c.lastName,
          email: f.email ?? c.email,
          phone: f.phone ?? c.phone,
          companyName: f.company_name ?? c.companyName,
          source: f.source ?? c.source,
          tags: c.tags,
        });
        return { ok: true, url: contactUrl(sub, contact_id) };
      });
    },
  );

  tool(
    "tag_contacts",
    "Add or remove a tag on one or more contacts (tags can start automations).",
    { ...subArg, contact_ids: z.array(z.uuid()).min(1).max(500), tag: z.string().min(1).max(50), remove: z.boolean().default(false) },
    async ({ sub_account_id, contact_ids, tag, remove }) => {
      const a = await ctx.account(sub_account_id);
      await ctx.as((tx) => (remove ? bulkRemoveTag(tx, a.scope.subAccountId, contact_ids, tag) : bulkAddTag(tx, a.scope.subAccountId, contact_ids, tag)));
      return { ok: true };
    },
  );

  tool("list_tags", "All contact tags in use, with counts.", { ...subArg }, async ({ sub_account_id }) => {
    const a = await ctx.account(sub_account_id);
    return ctx.as((tx) => listTags(tx, a.scope.subAccountId));
  }, { readOnly: true });

  tool("add_contact_note", "Add a note to a contact (shared with the team).", { ...subArg, contact_id: z.uuid(), body: z.string().min(1).max(10_000) }, async ({ sub_account_id, contact_id, body }) => {
    const a = await ctx.account(sub_account_id);
    const n = await ctx.as((tx) => addNote(tx, a.scope, contact_id, { body }));
    return { id: n.id };
  });

  tool("delete_contact", "Delete a contact and their history. Only when the user clearly asks.", { ...subArg, contact_id: z.uuid() }, async ({ sub_account_id, contact_id }) => {
    const a = await ctx.account(sub_account_id);
    const ok = await ctx.as((tx) => deleteContact(tx, a.scope.subAccountId, contact_id));
    if (!ok) throw new UserFacingError("No contact with that id (or your role can't delete contacts).");
    return { ok: true };
  }, { destructive: true });

  // ── Opportunities ──
  tool("list_pipelines", "Deal pipelines with their stages (ids for creating and moving deals).", { ...subArg }, async ({ sub_account_id }) => {
    const a = await ctx.account(sub_account_id);
    const sub = a.scope.subAccountId;
    return ctx.as(async (tx) => {
      const ps = await listPipelineSummaries(tx, sub);
      return Promise.all(ps.map(async (p) => ({ ...p, stages: await listStages(tx, sub, p.id) })));
    });
  }, { readOnly: true });

  tool(
    "list_opportunities",
    "A pipeline's deals by stage (open by default), with values and contacts.",
    { ...subArg, pipeline_id: z.uuid(), status: z.enum(["open", "won", "lost", "abandoned"]).default("open") },
    async ({ sub_account_id, pipeline_id, status }) => {
      const a = await ctx.account(sub_account_id);
      const board = await ctx.as((tx) => getBoard(tx, a.scope.subAccountId, pipeline_id, status as DealStatus));
      return board.map((s) => ({
        stageId: s.id,
        stage: s.name,
        total: s.total,
        deals: s.opportunities.map((d) => ({ id: d.id, title: d.title, value: d.value, currency: d.currency, status: d.status, contactId: d.contactId, contact: d.contactName, createdAt: d.createdAt, updatedAt: d.updatedAt })),
      }));
    },
    { readOnly: true },
  );

  tool(
    "create_opportunity",
    "Create a deal for a contact in a pipeline stage.",
    { ...subArg, pipeline_id: z.uuid(), stage_id: z.uuid(), contact_id: z.uuid(), title: z.string().min(1).max(200), value: z.number().min(0).default(0), currency: z.string().length(3).default("INR") },
    async ({ sub_account_id, pipeline_id, stage_id, contact_id, title, value, currency }) => {
      const a = await ctx.account(sub_account_id);
      const o = await ctx.as((tx) => createOpportunity(tx, a.scope, { pipelineId: pipeline_id, stageId: stage_id, contactId: contact_id, title, value, currency }));
      return { id: o.id, url: `${ctx.origin}/s/${a.scope.subAccountId}/opportunities?pipeline=${pipeline_id}` };
    },
  );

  tool(
    "update_opportunity",
    "Move a deal to another stage and/or mark it won, lost (with a reason) or abandoned.",
    { ...subArg, opportunity_id: z.uuid(), stage_id: z.uuid().optional(), status: z.enum(["open", "won", "lost", "abandoned"]).optional(), lost_reason: z.string().max(500).optional() },
    async ({ sub_account_id, opportunity_id, stage_id, status, lost_reason }) => {
      const a = await ctx.account(sub_account_id);
      await ctx.as(async (tx) => {
        if (stage_id) await moveOpportunity(tx, a.scope.subAccountId, opportunity_id, stage_id);
        if (status) await setOpportunityStatus(tx, a.scope.subAccountId, opportunity_id, status, lost_reason);
      });
      return { ok: true };
    },
  );
}
