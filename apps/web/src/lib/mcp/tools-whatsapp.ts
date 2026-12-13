import "server-only";
import {
  canManage,
  getTemplate,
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
        ...(submitError ? { submit_error: submitError, next: "Fix the problem, then submit it from the app (Conversations → Templates)." } : {}),
        url: `${ctx.origin}/s/${sub}/conversations/templates`,
      };
    },
  );
}
