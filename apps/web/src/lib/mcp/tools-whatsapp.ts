import "server-only";
import {
  canManage,
  checkWhatsAppBusinessAccount,
  createTemplateFolder,
  deleteTemplate,
  deleteTemplateAtMeta,
  deleteTemplateFolder,
  getTemplate,
  moveTemplateFolder,
  moveTemplatesIntoFolder,
  renameTemplateFolder,
  setWhatsAppBusinessAccount,
  listTemplateFolders,
  listTemplates,
  refreshTemplates,
  saveTemplateDraft,
  submitTemplate,
  templateChoice,
  TEMPLATE_STATUS_LABEL,
  UserFacingError,
  workflowFolderLabel,
  type TemplateRow,
} from "@asr/core";
import { z } from "zod";
import { iso, subArg, type McpCtx, type ToolFn } from "./context";

/**
 * WhatsApp (Cloud API) message templates for AI tools: write one, submit it to Meta through the client's
 * connected WhatsApp Business Account, and check its review status. Drafts are saved as the signed-in admin
 * (RLS); talking to Meta uses the client's saved token with the service role, after that check, as the app does.
 */
export function whatsappTools(tool: ToolFn, ctx: McpCtx) {
  const admin = async (subAccountId?: string) => {
    const a = await ctx.account(subAccountId);
    if (!canManage(a.level)) throw new UserFacingError("Only admins can manage WhatsApp templates.");
    return a;
  };

  /** A template with its status and the step that sends it in an automation. */
  const describe = (t: TemplateRow) => {
    const c = templateChoice(t);
    return {
      id: t.id,
      name: t.name,
      language: t.language,
      category: t.category,
      status: t.status,
      status_label: TEMPLATE_STATUS_LABEL[t.status] ?? t.status,
      rejection_reason: t.rejectionReason,
      submitted_at: iso(t.submittedAt),
      folder_id: t.folderId,
      header: t.headerText,
      body: t.body,
      footer: t.footer,
      buttons: t.buttons,
      variables: c.variables,
      header_variable: c.headerVariable,
      url_buttons: c.urlButtons,
      workflow_step: {
        type: "send_whatsapp",
        channel: "api",
        template: t.name,
        language: t.language,
        params: Array.from({ length: c.variables }, (_, i) => (i === 0 ? "{{contact.first_name}}" : `<value for {{${i + 1}}}>`)),
        ...(c.headerVariable ? { header: "<value for the header's {{1}}>" } : {}),
        ...(c.urlButtons.length ? { urlButtons: c.urlButtons.map((b) => ({ index: b.index, param: "<end of the link>" })) } : {}),
      },
    };
  };

  tool(
    "list_whatsapp_templates",
    "The client's WhatsApp (Cloud API) message templates with their Meta review status (draft, pending = in review, approved, rejected with the reason, paused, disabled) and the folder each is in on the templates page (folder: \"Offers / Diwali\", null = the top level; folders only organise the app, nothing at Meta). folder narrows to one folder (with its subfolders); \"\" = templates in no folder. refresh: true first brings in every template and status from Meta (admins). Only approved templates can be sent.",
    {
      ...subArg,
      approved_only: z.boolean().default(false),
      refresh: z.boolean().default(false),
      folder: z.string().max(250).optional().describe('A folder path, names separated by "/", e.g. "Offers / Diwali" (names case ignored); "" = templates in no folder'),
    },
    async ({ sub_account_id, approved_only, refresh, folder }) => {
      const a = refresh ? await admin(sub_account_id) : await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      const refreshed = refresh ? await ctx.service((tx) => refreshTemplates(tx, sub)) : undefined;
      const [rows, folders] = await ctx.as((tx) => Promise.all([listTemplates(tx, sub, { approvedOnly: approved_only }), listTemplateFolders(tx, sub)]));
      const path = (id: string | null) => (id ? workflowFolderLabel(folders, id) || null : null);
      let picked = rows;
      if (folder !== undefined) {
        const want = folder
          .split("/")
          .map((p) => p.trim().toLowerCase())
          .filter(Boolean)
          .join(" / ");
        if (!want) picked = rows.filter((t) => !t.folderId);
        else {
          if (!folders.some((f) => path(f.id)?.toLowerCase() === want)) throw new UserFacingError(`There's no template folder "${folder.trim()}".`);
          picked = rows.filter((t) => {
            const p = path(t.folderId)?.toLowerCase();
            return !!p && (p === want || p.startsWith(`${want} / `));
          });
        }
      }
      return {
        ...(refreshed !== undefined ? { refreshed } : {}),
        templates: picked.map((t) => ({ ...describe(t), folder: path(t.folderId) })),
        folders: folders.map((f) => ({ id: f.id, path: path(f.id), templates: f.count, templates_with_subfolders: f.total })).sort((x, y) => (x.path ?? "").localeCompare(y.path ?? "", "en", { numeric: true, sensitivity: "base" })),
        url: `${ctx.origin}/s/${sub}/conversations/templates`,
      };
    },
  );

  tool(
    "get_whatsapp_template",
    "One WhatsApp template with its review status, variables, and the automation step (send_whatsapp, channel api) that sends it.",
    { ...subArg, template_id: z.uuid() },
    async ({ sub_account_id, template_id }) => {
      const a = await ctx.account(sub_account_id);
      const t = await ctx.as((tx) => getTemplate(tx, a.scope.subAccountId, template_id));
      if (!t) throw new UserFacingError("No WhatsApp template with that id.");
      return describe(t);
    },
    { readOnly: true },
  );

  tool(
    "create_whatsapp_template",
    "Write a WhatsApp (Cloud API) message template and submit it to Meta for review through the client's connected WhatsApp Business Account (admins; ask the user before submitting). Meta's rules: name lowercase_with_underscores; body up to 1,024 characters with variables {{1}}, {{2}}… in order (not at the very start or end), a sample for each in body_examples; header up to 60 characters with at most {{1}} (header_example); footer up to 60, no variables; up to 10 buttons: QUICK_REPLY { text }, URL { text, url https://… optionally ending in {{1}} with example }, PHONE_NUMBER { text, phone +91… }. Review usually takes minutes to a day; check with get_whatsapp_template. submit: false saves a draft only.",
    {
      ...subArg,
      name: z.string().min(1).max(512).describe("e.g. masterclass_reminder"),
      language: z.string().min(2).max(10).default("en").describe("e.g. en, en_US, hi"),
      category: z.enum(["UTILITY", "MARKETING", "AUTHENTICATION"]).describe("UTILITY: updates about something they asked for; MARKETING: offers, news, reminders to buy; AUTHENTICATION: one-time codes"),
      body: z.string().min(1).max(1024),
      body_examples: z.array(z.string().max(500)).max(20).default([]).describe("A sample value for each body variable, in order"),
      header: z.string().max(60).default(""),
      header_example: z.string().max(200).default(""),
      footer: z.string().max(60).default(""),
      buttons: z
        .array(
          z.object({
            type: z.enum(["QUICK_REPLY", "URL", "PHONE_NUMBER"]),
            text: z.string().min(1).max(25),
            url: z.string().max(2000).optional(),
            example: z.string().max(2000).optional(),
            phone: z.string().max(20).optional(),
          }),
        )
        .max(10)
        .default([]),
      submit: z.boolean().default(true).describe("Submit to Meta now (default); false keeps a draft"),
    },
    async ({ sub_account_id, name, language, category, body, body_examples, header, header_example, footer, buttons, submit }) => {
      const a = await admin(sub_account_id);
      const sub = a.scope.subAccountId;
      const id = await ctx.as((tx) =>
        saveTemplateDraft(tx, a.scope, null, {
          name,
          language,
          category,
          body,
          bodyExamples: body_examples,
          headerText: header,
          headerExample: header_example,
          footer,
          buttons: buttons.map((b) =>
            b.type === "URL" ? { type: "URL" as const, text: b.text, url: b.url ?? "", ...(b.example ? { example: b.example } : {}) } : b.type === "PHONE_NUMBER" ? { type: "PHONE_NUMBER" as const, text: b.text, phone: b.phone ?? "" } : { type: "QUICK_REPLY" as const, text: b.text },
          ),
        }),
      );
      let status = "draft";
      let submitError: string | undefined;
      if (submit) {
        const t = (await ctx.as((tx) => getTemplate(tx, sub, id)))!;
        try {
          status = await ctx.service((tx) => submitTemplate(tx, t));
        } catch (error) {
          // The draft stays: report why Meta (or the connection) refused it.
          if (!(error instanceof UserFacingError)) throw error;
          submitError = error.message;
        }
      }
      return {
        id,
        name,
        language,
        status,
        status_label: TEMPLATE_STATUS_LABEL[status] ?? status,
        ...(submitError ? { submit_error: submitError, next: "Fix the problem, then resubmit it with update_whatsapp_template." } : {}),
        url: `${ctx.origin}/s/${sub}/conversations/templates`,
      };
    },
  );

  const button = z.object({
    type: z.enum(["QUICK_REPLY", "URL", "PHONE_NUMBER"]),
    text: z.string().min(1).max(25),
    url: z.string().max(2000).optional(),
    example: z.string().max(2000).optional(),
    phone: z.string().max(20).optional(),
  });
  const toButton = (b: z.infer<typeof button>) =>
    b.type === "URL" ? { type: "URL" as const, text: b.text, url: b.url ?? "", ...(b.example ? { example: b.example } : {}) } : b.type === "PHONE_NUMBER" ? { type: "PHONE_NUMBER" as const, text: b.text, phone: b.phone ?? "" } : { type: "QUICK_REPLY" as const, text: b.text };
  const found = async (sub: string, id: string) => {
    const t = await ctx.as((tx) => getTemplate(tx, sub, id));
    if (!t) throw new UserFacingError("No WhatsApp template with that id in this account.");
    return t;
  };

  tool(
    "update_whatsapp_template",
    "Change a draft or rejected WhatsApp template and (by default) submit it to Meta again (admins; ask the user before submitting). Only what's passed changes; same rules as create_whatsapp_template. Approved templates can't be edited at Meta: make a new one instead.",
    {
      ...subArg,
      template_id: z.uuid(),
      name: z.string().min(1).max(512).optional(),
      language: z.string().min(2).max(10).optional(),
      category: z.enum(["UTILITY", "MARKETING", "AUTHENTICATION"]).optional(),
      body: z.string().min(1).max(1024).optional(),
      body_examples: z.array(z.string().max(500)).max(20).optional(),
      header: z.string().max(60).optional(),
      header_example: z.string().max(200).optional(),
      footer: z.string().max(60).optional(),
      buttons: z.array(button).max(10).optional(),
      submit: z.boolean().default(true).describe("Submit to Meta after saving (default); false keeps it a draft"),
    },
    async ({ sub_account_id, template_id, submit, ...f }) => {
      const a = await admin(sub_account_id);
      const sub = a.scope.subAccountId;
      const t = await found(sub, template_id);
      await ctx.as((tx) =>
        saveTemplateDraft(tx, a.scope, template_id, {
          name: f.name ?? t.name,
          language: f.language ?? t.language,
          category: (f.category ?? t.category) as "UTILITY" | "MARKETING" | "AUTHENTICATION",
          body: f.body ?? t.body,
          bodyExamples: f.body_examples ?? t.bodyExamples ?? [],
          headerText: f.header ?? t.headerText ?? "",
          headerExample: f.header_example ?? t.headerExample ?? "",
          footer: f.footer ?? t.footer ?? "",
          buttons: f.buttons ? f.buttons.map(toButton) : ((t.buttons ?? []) as never),
        }),
      );
      let status = "draft";
      let submitError: string | undefined;
      if (submit) {
        const saved = await found(sub, template_id);
        try {
          status = await ctx.service((tx) => submitTemplate(tx, saved));
        } catch (error) {
          if (!(error instanceof UserFacingError)) throw error;
          submitError = error.message;
        }
      }
      return { id: template_id, status, status_label: TEMPLATE_STATUS_LABEL[status] ?? status, ...(submitError ? { submit_error: submitError } : {}) };
    },
  );

  tool(
    "delete_whatsapp_template",
    "Delete a WhatsApp template here and at Meta (admins). Automations and broadcasts that send it stop working. Ask the user first.",
    { ...subArg, template_id: z.uuid() },
    async ({ sub_account_id, template_id }) => {
      const a = await admin(sub_account_id);
      const sub = a.scope.subAccountId;
      const t = await found(sub, template_id);
      await ctx.service((tx) => deleteTemplateAtMeta(tx, t));
      await ctx.as((tx) => deleteTemplate(tx, sub, template_id));
      return { ok: true };
    },
    { destructive: true },
  );

  tool(
    "set_whatsapp_business_account",
    "Link the account's WhatsApp Business Account (WABA) id, where its templates live (admins). The connected WhatsApp API token must be able to open it; returns the account's name.",
    { ...subArg, waba_id: z.string().regex(/^\d{5,30}$/, "The WhatsApp Business Account id is a number") },
    async ({ sub_account_id, waba_id }) => {
      const a = await admin(sub_account_id);
      const sub = a.scope.subAccountId;
      const name = await ctx.as((tx) => setWhatsAppBusinessAccount(tx, (w) => ctx.service((s) => checkWhatsAppBusinessAccount(s, sub, w)), sub, waba_id));
      return { name };
    },
  );

  // ── Template folders (only in the app; nothing changes at Meta) ──
  tool(
    "create_whatsapp_template_folder",
    "A folder for WhatsApp templates (admins), at the top or inside parent_id. Returns its id.",
    { ...subArg, name: z.string().min(1).max(80), parent_id: z.uuid().nullable().default(null) },
    async ({ sub_account_id, name, parent_id }) => {
      const a = await admin(sub_account_id);
      return { id: await ctx.as((tx) => createTemplateFolder(tx, a.scope, name, parent_id)) };
    },
  );

  tool(
    "update_whatsapp_template_folder",
    "Rename a template folder, and / or move it (with everything in it) inside parent_id (null: to the top). Admins.",
    { ...subArg, folder_id: z.uuid(), name: z.string().min(1).max(80).optional(), parent_id: z.uuid().nullable().optional() },
    async ({ sub_account_id, folder_id, name, parent_id }) => {
      const a = await admin(sub_account_id);
      const sub = a.scope.subAccountId;
      await ctx.as(async (tx) => {
        if (name !== undefined) await renameTemplateFolder(tx, sub, folder_id, name);
        if (parent_id !== undefined) await moveTemplateFolder(tx, sub, folder_id, parent_id);
      });
      return { ok: true };
    },
  );

  tool(
    "delete_whatsapp_template_folder",
    "Delete a template folder (admins); what was in it moves up a level. Returns how many templates moved.",
    { ...subArg, folder_id: z.uuid() },
    async ({ sub_account_id, folder_id }) => {
      const a = await admin(sub_account_id);
      return { moved: await ctx.as((tx) => deleteTemplateFolder(tx, a.scope.subAccountId, folder_id)) };
    },
    { destructive: true },
  );

  tool(
    "move_whatsapp_templates",
    "Put WhatsApp templates into a folder (folder_id; null: the top level). Admins. Returns how many moved.",
    { ...subArg, template_ids: z.array(z.uuid()).min(1).max(200), folder_id: z.uuid().nullable() },
    async ({ sub_account_id, template_ids, folder_id }) => {
      const a = await admin(sub_account_id);
      return { moved: await ctx.as((tx) => moveTemplatesIntoFolder(tx, a.scope.subAccountId, template_ids, folder_id)) };
    },
  );
}
