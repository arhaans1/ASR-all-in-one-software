import "server-only";
import {
  addContactEmail,
  DuplicateContactError,
  listContactEmails,
  makeContactEmailPrimary,
  removeContactEmail,
  setContactEmailSignIn,
  createCustomFieldGroup,
  deleteCustomFieldGroup,
  moveCustomFieldGroup,
  moveCustomFields,
  renameCustomFieldGroup,
  ACTIVITY_KINDS,
  contactActivity,
  contactActivityCounts,
  dealHistory,
  type ActivityKind,
  finishManualActions,
  getSmartList,
  listManualActions,
  MANUAL_ACTION_VIEWS,
  type ManualActionView,
  BILLING_CHANNELS,
  billingDetailsLink,
  contactBilling,
  deliverMessage,
  requestBillingDetails,
  createCustomObject,
  createObjectRecord,
  deleteCustomObject,
  deleteObjectRecord,
  getCustomObject,
  getObjectRecord,
  linkRecordContacts,
  listCustomObjects,
  listObjectRecords,
  setCustomObjectFields,
  unlinkRecordContact,
  updateObjectRecord,
  createCompaniesFromContacts,
  createCompany,
  deleteCompany,
  getCompany,
  listCompanies,
  setContactsCompany,
  updateCompany,
  DEAL_STATUSES,
  LIFECYCLE_STAGES,
  contactLifecycle,
  contactTouchDates,
  contactStages,
  FIELD_OPS,
  setContactDnd,
  addNote,
  logCall,
  setContactOwner,
  listCalls,
  CALL_OUTCOMES,
  bulkAddTag,
  bulkRemoveTag,
  createContact,
  createTask,
  listAccountPeople,
  deleteTask,
  listTasks,
  setTaskDone,
  TASK_VIEWS,
  type TaskView,
  updateTask,
  createCustomField,
  CUSTOM_FIELD_TYPES,
  type CustomFieldType,
  createOpportunity,
  DuplicateDealError,
  deleteContact,
  fieldSections,
  formatCustomValue,
  getBoard,
  getContact,
  listContactOpportunities,
  listContacts,
  listCustomFieldGroups,
  listCustomFields,
  listNotes,
  listPipelineSummaries,
  listStages,
  listTags,
  moveOpportunity,
  getOpportunity,
  updateOpportunity,
  deleteOpportunity,
  parseCustomValues,
  setOpportunityStatus,
  updateContact,
  updateContactCustomFields,
  setLeadScore,
  UserFacingError,
  type DealStatus,
  linkRecordTo,
  unlinkRecordFrom,
  importObjectRecords,
  OBJECT_IMPORT_MAX_ROWS,
  teamPhones,
} from "@asr/core";
import { touchSummary } from "@asr/core/tracking-fields";
import { CUSTOM_FIELD_TYPE_KEYS } from "@asr/core/field-types";
import { z } from "zod";
import { phoneOut } from "./team-phone";
import { rangeArgs } from "./date-args";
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
  /** A number or email that's taken: the error says whose, with the contact's id and link. */
  const naming = <T>(sub: string, work: Promise<T>) =>
    work.catch((error: unknown) => {
      if (!(error instanceof DuplicateContactError) || !error.owner.contactId) throw error;
      const id = error.owner.contactId;
      throw new UserFacingError(`${error.message} Their contact id is ${id} (${contactUrl(sub, id)}): use that contact, or ask the user about merging (merge_contacts).`);
    });

  tool(
    "search_contacts",
    "Find contacts by name, email or phone, or list the newest, each with its lifecycle stage. Optionally only those with a tag, in some lifecycle stages, or matching field conditions (all must match): is, is_not, contains, empty, not_empty on any field; before / after on date (YYYY-MM-DD), date-and-time (YYYY-MM-DDTHH:MM) and time (HH:MM) fields; gt / lt on number and amount fields.",
    {
      ...subArg,
      query: z.string().max(200).optional(),
      tag: z.string().max(50).optional(),
      field_conditions: z
        .array(z.object({ key: z.string().regex(/^[a-z0-9_]{1,64}$/).describe("first_name, last_name, email, phone, company_name, source, lead_score (gt / lt / is), or a custom field key"), op: z.enum(FIELD_OPS), value: z.string().max(200).default("") }))
        .max(10)
        .optional(),
      deal: z
        .object({ pipeline_id: z.uuid().optional(), stage_id: z.uuid().optional(), status: z.enum(DEAL_STATUSES).optional(), none: z.boolean().optional() })
        .optional()
        .describe("Only contacts with a deal matching every part given (pipeline, stage, status); with none: true, only contacts without one. {} = has any deal."),
      stages: z
        .array(z.enum(LIFECYCLE_STAGES))
        .max(4)
        .optional()
        .describe("Only contacts in any of these lifecycle stages. Set automatically, never by hand: customer = a payment or won deal in the last 12 months, past_customer = only earlier, prospect = an open deal, lead = everything else"),
      smart_list_id: z.uuid().optional().describe("Only contacts in this smart list (list_smart_lists); the other filters narrow it further"),
      limit: z.number().int().min(1).max(200).default(25),
      offset: z.number().int().min(0).default(0),
    },
    async ({ sub_account_id, query, tag, field_conditions, deal, stages, smart_list_id, limit, offset }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      const r = await ctx.as(async (tx) => {
        const list = smart_list_id ? await getSmartList(tx, sub, smart_list_id) : null;
        if (smart_list_id && !list) throw new UserFacingError("No smart list with that id (list_smart_lists shows them).");
        const base = list?.filter ?? {};
        return listContacts(tx, sub, {
          ...base,
          ...(query ? { q: query } : {}),
          tag,
          fields: [...(base.fields ?? []), ...(field_conditions ?? [])].slice(0, 20),
          deal: deal ? { pipelineId: deal.pipeline_id, stageId: deal.stage_id, status: deal.status, none: deal.none } : base.deal,
          stages: stages?.length ? stages : base.stages,
          limit,
          offset,
        }).then(async (res) => ({ ...res, stageOf: await contactStages(tx, sub, res.rows.map((c) => c.id)) }));
      });
      return {
        total: r.total,
        contacts: r.rows.map((c) => ({ id: c.id, firstName: c.firstName, lastName: c.lastName, email: c.email, phone: c.phone, company: c.companyName, companyId: c.companyId, tags: c.tags, leadScore: c.leadScore, lifecycleStage: r.stageOf.get(c.id) ?? null, dndChannels: c.dndChannels, source: c.source, createdAt: c.createdAt })),
      };
    },
    { readOnly: true },
  );

  tool(
    "get_contact",
    "A contact's details with their notes and deals. `details` lists their custom fields by group (e.g. Qualifying details, Tracking details). `lifecycle` is their lifecycle stage (lead, prospect, customer, past_customer; set automatically from payments and deals) and why: the newest payment, paid invoice or won deal, else the newest open deal (amounts and deal names only with the Payments / Opportunities module). `touches` is the first and latest touch in plain words (channel such as \"fb / cpc\" or \"Google ad\", source, medium, campaign, adset, adName, campaignId, adsetId, adId, placement, landing / last page, referrer, and the date of that tracked visit), or null when nothing was tracked; the raw UTMs and ids are in `details` under Tracking details.",
    { ...subArg, contact_id: z.uuid() },
    async ({ sub_account_id, contact_id }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const c = await getContact(tx, sub, contact_id);
        if (!c) throw new UserFacingError("No contact with that id.");
        const [notes, deals, defs, groups, lifecycle, dates, otherEmails] = await Promise.all([
          listNotes(tx, sub, contact_id).catch(() => []),
          listContactOpportunities(tx, sub, contact_id).catch(() => []),
          listCustomFields(tx, sub),
          listCustomFieldGroups(tx, sub),
          contactLifecycle(tx, contact_id),
          contactTouchDates(tx, sub, contact_id),
          listContactEmails(tx, sub, contact_id),
        ]);
        const values = (c.customFields ?? {}) as Record<string, unknown>;
        const details = fieldSections(defs, groups)
          .map((s) => ({
            group: s.group?.name ?? "Other details",
            fields: s.fields.filter((f) => values[f.key] !== undefined && values[f.key] !== "").map((f) => ({ key: f.key, label: f.label, value: formatCustomValue(f, values[f.key]), readOnly: f.readOnly })),
          }))
          .filter((s) => s.fields.length);
        const first = touchSummary(values, "first");
        const latest = touchSummary(values, "latest");
        const touches =
          first || latest
            ? {
                first: first ? { ...first, at: (dates.first ?? c.createdAt).toISOString() } : null,
                latest: latest ? { ...latest, at: dates.latest?.toISOString() ?? null } : null,
              }
            : null;
        return { ...c, otherEmails, url: contactUrl(sub, contact_id), lifecycle, touches, details, notes, deals };
      });
    },
    { readOnly: true },
  );

  tool(
    "list_custom_fields",
    "The contact (or deal) custom fields of the client account, by group in display order, with their keys, types and choices. Read-only fields are filled by the app.",
    { ...subArg, object: z.enum(["contact", "opportunity"]).default("contact") },
    async ({ sub_account_id, object }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const [defs, groups] = await Promise.all([listCustomFields(tx, sub, object), listCustomFieldGroups(tx, sub, object)]);
        return fieldSections(defs, groups).map((s) => ({
          group: s.group ? { id: s.group.id, name: s.group.name, system: s.group.kind === "system" } : null,
          fields: s.fields.map((f) => ({ key: f.key, label: f.label, type: f.type, options: f.options, readOnly: f.readOnly })),
        }));
      });
    },
    { readOnly: true },
  );

  tool(
    "create_custom_field",
    "Add a contact (or deal) custom field (admins), optionally under a group. Its key (returned) is how forms (create_form kind custom), update_contact and merge fields such as {{contact.<key>}} refer to it. Types: text, textarea, list (text-box list: several entries; give them one per line, stored as a list), email, phone, url, number, monetary, select / multi_select / radio (need options), checkbox (yes/no), date, time (stored HH:MM), datetime (stored YYYY-MM-DDTHH:MM, local time). If a field with the same name exists, its key is returned instead.",
    {
      ...subArg,
      label: z.string().min(1).max(60).describe("Field name, e.g. Budget"),
      type: z.enum(CUSTOM_FIELD_TYPES.map((t) => t.type) as [CustomFieldType, ...CustomFieldType[]]),
      options: z.array(z.string().min(1).max(200)).max(100).optional().describe("Choices for select, multi_select and radio"),
      placeholder: z.string().max(100).optional(),
      object: z.enum(["contact", "opportunity"]).default("contact"),
      group: z.string().min(1).max(40).optional().describe("Group (heading) to put a new field under, by name; made if it doesn't exist"),
    },
    async ({ sub_account_id, label, type, options, placeholder, object, group }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const existing = (await listCustomFields(tx, sub, object)).find((f) => f.label.toLowerCase() === label.trim().toLowerCase());
        if (existing) return { id: existing.id, key: existing.key, label: existing.label, type: existing.type, options: existing.options, created: false };
        const id = await createCustomField(tx, { agencyId: a.scope.agencyId, subAccountId: sub }, { object, label, type, options: options ?? [], placeholder });
        if (group) {
          const g = (await listCustomFieldGroups(tx, sub, object)).find((x) => x.name.toLowerCase() === group.trim().toLowerCase());
          await moveCustomFields(tx, sub, [id], g?.id ?? (await createCustomFieldGroup(tx, { agencyId: a.scope.agencyId, subAccountId: sub }, { object, name: group })));
        }
        const f = (await listCustomFields(tx, sub, object)).find((x) => x.id === id)!;
        return { id: f.id, key: f.key, label: f.label, type: f.type, options: f.options, created: true };
      });
    },
  );

  tool(
    "save_custom_field_group",
    "Add a custom field group (a heading fields show under on the contact or deal page), rename one (group_id), or move it up / down. The system groups (Qualifying details, Tracking details) can move but not be renamed. Admins (who can change custom fields).",
    { ...subArg, object: z.enum(["contact", "opportunity"]).default("contact"), group_id: z.uuid().optional(), name: z.string().min(1).max(40).optional(), move: z.enum(["up", "down"]).optional() },
    async ({ sub_account_id, object, group_id, name, move }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      if (!group_id && !name) throw new UserFacingError("Give a name to add a group, or group_id to change one.");
      const id = await ctx.as(async (tx) => {
        let gid = group_id;
        if (!gid) gid = await createCustomFieldGroup(tx, { agencyId: a.scope.agencyId, subAccountId: sub }, { object, name: name! });
        else if (name) await renameCustomFieldGroup(tx, sub, gid, name);
        if (move) await moveCustomFieldGroup(tx, sub, object, gid, move);
        return gid;
      });
      return { id };
    },
  );

  tool(
    "delete_custom_field_group",
    "Delete a custom field group; its fields move to Ungrouped and keep their values. Not the system groups. Admins.",
    { ...subArg, group_id: z.uuid() },
    async ({ sub_account_id, group_id }) => {
      const a = await ctx.account(sub_account_id);
      await ctx.as((tx) => deleteCustomFieldGroup(tx, a.scope.subAccountId, group_id));
      return { ok: true };
    },
    { destructive: true },
  );

  tool(
    "move_custom_fields",
    "Put custom fields (by key, from list_custom_fields) under a group (group_id), or Ungrouped (group_id null), after the fields already there. Admins.",
    { ...subArg, object: z.enum(["contact", "opportunity"]).default("contact"), field_keys: z.array(z.string().min(1).max(80)).min(1).max(500), group_id: z.uuid().nullable() },
    async ({ sub_account_id, object, field_keys, group_id }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      await ctx.as(async (tx) => {
        const defs = await listCustomFields(tx, sub, object);
        const ids = field_keys.map((k) => {
          const f = defs.find((d) => d.key === k);
          if (!f) throw new UserFacingError(`No ${object === "contact" ? "contact" : "deal"} field with the key "${k}" (list_custom_fields shows them).`);
          return f.id;
        });
        await moveCustomFields(tx, sub, ids, group_id);
      });
      return { ok: true };
    },
  );

  tool(
    "create_contact",
    "Add a contact (needs at least a name, email or phone). A phone number (in any format) or email belongs to one contact in an account: when someone already has it, nothing is added and the error gives that contact's id, to use or update instead.",
    { ...subArg, ...contactFields, tags: z.array(z.string().max(50)).max(50).default([]) },
    async ({ sub_account_id, first_name, last_name, email, phone, company_name, source, tags }) => {
      const a = await ctx.account(sub_account_id);
      const c = await naming(a.scope.subAccountId, ctx.as((tx) => createContact(tx, a.scope, { firstName: first_name, lastName: last_name, email, phone, companyName: company_name, source, tags })));
      return { id: c.id, url: contactUrl(a.scope.subAccountId, c.id) };
    },
  );

  tool(
    "update_contact",
    "Change a contact's details. Only the fields you pass change. A phone or email another contact has is refused, with that contact's id (merge_contacts makes them one, after asking the user). A new email replaces the main one; add_contact_email keeps both. custom_fields sets custom fields by key (list_custom_fields); an empty string clears one. Read-only fields can't be set. lead_score sets their lead score (a whole number; raising it can start \"Lead score reached\" automations). owner_user_id sets the contact's owner (a user id from list_account_people, \"me\", or null for nobody).",
    {
      ...subArg,
      contact_id: z.uuid(),
      ...contactFields,
      custom_fields: z.record(z.string().max(80), z.string().max(10_000)).optional(),
      lead_score: z.number().int().min(-1_000_000_000).max(1_000_000_000).optional(),
      owner_user_id: z.union([z.uuid(), z.literal("me"), z.null()]).optional(),
    },
    async ({ sub_account_id, contact_id, custom_fields, lead_score, owner_user_id, ...f }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      return naming(sub, ctx.as(async (tx) => {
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
        if (custom_fields && Object.keys(custom_fields).length) {
          const defs = await listCustomFields(tx, sub);
          const unknown = Object.keys(custom_fields).filter((k) => !defs.some((d) => d.key === k && !d.readOnly));
          if (unknown.length) throw new UserFacingError(`Unknown or read-only custom field: ${unknown.join(", ")}. Use list_custom_fields.`);
          const parsed = parseCustomValues(defs, custom_fields);
          if (parsed.errors.length) throw new UserFacingError(parsed.errors[0]!);
          await updateContactCustomFields(tx, sub, contact_id, { set: parsed.set, clear: parsed.clear });
        }
        if (lead_score !== undefined) await setLeadScore(tx, sub, contact_id, lead_score);
        if (owner_user_id !== undefined) await setContactOwner(tx, sub, contact_id, owner_user_id === "me" ? a.scope.userId : owner_user_id);
        return { ok: true, url: contactUrl(sub, contact_id) };
      }));
    },
  );

  tool(
    "add_contact_email",
    "Add another email to a contact, beside the main one: it finds the same contact on forms, bookings and checkouts, and signs in to the member portal. Messages still go to the main email. get_contact lists them as otherEmails.",
    { ...subArg, contact_id: z.uuid(), email: z.string().max(320) },
    async ({ sub_account_id, contact_id, email }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      return naming(sub, ctx.as(async (tx) => {
        if (!(await getContact(tx, sub, contact_id))) throw new UserFacingError("No contact with that id.");
        await addContactEmail(tx, a.scope, contact_id, email);
        return { otherEmails: await listContactEmails(tx, sub, contact_id), url: contactUrl(sub, contact_id) };
      }));
    },
  );

  tool(
    "change_contact_email",
    "Change one of a contact's other emails (email_id from get_contact's otherEmails): allow_sign_in or stop_sign_in for the member portal (one typed on a public page onto someone who already has access waits for this; ask the user first), make_main (the old main email stays as another one), or remove.",
    { ...subArg, contact_id: z.uuid(), email_id: z.uuid(), change: z.enum(["allow_sign_in", "stop_sign_in", "make_main", "remove"]) },
    async ({ sub_account_id, contact_id, email_id, change }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        if (!(await listContactEmails(tx, sub, contact_id)).some((e) => e.id === email_id)) throw new UserFacingError("No such email on that contact (get_contact lists otherEmails).");
        if (change === "remove") await removeContactEmail(tx, sub, contact_id, email_id);
        else if (change === "make_main") await makeContactEmailPrimary(tx, sub, contact_id, email_id);
        else await setContactEmailSignIn(tx, sub, contact_id, email_id, change === "allow_sign_in");
        return { email: (await getContact(tx, sub, contact_id))?.email ?? null, otherEmails: await listContactEmails(tx, sub, contact_id), url: contactUrl(sub, contact_id) };
      });
    },
    { destructive: true },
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

  tool(
    "log_contact_call",
    "Log a call the team made or took on their own phone (docs/CONTACTS.md \"Call log\"): how it went, minutes, notes and when (ISO time, default now). The app places no calls itself.",
    {
      ...subArg,
      contact_id: z.uuid(),
      outcome: z.enum(Object.keys(CALL_OUTCOMES) as [keyof typeof CALL_OUTCOMES, ...(keyof typeof CALL_OUTCOMES)[]]),
      direction: z.enum(["outbound", "inbound"]).optional(),
      minutes: z.number().min(0).max(1440).optional(),
      notes: z.string().max(10_000).optional(),
      called_at: z.iso.datetime({ offset: true }).optional(),
    },
    async ({ sub_account_id, contact_id, outcome, direction, minutes, notes, called_at }) => {
      const a = await ctx.account(sub_account_id);
      const id = await ctx.as((tx) => logCall(tx, a.scope, contact_id, { outcome, direction, durationMinutes: minutes, notes, calledAt: called_at ? new Date(called_at) : undefined }));
      return { id };
    },
  );

  tool(
    "get_contact_activity",
    "A contact's timeline, newest first (the centre of the contact page): messages, calls, notes, tasks, appointments, deals, payments, form submissions and automations, each with a one-line title, a short excerpt, who did it and an app link; notes say whether they're pinned; form submissions carry every question and answer as submitted (`answers`: label, value, file names; a drawn signature reads Signed (drawn signature)), `disqualified` and `form_id` (the submission's id is the item's `id`). Also counts per kind (the page's filter chips). Parts whose module the person doesn't have are empty. Optionally only some kinds; up to 200 items (default 50); pass `before` (the last item's `at`) for older items while `has_more` is true.",
    {
      ...subArg,
      contact_id: z.uuid(),
      kinds: z.array(z.enum(Object.keys(ACTIVITY_KINDS) as [ActivityKind, ...ActivityKind[]])).max(9).optional(),
      limit: z.number().int().min(1).max(200).default(50),
      before: z.iso.datetime({ offset: true }).optional().describe("Only items before this time (the `at` of the last item you have)."),
    },
    async ({ sub_account_id, contact_id, kinds, limit, before }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        if (!(await getContact(tx, sub, contact_id))) throw new UserFacingError("No contact with that id.");
        const items = await contactActivity(tx, sub, contact_id, { kinds, limit: limit + 1, before: before ? new Date(before) : undefined });
        const counts = await contactActivityCounts(tx, sub, contact_id);
        return {
          items: items.slice(0, limit).map((i) => ({
            id: i.id,
            kind: i.kind,
            at: i.at,
            title: i.title,
            detail: i.detail,
            by: i.by,
            startsAt: i.startsAt,
            ...(i.kind === "note" ? { pinned: Boolean(i.pinned) } : {}),
            ...(i.direction ? { direction: i.direction } : {}),
            ...(i.kind === "form" && i.answers
              ? {
                  form_id: i.formId,
                  disqualified: Boolean(i.disqualified),
                  answers: i.answers.map((a) => ({
                    label: a.label,
                    value: a.signature ? "Signed (drawn signature)" : a.value,
                    ...(a.files ? { files: a.files.map((f) => f.name) } : {}),
                  })),
                }
              : {}),
            ...(i.channel ? { channel: i.channel } : {}),
            url: i.href ? `${ctx.origin}/s/${sub}${i.href}` : null,
          })),
          has_more: items.length > limit,
          counts,
          url: contactUrl(sub, contact_id),
        };
      });
    },
    { readOnly: true },
  );

  tool("list_contact_calls", "A contact's logged calls, newest first: direction, outcome, duration_seconds, notes, called_at, logged_by.", { ...subArg, contact_id: z.uuid() }, async ({ sub_account_id, contact_id }) => {
    const a = await ctx.account(sub_account_id);
    const calls = await ctx.as((tx) => listCalls(tx, a.scope.subAccountId, contact_id));
    return calls.map((c) => ({ id: c.id, direction: c.direction, outcome: c.outcome, duration_seconds: c.durationSeconds, notes: c.notes, called_at: c.calledAt, logged_by: c.loggedByName }));
  }, { readOnly: true });

  tool(
    "set_contact_dnd",
    "Set Do not disturb for a contact: the channels listed get nothing (no manual messages, automations or broadcasts). Pass [] to turn it off. Only when the user asks, or the contact asked not to be contacted.",
    { ...subArg, contact_id: z.uuid(), channels: z.array(z.enum(["email", "whatsapp"])).max(2) },
    async ({ sub_account_id, contact_id, channels }) => {
      const a = await ctx.account(sub_account_id);
      const dnd = await ctx.as((tx) => setContactDnd(tx, a.scope, contact_id, channels));
      return { contact_id, dnd_channels: dnd };
    },
  );

  tool("delete_contact", "Delete a contact and their history. Only when the user clearly asks.", { ...subArg, contact_id: z.uuid() }, async ({ sub_account_id, contact_id }) => {
    const a = await ctx.account(sub_account_id);
    const ok = await ctx.as((tx) => deleteContact(tx, a.scope.subAccountId, contact_id));
    if (!ok) throw new UserFacingError("No contact with that id (or your role can't delete contacts).");
    return { ok: true };
  }, { destructive: true });

  // ── Companies ──
  const companyUrl = (sub: string, id: string) => `${ctx.origin}/s/${sub}/contacts/companies/${id}`;
  const companyArgs = {
    name: z.string().min(1).max(200),
    website: z.string().max(300).nullish(),
    phone: z.string().max(40).nullish(),
    email: z.string().max(200).nullish(),
    address: z.string().max(500).nullish(),
    industry: z.string().max(100).nullish(),
    description: z.string().max(5000).nullish().describe("Notes about the company"),
    gstin: z.string().max(20).nullish().describe("GSTIN (15 characters); sets the state and PAN from it"),
    pan: z.string().max(10).nullish(),
    state_code: z.string().max(2).nullish().describe("Two-digit GST state code of the billing address, e.g. 27 for Maharashtra"),
  };
  tool("list_companies", "The account's companies (the businesses contacts work at), with contact and open-deal counts. Search by name, website or industry.", { ...subArg, query: z.string().max(200).optional() }, async ({ sub_account_id, query }) => {
    const a = await ctx.account(sub_account_id);
    const rows = await ctx.as((tx) => listCompanies(tx, a.scope.subAccountId, { q: query }));
    return rows.map((c) => ({ ...c, url: companyUrl(a.scope.subAccountId, c.id) }));
  });
  tool("get_company", "One company with its contacts and their deals.", { ...subArg, company_id: z.uuid() }, async ({ sub_account_id, company_id }) => {
    const a = await ctx.account(sub_account_id);
    const c = await ctx.as((tx) => getCompany(tx, a.scope.subAccountId, company_id));
    if (!c) throw new UserFacingError("No company with that id in this account.");
    return { ...c, url: companyUrl(a.scope.subAccountId, c.id) };
  });
  tool(
    "create_company",
    "Add a company. Contacts whose company name matches it (ignoring case) are linked to it. Names are unique in an account.",
    { ...subArg, ...companyArgs },
    async ({ sub_account_id, state_code, ...input }) => {
      const a = await ctx.account(sub_account_id);
      const id = await ctx.as((tx) => createCompany(tx, a.scope, { ...input, stateCode: state_code }));
      return { id, url: companyUrl(a.scope.subAccountId, id) };
    },
  );
  tool(
    "update_company",
    "Change a company (send every field; left-out optional fields are cleared). A new name follows onto its contacts.",
    { ...subArg, company_id: z.uuid(), ...companyArgs },
    async ({ sub_account_id, company_id, state_code, ...input }) => {
      const a = await ctx.account(sub_account_id);
      await ctx.as((tx) => updateCompany(tx, a.scope.subAccountId, company_id, { ...input, stateCode: state_code }));
      return { ok: true };
    },
  );
  tool(
    "link_contacts_to_company",
    "Link contacts to a company (their company name becomes the company's), or with company_id null, unlink them.",
    { ...subArg, contact_ids: z.array(z.uuid()).min(1).max(500), company_id: z.uuid().nullable() },
    async ({ sub_account_id, contact_ids, company_id }) => {
      const a = await ctx.account(sub_account_id);
      return { changed: await ctx.as((tx) => setContactsCompany(tx, a.scope.subAccountId, contact_ids, company_id)) };
    },
  );
  tool("create_companies_from_contacts", "Make a company for every company name typed on contacts that has none yet, and link those contacts.", { ...subArg }, async ({ sub_account_id }) => {
    const a = await ctx.account(sub_account_id);
    return ctx.as((tx) => createCompaniesFromContacts(tx, a.scope));
  });
  tool("delete_company", "Delete a company. Its contacts stay (unlinked, with the company name kept). Only when the user clearly asks.", { ...subArg, company_id: z.uuid() }, async ({ sub_account_id, company_id }) => {
    const a = await ctx.account(sub_account_id);
    await ctx.as((tx) => deleteCompany(tx, a.scope.subAccountId, company_id));
    return { ok: true };
  }, { destructive: true });

  // ── Custom objects ──
  tool(
    "get_contact_billing",
    "A contact's billing details (their company's name, GSTIN, PAN, billing address and state), as documents prefill them, and the link to the hosted form where the contact can fill them in themselves (works for 30 days).",
    { ...subArg, contact_id: z.uuid() },
    async ({ sub_account_id, contact_id }) => {
      const a = await ctx.account(sub_account_id);
      const b = await ctx.as((tx) => contactBilling(tx, a.scope.subAccountId, contact_id));
      if (!b) throw new UserFacingError("No contact with that id in this account.");
      return { ...b, formLink: billingDetailsLink((await ctx.audience(a.scope.subAccountId)).links ?? ctx.origin, contact_id) };
    },
  );
  tool(
    "request_billing_details",
    "Send a contact the billing details form link (company name, GSTIN, billing address, state, PAN) by email or WhatsApp. What they submit lands on their company and is used on proposals, estimates, contracts and invoices.",
    { ...subArg, contact_id: z.uuid(), channel: z.enum(BILLING_CHANNELS), message: z.string().max(2000).optional().describe("Optional text; {{first_name}}, {{business}} and {{link}} are filled in") },
    async ({ sub_account_id, contact_id, channel, message }) => {
      const a = await ctx.account(sub_account_id);
      const { link, queued } = await ctx.as((tx) => requestBillingDetails(tx, a.scope, { contactId: contact_id, channel, origin: ctx.origin, message }));
      return { link, status: await ctx.service((tx) => deliverMessage(tx, queued)) };
    },
  );

  const objectUrl = (sub: string, id: string) => `${ctx.origin}/s/${sub}/contacts/objects/${id}`;
  const fieldArg = z.object({
    key: z.string().max(40).optional().describe("An existing field's key, to keep it (and its values). Leave out for a new field."),
    label: z.string().min(1).max(60),
    type: z.enum(CUSTOM_FIELD_TYPE_KEYS),
    options: z.array(z.string().max(200)).max(100).optional().describe("Choices, for select / multi_select / radio"),
  });
  const valuesArg = z
    .record(z.string(), z.string().max(10_000))
    .optional()
    .describe('Field values as text, keyed by field key or label, e.g. {"price": "4500000", "Status": "For sale"}. Empty text clears a field.');
  tool("list_custom_objects", "The account's custom objects (record types like Properties or Vehicles) with their fields and record counts.", { ...subArg }, async ({ sub_account_id }) => {
    const a = await ctx.account(sub_account_id);
    const rows = await ctx.as((tx) => listCustomObjects(tx, a.scope.subAccountId));
    return rows.map((o) => ({ ...o, url: objectUrl(a.scope.subAccountId, o.id) }));
  }, { readOnly: true });
  tool(
    "create_custom_object",
    "Create a custom object (admins only), e.g. name \"Property\", plural \"Properties\", primary_label \"Address\", with fields. Up to 20 objects and 50 fields each.",
    {
      ...subArg,
      name: z.string().min(1).max(40),
      plural_name: z.string().min(1).max(40),
      primary_label: z.string().max(40).optional().describe('What each record\'s name is called (default "Name")'),
      description: z.string().max(500).optional(),
      fields: z.array(fieldArg).max(50).default([]),
    },
    async ({ sub_account_id, name, plural_name, primary_label, description, fields }) => {
      const a = await ctx.account(sub_account_id);
      const id = await ctx.as((tx) => createCustomObject(tx, a.scope, { name, pluralName: plural_name, primaryLabel: primary_label, description, fields }));
      return { id, url: objectUrl(a.scope.subAccountId, id) };
    },
  );
  tool(
    "set_custom_object_fields",
    "Replace a custom object's fields (admins only). Send every field to keep, with its key; fields left out are removed (their values hidden). A saved field keeps its type.",
    { ...subArg, object_id: z.string().max(40).describe("The object's id or key"), fields: z.array(fieldArg).max(50) },
    async ({ sub_account_id, object_id, fields }) => {
      const a = await ctx.account(sub_account_id);
      return { fields: await ctx.as((tx) => setCustomObjectFields(tx, a.scope.subAccountId, object_id, fields)) };
    },
  );
  tool("delete_custom_object", "Delete a custom object and all its records (admins only). Only when the user clearly asks.", { ...subArg, object_id: z.uuid() }, async ({ sub_account_id, object_id }) => {
    const a = await ctx.account(sub_account_id);
    await ctx.as((tx) => deleteCustomObject(tx, a.scope.subAccountId, object_id));
    return { ok: true };
  }, { destructive: true });
  tool(
    "list_object_records",
    "A custom object's records (newest first), with field values and linked-contact counts. Search by name.",
    { ...subArg, object_id: z.string().max(40).describe("The object's id or key"), query: z.string().max(200).optional(), limit: z.number().int().min(1).max(1000).default(200) },
    async ({ sub_account_id, object_id, query, limit }) => {
      const a = await ctx.account(sub_account_id);
      return ctx.as(async (tx) => {
        const o = await getCustomObject(tx, a.scope.subAccountId, object_id);
        if (!o) throw new UserFacingError("No custom object with that id or key in this account.");
        const rows = await listObjectRecords(tx, a.scope.subAccountId, o.id, { q: query, limit });
        return rows.map((r) => ({ ...r, url: `${objectUrl(a.scope.subAccountId, o.id)}/${r.id}` }));
      });
    },
    { readOnly: true },
  );
  tool("get_object_record", "One custom object record with its values and linked contacts, deals and companies (the ones the user can see).", { ...subArg, record_id: z.uuid() }, async ({ sub_account_id, record_id }) => {
    const a = await ctx.account(sub_account_id);
    const r = await ctx.as((tx) => getObjectRecord(tx, a.scope.subAccountId, record_id));
    if (!r) throw new UserFacingError("No record with that id in this account.");
    const { object, ...rest } = r;
    return { ...rest, object: { id: object.id, key: object.key, name: object.name, fields: object.fields }, url: `${objectUrl(a.scope.subAccountId, object.id)}/${r.id}` };
  }, { readOnly: true });
  tool(
    "create_object_record",
    "Add a record to a custom object, optionally linked to contacts.",
    { ...subArg, object_id: z.string().max(40).describe("The object's id or key"), name: z.string().min(1).max(200), values: valuesArg, contact_ids: z.array(z.uuid()).max(500).optional() },
    async ({ sub_account_id, object_id, name, values, contact_ids }) => {
      const a = await ctx.account(sub_account_id);
      const id = await ctx.as((tx) => createObjectRecord(tx, a.scope, object_id, { name, values, contactIds: contact_ids }));
      return { id };
    },
  );
  tool(
    "update_object_record",
    "Change a record's name and/or field values (only the fields sent change).",
    { ...subArg, record_id: z.uuid(), name: z.string().min(1).max(200).optional(), values: valuesArg },
    async ({ sub_account_id, record_id, name, values }) => {
      const a = await ctx.account(sub_account_id);
      await ctx.as((tx) => updateObjectRecord(tx, a.scope.subAccountId, record_id, { name, values }));
      return { ok: true };
    },
  );
  tool(
    "link_object_record_contacts",
    "Link contacts to a custom object record, or with unlink: true, unlink them.",
    { ...subArg, record_id: z.uuid(), contact_ids: z.array(z.uuid()).min(1).max(500), unlink: z.boolean().default(false) },
    async ({ sub_account_id, record_id, contact_ids, unlink }) => {
      const a = await ctx.account(sub_account_id);
      if (!unlink) return { linked: await ctx.as((tx) => linkRecordContacts(tx, a.scope, record_id, contact_ids)) };
      await ctx.as(async (tx) => {
        for (const id of contact_ids) await unlinkRecordContact(tx, a.scope.subAccountId, record_id, id);
      });
      return { unlinked: contact_ids.length };
    },
  );
  tool(
    "link_object_record_to",
    "Link deals or companies to a custom object record (GoHighLevel's associations), or with unlink: true, unlink them. Deal ids come from list_opportunities, company ids from list_companies.",
    { ...subArg, record_id: z.uuid(), kind: z.enum(["deal", "company"]), ids: z.array(z.uuid()).min(1).max(500), unlink: z.boolean().default(false) },
    async ({ sub_account_id, record_id, kind, ids, unlink }) => {
      const a = await ctx.account(sub_account_id);
      if (!unlink) return { linked: await ctx.as((tx) => linkRecordTo(tx, a.scope, record_id, kind, ids)) };
      await ctx.as(async (tx) => {
        for (const id of ids) await unlinkRecordFrom(tx, a.scope.subAccountId, record_id, kind, id);
      });
      return { unlinked: ids.length };
    },
  );
  tool(
    "import_object_records",
    `Add many records to a custom object at once (up to ${OBJECT_IMPORT_MAX_ROWS}), like Import CSV: each row maps column names to text. The name goes under the object's name label (or "Name"); other columns match fields by label or key; a "Contact email" or "Contact phone" column links the record to that contact. Rows with a bad value are skipped and listed.`,
    {
      ...subArg,
      object_id: z.string().max(40).describe("The object's id or key"),
      rows: z.array(z.record(z.string().max(100), z.string().max(5000))).min(1).max(OBJECT_IMPORT_MAX_ROWS),
    },
    async ({ sub_account_id, object_id, rows }) => {
      const a = await ctx.account(sub_account_id);
      return ctx.as((tx) => importObjectRecords(tx, a.scope, object_id, rows));
    },
  );
  tool("delete_object_record", "Delete a custom object record (its contacts stay). Only when the user clearly asks.", { ...subArg, record_id: z.uuid() }, async ({ sub_account_id, record_id }) => {
    const a = await ctx.account(sub_account_id);
    await ctx.as((tx) => deleteObjectRecord(tx, a.scope.subAccountId, record_id));
    return { ok: true };
  }, { destructive: true });

  // ── Tasks ──
  const taskOut = (sub: string, t: Awaited<ReturnType<typeof listTasks>>[number]) => ({
    id: t.id,
    title: t.title,
    notes: t.body || undefined,
    due_at: t.dueAt?.toISOString() ?? null,
    status: t.status,
    completed_at: t.completedAt?.toISOString() ?? undefined,
    contact: t.contactName === null ? { id: t.contactId, hidden: true } : { id: t.contactId, name: t.contactName, url: contactUrl(sub, t.contactId) },
    assigned_to: t.assignedUserId ? { id: t.assignedUserId, name: t.assigneeName } : null,
    repeat: t.repeatEvery && t.repeatUnit ? `${t.repeatEvery}:${t.repeatUnit}` : undefined,
  });
  const dueArg = z
    .string()
    .max(40)
    .nullable()
    .optional()
    .describe("2026-12-05 15:30 (the account's local time), 2026-12-05 (end of that day), an ISO time with a zone, or null for no due date");
  const assigneeArg = z.string().max(40).nullable().optional().describe('A user id from list_account_people, "me", or null for nobody');
  const repeatArg = z
    .string()
    .max(20)
    .nullable()
    .optional()
    .describe('How often it repeats: "<every>:<unit>" with unit days, weeks, months or years (e.g. "1:weeks", "3:months"), "" or null for never. Needs a due time; marking it done adds the next one, due that much later.');
  const whoId = (v: string | null | undefined) => (v === undefined ? undefined : v === "me" ? ctx.userId : v || null);

  tool("list_account_people", "The people who can open this client account (ids for task assignees, contact owners and notify_team steps), and whether each has a phone number saved, which team WhatsApp notifications go to (the number itself only when you may change it; set_team_member_phone).", { ...subArg }, async ({ sub_account_id }) => {
    const a = await ctx.account(sub_account_id);
    const [rows, phones] = await ctx.as(async (tx) => [await listAccountPeople(tx, a.scope.agencyId, a.scope.subAccountId), await teamPhones(tx, a.scope.agencyId, a.scope.subAccountId)] as const);
    return rows.map((p) => ({ id: p.userId, name: p.name, is_me: p.userId === ctx.userId, ...phoneOut(phones.get(p.userId)) }));
  }, { readOnly: true });

  tool(
    "list_tasks",
    `Follow-up tasks on contacts. view: ${Object.entries(TASK_VIEWS).map(([k, v]) => `${k} (${v.toLowerCase()})`).join(", ")}; "today" is the account's own day. assignee: "me", "unassigned", a user id, or omit for everyone. contact_id: only that contact's tasks.`,
    {
      ...subArg,
      view: z.enum(Object.keys(TASK_VIEWS) as [TaskView, ...TaskView[]]).optional(),
      assignee: z.string().max(40).optional(),
      contact_id: z.uuid().optional(),
      limit: z.number().int().min(1).max(500).optional(),
    },
    async ({ sub_account_id, view, assignee, contact_id, limit }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      const who = assignee === "me" ? ctx.userId : assignee || null;
      if (who && who !== "unassigned" && !z.uuid().safeParse(who).success) throw new UserFacingError('assignee is "me", "unassigned" or a user id from list_account_people.');
      const rows = await ctx.as((tx) => listTasks(tx, sub, { view, assignee: who, contactId: contact_id, limit }));
      return rows.map((t) => taskOut(sub, t));
    },
    { readOnly: true },
  );

  tool(
    "create_task",
    "Add a follow-up task to a contact, optionally with a due time and someone to do it (shows on the contact and on Contacts → Tasks).",
    { ...subArg, contact_id: z.uuid(), title: z.string().min(1).max(200), notes: z.string().max(5000).optional(), due_at: dueArg, assignee: assigneeArg, repeat: repeatArg },
    async ({ sub_account_id, contact_id, title, notes, due_at, assignee, repeat }) => {
      const a = await ctx.account(sub_account_id);
      const id = await ctx.as((tx) => createTask(tx, a.scope, contact_id, { title, body: notes, dueAt: due_at ?? null, assignedUserId: whoId(assignee) ?? null, repeat }));
      return { id, url: contactUrl(a.scope.subAccountId, contact_id) };
    },
  );

  tool(
    "update_task",
    "Change a task's title, notes, due time, assignee or repeat, or mark it done (done: true) or open again (done: false). Marking a repeating task done adds the next one. Only the fields given change.",
    { ...subArg, task_id: z.uuid(), title: z.string().min(1).max(200).optional(), notes: z.string().max(5000).optional(), due_at: dueArg, assignee: assigneeArg, repeat: repeatArg, done: z.boolean().optional() },
    async ({ sub_account_id, task_id, title, notes, due_at, assignee, repeat, done }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      await ctx.as(async (tx) => {
        await updateTask(tx, sub, task_id, { title, body: notes, dueAt: due_at, assignedUserId: whoId(assignee), repeat });
        if (done !== undefined) await setTaskDone(tx, sub, task_id, done);
      });
      return { ok: true };
    },
  );

  tool("delete_task", "Delete a task. Prefer update_task with done: true for finished work.", { ...subArg, task_id: z.uuid() }, async ({ sub_account_id, task_id }) => {
    const a = await ctx.account(sub_account_id);
    await ctx.as((tx) => deleteTask(tx, a.scope.subAccountId, task_id));
    return { ok: true };
  }, { destructive: true });

  // ── Manual actions (docs/AUTOMATIONS-MCP.md "Manual actions") ──
  tool(
    "list_manual_actions",
    `Calls, WhatsApp messages and emails automations asked the team to do by hand (the "Manual action" step); each automation waits until its action is done or skipped. view: ${Object.entries(MANUAL_ACTION_VIEWS).map(([k, v]) => `${k} (${v.toLowerCase()})`).join(", ")}. assignee: "me", "unassigned", a user id, or omit for everyone.`,
    { ...subArg, view: z.enum(Object.keys(MANUAL_ACTION_VIEWS) as [ManualActionView, ...ManualActionView[]]).optional(), assignee: z.string().max(40).optional(), contact_id: z.uuid().optional(), limit: z.number().int().min(1).max(500).optional() },
    async ({ sub_account_id, view, assignee, contact_id, limit }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      const who = assignee === "me" ? ctx.userId : assignee || null;
      if (who && who !== "unassigned" && !z.uuid().safeParse(who).success) throw new UserFacingError('assignee is "me", "unassigned" or a user id from list_account_people.');
      const rows = await ctx.as((tx) => listManualActions(tx, sub, { view, assignee: who, contactId: contact_id, limit }));
      return rows.map((m) => ({
        id: m.id,
        kind: m.kind,
        title: m.title,
        instructions: m.instructions,
        status: m.status,
        note: m.note || undefined,
        contact: m.contactName,
        contactId: m.contactId,
        phone: m.phone,
        email: m.email,
        automation: m.workflowName,
        assignedTo: m.assigneeName,
        doneBy: m.completedByName,
        doneAt: m.completedAt,
        createdAt: m.createdAt,
        url: contactUrl(sub, m.contactId),
      }));
    },
    { readOnly: true },
  );

  tool(
    "finish_manual_action",
    "Mark manual actions done or skipped (outcome), with an optional note shown in the automation's history; each automation then carries on at once. Up to 200 ids.",
    { ...subArg, action_ids: z.array(z.uuid()).min(1).max(200), outcome: z.enum(["done", "skipped"]), note: z.string().max(2000).optional() },
    async ({ sub_account_id, action_ids, outcome, note }) => {
      const a = await ctx.account(sub_account_id);
      const changed = await ctx.as((tx) => finishManualActions(tx, a.scope.subAccountId, action_ids, { outcome, note }));
      return { changed };
    },
  );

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
    "get_deal_history",
    "A deal's history, oldest first (like History in the deal window): when it was added and each change of stage, pipeline, value, owner and status, with who made it (null: an automation, an import or a form) and when.",
    { ...subArg, opportunity_id: z.uuid() },
    async ({ sub_account_id, opportunity_id }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      const rows = await ctx.as((tx) => dealHistory(tx, sub, opportunity_id));
      if (!rows.length) throw new UserFacingError("No deal with that id (or you can't see it).");
      return rows.map((r) => ({ at: r.at, kind: r.kind, change: r.text, from: r.from, to: r.to, by: r.by }));
    },
    { readOnly: true },
  );

  tool(
    "list_opportunities",
    "Deals by stage (open by default), with values and contacts: one pipeline (pipeline_id), or every pipeline in the account when it's left out.",
    { ...subArg, pipeline_id: z.uuid().optional().describe("Leave out for all pipelines"), status: z.enum(["open", "won", "lost", "abandoned"]).default("open"), added_range: rangeArgs.range.describe("Only deals added in these days, e.g. today, this_week, last_month"), added_from: z.iso.date().optional().describe("Only deals added on or after, YYYY-MM-DD"), added_to: z.iso.date().optional().describe("Only deals added on or before, YYYY-MM-DD") },
    async ({ sub_account_id, pipeline_id, status, added_range, added_from, added_to }) => {
      const added = added_range ? { range: added_range } : { from: added_from, to: added_to };
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      const stagesOf = (board: Awaited<ReturnType<typeof getBoard>>) =>
        board.map((s) => ({
          stageId: s.id,
          stage: s.name,
          total: s.total,
          deals: s.opportunities.map((d) => ({ id: d.id, title: d.title, value: d.value, currency: d.currency, status: d.status, contactId: d.contactId, contact: d.contactName, createdAt: d.createdAt, updatedAt: d.updatedAt })),
        }));
      if (pipeline_id) return stagesOf(await ctx.as((tx) => getBoard(tx, sub, pipeline_id, status as DealStatus, added)));
      return ctx.as(async (tx) => {
        const out = [];
        // One statement at a time on the transaction's connection.
        for (const p of await listPipelineSummaries(tx, sub)) out.push({ pipelineId: p.id, pipeline: p.name, stages: stagesOf(await getBoard(tx, sub, p.id, status as DealStatus, added)) });
        return out;
      });
    },
    { readOnly: true },
  );

  tool(
    "create_opportunity",
    "Create a deal for a contact in a pipeline stage. Refused when the contact already has an open deal in that pipeline (the error names it: update that one with update_opportunity). allow_duplicate: true adds another only in a pipeline that allows duplicate deals (set_pipeline_duplicate_deals; off by default). With product_id and no value, the value and currency are the product's price.",
    {
      ...subArg,
      pipeline_id: z.uuid(),
      stage_id: z.uuid(),
      contact_id: z.uuid(),
      title: z.string().min(1).max(200),
      value: z.number().min(0).default(0),
      currency: z.string().length(3).default("INR"),
      product_id: z.uuid().optional().describe("The product the deal is for (list_products): a value of 0 takes its price"),
      allow_duplicate: z.boolean().default(false).describe("Add it even though the contact already has an open deal in this pipeline (only where the pipeline allows duplicate deals)"),
    },
    async ({ sub_account_id, pipeline_id, stage_id, contact_id, title, value, currency, product_id, allow_duplicate }) => {
      const a = await ctx.account(sub_account_id);
      const o = await ctx
        .as((tx) => createOpportunity(tx, a.scope, { pipelineId: pipeline_id, stageId: stage_id, contactId: contact_id, title, value, currency, productId: product_id }, undefined, { allowDuplicate: allow_duplicate }))
        .catch((error: unknown) => {
          if (error instanceof DuplicateDealError) {
            throw new UserFacingError(`The contact already has ${error.count === 1 ? "an open deal" : `${error.count} open deals`} in this pipeline, the newest “${error.existing.title}” (id ${error.existing.id}, stage ${error.existing.stageName}). Change that one with update_opportunity${error.canAddAnyway ? ", or pass allow_duplicate: true to add another" : "; this pipeline allows one open deal per contact"}.`, error.code);
          }
          throw error;
        });
      return { id: o.id, url: `${ctx.origin}/s/${a.scope.subAccountId}/opportunities?pipeline=${pipeline_id}` };
    },
  );

  tool(
    "update_opportunity",
    "Change a deal: move it to another stage of its pipeline, mark it won, lost (with a reason) or abandoned, rename it, change its value or the contact it's for. Only what you pass changes. Get the id from list_opportunities.",
    {
      ...subArg,
      opportunity_id: z.uuid(),
      stage_id: z.uuid().optional(),
      status: z.enum(["open", "won", "lost", "abandoned"]).optional(),
      lost_reason: z.string().max(500).optional(),
      title: z.string().trim().min(1).max(200).optional(),
      value: z.number().min(0).max(1e12).optional().describe("In the deal's currency (usually INR)"),
      contact_id: z.uuid().optional(),
    },
    async ({ sub_account_id, opportunity_id, stage_id, status, lost_reason, title, value, contact_id }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      await ctx.as(async (tx) => {
        if (stage_id) await moveOpportunity(tx, sub, opportunity_id, stage_id);
        if (title === undefined && value === undefined && contact_id === undefined) {
          if (status) await setOpportunityStatus(tx, sub, opportunity_id, status, lost_reason);
          return;
        }
        const d = await getOpportunity(tx, sub, opportunity_id);
        if (!d) throw new UserFacingError("That deal no longer exists.");
        const nextStatus = status ?? (d.status as "open" | "won" | "lost" | "abandoned");
        await updateOpportunity(tx, sub, opportunity_id, {
          title: title ?? d.title,
          value: value ?? Number(d.value),
          contactId: contact_id ?? d.contactId,
          status: nextStatus,
          lostReason: lost_reason ?? d.lostReason ?? undefined,
        });
      });
      const d = await ctx.as((tx) => getOpportunity(tx, sub, opportunity_id));
      return { ...d, url: d ? `${ctx.origin}/s/${sub}/opportunities?pipeline=${d.pipelineId}&deal=${d.id}` : null };
    },
  );

  tool(
    "delete_opportunity",
    "Delete a deal for good (its contact stays). Ask the user first.",
    { ...subArg, opportunity_id: z.uuid() },
    async ({ sub_account_id, opportunity_id }) => {
      const a = await ctx.account(sub_account_id);
      await ctx.as((tx) => deleteOpportunity(tx, a.scope.subAccountId, opportunity_id));
      return { ok: true };
    },
    { destructive: true },
  );
}
