import "server-only";
import { assignManualAction, bulkEnroll, contactAutomations, deleteCall, getContact, deleteCustomField, getWorkflow, listCustomFields, pinNote, updateCustomField, UserFacingError } from "@asr/core";
import { z } from "zod";
import { requireModuleAccess } from "./access";
import { subArg, type McpCtx, type ToolFn } from "./context";

const objectArg = z.enum(["contact", "opportunity"]).default("contact");

/**
 * The smaller contact actions of the contact page and Settings → Custom fields: pinning notes, deleting a logged call,
 * editing and deleting custom fields, adding contacts to an automation and handing a manual action to someone. Each runs
 * as the person under RLS, through the same core functions as the app.
 */
export function contactExtraTools(tool: ToolFn, ctx: McpCtx) {
  tool(
    "pin_contact_note",
    "Pin a note to the top of its contact's notes, or unpin it (pinned false). Note ids from get_contact.",
    { ...subArg, note_id: z.uuid(), pinned: z.boolean().default(true) },
    async ({ sub_account_id, note_id, pinned }) => {
      const a = await ctx.account(sub_account_id);
      await ctx.as((tx) => pinNote(tx, a.scope.subAccountId, note_id, pinned));
      return { ok: true, pinned };
    },
  );

  tool(
    "delete_contact_call",
    "Delete a logged call (the person who logged it, or an admin). Ids from list_contact_calls.",
    { ...subArg, call_id: z.uuid() },
    async ({ sub_account_id, call_id }) => {
      const a = await ctx.account(sub_account_id);
      await ctx.as((tx) => deleteCall(tx, a.scope.subAccountId, call_id));
      return { ok: true };
    },
    { destructive: true },
  );

  /** The field with this key, or a clear error naming where keys come from. */
  async function fieldByKey(sub: string, object: "contact" | "opportunity", key: string) {
    const f = (await ctx.as((tx) => listCustomFields(tx, sub, object))).find((d) => d.key === key);
    if (!f) throw new UserFacingError(`No ${object === "contact" ? "contact" : "deal"} field with the key "${key}" (list_custom_fields shows them).`);
    return f;
  }

  tool(
    "update_custom_field",
    "Rename a custom field, change its choices (select, multi_select, radio) or placeholder (admins). Pass only what changes. The key and type stay, so forms, merge fields and saved values keep working; removing a choice leaves values already saved as they are.",
    {
      ...subArg,
      object: objectArg,
      field_key: z.string().min(1).max(80),
      label: z.string().min(1).max(60).optional(),
      options: z.array(z.string().min(1).max(200)).max(100).optional(),
      placeholder: z.string().max(100).optional(),
    },
    async ({ sub_account_id, object, field_key, label, options, placeholder }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      const f = await fieldByKey(sub, object, field_key);
      if (f.isSystem || f.readOnly) throw new UserFacingError("This field is filled by the app and can't be changed.");
      await ctx.as((tx) =>
        updateCustomField(tx, sub, f.id, { label: label ?? f.label, options: options ?? f.options, placeholder: placeholder === undefined ? f.placeholder : placeholder || null }),
      );
      const now = await fieldByKey(sub, object, field_key);
      return { key: now.key, label: now.label, type: now.type, options: now.options, placeholder: now.placeholder };
    },
  );

  tool(
    "delete_custom_field",
    "Delete a custom field and its value on every contact (or deal) of the account (admins). Forms and merge fields that use it then show nothing. Not the app's own fields. Ask the user first.",
    { ...subArg, object: objectArg, field_key: z.string().min(1).max(80) },
    async ({ sub_account_id, object, field_key }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      const f = await fieldByKey(sub, object, field_key);
      await ctx.as((tx) => deleteCustomField(tx, sub, f.id));
      return { ok: true, key: f.key };
    },
    { destructive: true },
  );

  tool(
    "add_contacts_to_automation",
    "Start an automation for contacts, like \"Add to automation\" on the contacts list: each starts at the first step; contacts already in it are skipped. The automation must be on (set_workflow_status). Up to 5,000 contacts. Ask the user first: its steps may send messages.",
    { ...subArg, workflow_id: z.uuid(), contact_ids: z.array(z.uuid()).min(1).max(5000) },
    async ({ sub_account_id, workflow_id, contact_ids }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "automations");
      const sub = a.scope.subAccountId;
      const wf = await ctx.as((tx) => getWorkflow(tx, sub, workflow_id));
      if (!wf) throw new UserFacingError("No automation with that id in this client account.");
      const ids = [...new Set(contact_ids)];
      const added = await ctx.as((tx) => bulkEnroll(tx, workflow_id, ids));
      return { added, skipped: ids.length - added, automation: wf.name };
    },
  );

  tool(
    "list_contact_automations",
    "The automations a contact is in (the contact page's Automations card): every running one with its next step (`next.label`, `next.at`) and its place (`step` of `total`), then the last 10 that finished, failed or were stopped. Each run's `id` is the enrollment_id for stop_workflow_run. Also `choices`: switched-on automations they aren't in now, for add_contacts_to_automation.",
    { ...subArg, contact_id: z.uuid() },
    async ({ sub_account_id, contact_id }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "automations");
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        if (!(await getContact(tx, sub, contact_id))) throw new UserFacingError("No contact with that id.");
        const { runs, choices } = await contactAutomations(tx, sub, contact_id);
        return {
          runs: runs.map((r) => ({
            id: r.id,
            workflow_id: r.workflowId,
            name: r.name,
            status: r.status,
            automation_status: r.workflowStatus,
            enrolled_at: r.enrolledAt,
            ended_at: r.endedAt,
            next: r.next,
            ...(r.stepOf ? { step: r.stepOf.step, total: r.stepOf.total } : {}),
            ...(r.error ? { error: r.error } : {}),
            url: `${ctx.origin}/s/${sub}/automations/${r.workflowId}`,
          })),
          choices,
        };
      });
    },
  );

  tool(
    "assign_manual_action",
    "Give an open manual action (list_manual_actions) to someone on the team: user_id from list_account_people, \"me\", or null for anyone.",
    { ...subArg, action_id: z.uuid(), user_id: z.union([z.uuid(), z.literal("me"), z.null()]) },
    async ({ sub_account_id, action_id, user_id }) => {
      const a = await ctx.account(sub_account_id);
      const who = user_id === "me" ? a.scope.userId : user_id;
      await ctx.as((tx) => assignManualAction(tx, a.scope.subAccountId, action_id, who));
      return { ok: true, assignedTo: who };
    },
  );
}
