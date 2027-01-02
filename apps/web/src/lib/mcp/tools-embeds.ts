import "server-only";
import {
  clientOrigins,
  createCalendarQuick,
  createFormForPage,
  embedCalendar,
  embedForm,
  embedOrderForm,
  FIELD_KINDS,
  formFileStore,
  formInputNames,
  cleanSubmissionFilter,
  deleteSubmissions,
  findSubmissions,
  formSubmissionFile,
  getForm,
  listCustomFields,
  prefillAliases,
  prefillFromParams,
  prefillLink,
  prefillMergeTag,
  prefillParam,
  listPageButtons,
  listPagePopups,
  pagePopupNumbers,
  popupFormNumbers,
  POPUP_FREQUENCIES,
  POPUP_POSITIONS,
  POPUP_SIZES,
  POPUP_TRIGGERS,
  setButtonAction,
  setPagePopups,
  UserFacingError,
  FORM_FILE_TYPES,
  type ButtonAction,
  type FormSpecField,
  type PagePopupInput,
  correctFormVerdict,
  deleteAiCorrection,
  getSubmission,
  listAiCorrections,
  updateAiCorrection,
} from "@asr/core";
import { z } from "zod";
import { requireModuleAccess } from "./access";
import { subArg, type McpCtx, type ToolFn } from "./context";

/**
 * Forms, pop-ups, calendars and order forms made and placed on a page in one go (docs/MCP-TOOLS.md "Forms, pop-ups,
 * calendars and order forms on pages"; core: page-embeds.ts, page-popups.ts). The same functions as the page builder's
 * "Create new form / calendar / order form" drawers and "Build with AI". Each runs as the signed-in person (RLS).
 */

const fieldArg = z.object({
  kind: z
    .enum(FIELD_KINDS)
    .describe("Contact fields: full_name, first_name, last_name, email, phone (WhatsApp), company. Questions: text, textarea, select, radio, checkboxes (need options), date, number, consent, file (the person attaches a PDF, Word, Excel or PowerPoint file or a photo, up to max_mb each, default 10 MB; max_files allows several, file_types limits the kinds; get_form_file opens them). hidden: filled from a link parameter (param), e.g. utm_campaign. custom: a contact custom field (custom_field_key)."),
  label: z.string().max(300).optional(),
  required: z.boolean().optional(),
  placeholder: z.string().max(200).optional(),
  options: z.array(z.string().min(1).max(200)).max(50).optional(),
  param: z.string().max(60).optional().describe("kind hidden: the link parameter"),
  custom_field_key: z.string().max(80).optional().describe("kind custom: the contact custom field's key (list_custom_fields)"),
  max_mb: z.number().int().min(1).max(25).optional().describe("kind file: the largest file in MB (default 10, at most 25)"),
  max_files: z.number().int().min(1).max(5).optional().describe("kind file: how many files the person may attach (default 1, at most 5)"),
  file_types: z.array(z.enum(FORM_FILE_TYPES)).min(1).max(5).optional().describe("kind file: the kinds of file it takes (pdf, word, excel, powerpoint, image); default all of them"),
});

const submitArg = z
  .discriminatedUnion("type", [
    z.object({ type: z.literal("next_step") }),
    z.object({ type: z.literal("message"), message: z.string().max(1000).optional() }),
    z.object({ type: z.literal("redirect"), url: z.string().max(500).describe("A full https:// link") }),
  ])
  .optional()
  .describe('After the form is sent: next_step (the page\'s next funnel step; the default when page_id is a funnel page, and it keeps following the steps when they\'re reordered), message (stay and show a thank-you message) or redirect (a link)');

const placementArg = z
  .object({ position: z.number().int().min(0).max(100).optional().describe("0 = top"), after_section_id: z.string().max(64).optional() })
  .optional()
  .describe("Where a new section goes (default: at the end, above the footer)");

const popupArg = z.object({
  name: z.string().min(1).max(80).optional().describe("For your team (\"Exit offer\"); visitors don't see it"),
  heading: z.string().max(200).nullable().optional().describe("The title above the form"),
  subheading: z.string().max(500).nullable().optional(),
  image: z.string().max(1000).nullable().optional().describe("https image above the form"),
  kicker: z.string().max(120).nullable().optional(),
  price: z.string().max(40).nullable().optional(),
  offer: z.string().max(160).nullable().optional(),
  trigger: z.enum(POPUP_TRIGGERS).optional().describe("click (default: only from buttons and links), delay, scroll or exit (exit intent, computers only)"),
  delay_seconds: z.number().int().min(1).max(300).optional(),
  scroll_percent: z.number().int().min(10).max(100).optional(),
  frequency: z.enum(POPUP_FREQUENCIES).optional().describe("How often it opens by itself: visit (default), week or always"),
  size: z.enum(POPUP_SIZES).optional().describe("Width on computers: sm, md (default) or lg"),
  position: z.enum(POPUP_POSITIONS).optional().describe("On computers: center (default), bottom_right or bottom_left (no dark backdrop). Phones always get a sheet from the bottom"),
});
type PopupArg = z.infer<typeof popupArg>;

const toPopup = (p: PopupArg | undefined): Partial<PagePopupInput> => {
  if (!p) return {};
  const out: Record<string, unknown> = {
    name: p.name,
    heading: p.heading,
    subheading: p.subheading,
    image: p.image,
    kicker: p.kicker,
    price: p.price,
    offer: p.offer,
    trigger: p.trigger,
    delaySeconds: p.delay_seconds,
    scrollPercent: p.scroll_percent,
    frequency: p.frequency,
    size: p.size,
    position: p.position,
  };
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined)) as Partial<PagePopupInput>;
};

const placement = (p: { position?: number; after_section_id?: string } | undefined) => (p ? { position: p.position, afterSectionId: p.after_section_id } : undefined);

/** A button's action in the tools' snake_case. */
const actionOut = (a: ButtonAction) =>
  a.type === "popup" ? { type: a.type, popup_id: a.popupId, popup_name: a.popupName, popup_kind: a.popupKind, on_page: a.onPage } : a.type === "step" ? { type: a.type, step_name: a.stepName, page_id: a.pageId } : a;

export function embedTools(tool: ToolFn, ctx: McpCtx) {
  const editor = (sub: string, pageId: string) => `${ctx.origin}/s/${sub}/pages/${pageId}`;
  async function funnelsAccess(subAccountId: string | undefined) {
    const a = await ctx.account(subAccountId);
    requireModuleAccess(a, "funnels");
    return a;
  }

  tool(
    "create_form_from_spec",
    'Create a form for a page in one call: fields by kind and label, the button text, tags, and what happens after it\'s sent (submit_action). With page_id on a funnel page, people go to the funnel\'s next step by default and the form is added to the funnel. The form is listed under Forms. To show it on the page, call embed_form next (or pass embed here). Example: Name, Email, WhatsApp = [{"kind":"full_name","required":true},{"kind":"email","required":true},{"kind":"phone","label":"WhatsApp number","required":true}]. UTMs and the visitor\'s tracking are saved automatically.',
    {
      ...subArg,
      name: z.string().min(1).max(120),
      fields: z.array(fieldArg).min(1).max(60),
      submit_label: z.string().min(1).max(60).optional(),
      success_message: z.string().max(1000).optional(),
      tags: z.array(z.string().min(1).max(50)).max(20).optional().describe("Added to the contact on every submission"),
      page_id: z.uuid().optional().describe("The page it's for (decides the next step)"),
      submit_action: submitArg,
      embed: z.enum(["inline", "popup", "cta"]).optional().describe("Also put it on page_id: inline (a form section), popup, or cta (a pop-up that the page's buttons open)"),
      popup: popupArg.optional(),
    },
    async ({ sub_account_id, name, fields, submit_label, success_message, tags, page_id, submit_action, embed, popup }) => {
      const a = await funnelsAccess(sub_account_id);
      if (embed && !page_id) throw new UserFacingError("Give page_id to put the form on a page.");
      const result = await ctx.as(async (tx) => {
        const spec: FormSpecField[] = fields.map((f) => ({ kind: f.kind, label: f.label, required: f.required, placeholder: f.placeholder, options: f.options, param: f.param, customFieldKey: f.custom_field_key, maxMb: f.max_mb, maxFiles: f.max_files, fileTypes: f.file_types }));
        const settings = { ...(submit_label ? { submitLabel: submit_label } : {}), ...(success_message ? { successMessage: success_message } : {}), ...(tags ? { tags } : {}), ...(page_id ? { theme: { matchPage: true } } : {}) };
        const made = await createFormForPage(tx, a.scope, { name, fields: spec, settings, submitAction: submit_action, pageId: page_id ?? null });
        const placed = embed && page_id ? await embedForm(tx, a.scope, { pageId: page_id, formId: made.form.id, mode: embed, popup: toPopup(popup) }) : null;
        return { made, placed };
      });
      const { made, placed } = result;
      return {
        form_id: made.form.id,
        name: made.form.name,
        after_submit: made.redirectUrl ? { redirect_url: made.redirectUrl, next_step: made.nextStep } : { message: made.form.settings.successMessage },
        follows_funnel: made.followsFunnel,
        ...(made.note ? { note: made.note } : {}),
        input_names: formInputNames(made.form.fields).map((f) => ({ id: f.id, kind: f.kind, label: f.label, input_name: f.inputName })),
        form_url: `${ctx.origin}/s/${a.scope.subAccountId}/forms/${made.form.id}`,
        ...(placed ? { placed: { mode: placed.mode, section_id: placed.sectionId, popup: placed.popup ? { id: placed.popup.id, href: placed.popup.href } : null, buttons: placed.buttons, skipped_buttons: placed.skippedButtons, changed: placed.changed, updated: placed.updated, changes: placed.changes }, editor_url: editor(a.scope.subAccountId, placed.pageId) } : {}),
      };
    },
  );

  tool(
    "embed_form",
    'Put an existing form on a section page (the draft; publish_page makes it live): mode inline (a form section; section_id to fill an existing one, else a new one at placement), popup (a pop-up), or cta (a pop-up the page\'s buttons open: buttons "all" or [{section_id, path}] where path is ctaHref, secondaryCtaHref or plans.<n>.ctaHref; on a page tree the node id of a button element with path href). A page can have up to 10 pop-ups: the first is opened by "#popup" links, the others by "#popup:<id>". Idempotent: a form already on the page that way is updated, not added again; changed is "created" or "updated", updated is true when it was already there, and changes lists what was done in words. With buttons "all", buttons that already go somewhere else are left alone (skippedButtons). On a funnel page the form then sends people to the next step unless it has its own redirect.',
    {
      ...subArg,
      page_id: z.uuid(),
      form_id: z.uuid(),
      mode: z.enum(["inline", "popup", "cta"]),
      section_id: z.string().max(64).optional(),
      placement: placementArg,
      heading: z.string().max(200).nullable().optional(),
      subheading: z.string().max(500).nullable().optional(),
      popup_id: z.string().max(30).optional().describe("popup / cta: the pop-up to change (list_page_popups)"),
      popup: popupArg.optional(),
      buttons: z
        .union([z.literal("all"), z.array(z.object({ section_id: z.string().max(64), path: z.string().max(40).optional() })).max(40)])
        .optional()
        .describe('cta: which buttons open it. "all" (the default) takes every button except the menu\'s and footer\'s (and on a page tree every button element) that has no link yet or opens a pop-up the page doesn\'t have; buttons that already go somewhere else (a page, a section, another pop-up) are left and listed in skippedButtons. Name buttons here to take over any of them.'),
    },
    async ({ sub_account_id, page_id, form_id, mode, section_id, placement: where, heading, subheading, popup_id, popup, buttons }) => {
      const a = await funnelsAccess(sub_account_id);
      const r = await ctx.as((tx) =>
        embedForm(tx, a.scope, {
          pageId: page_id,
          formId: form_id,
          mode,
          sectionId: section_id,
          placement: placement(where),
          heading,
          subheading,
          popupId: popup_id,
          popup: toPopup(popup),
          buttons: buttons === undefined || buttons === "all" ? buttons : buttons.map((b) => ({ sectionId: b.section_id, path: b.path })),
        }),
      );
      return { ...r, editor_url: editor(a.scope.subAccountId, page_id) };
    },
  );

  tool(
    "list_page_buttons",
    'Every button on a section page (the draft) and what it does when clicked, as the page builder\'s "When clicked" shows it. Each has section_id and path (a section\'s button: ctaHref, secondaryCtaHref, plans.<n>.ctaHref; on a page tree a button element\'s node id with path href), its label, where it is, its href, and action: none, popup (popup_id, popup_name, popup_kind: form, calendar, order_form or message; on_page false when the page has no such pop-up), scroll (to: a section type such as form, booking, pricing), step (a funnel step: step_name) or link (url). Pass section_id and path to set_button_action or embed_form buttons.',
    { ...subArg, page_id: z.uuid() },
    async ({ sub_account_id, page_id }) => {
      const a = await funnelsAccess(sub_account_id);
      const list = await ctx.as((tx) => listPageButtons(tx, a.scope.subAccountId, page_id));
      return list.map((b) => ({ section_id: b.sectionId, path: b.path, label: b.label, where: b.where, href: b.href, action: actionOut(b.action) }));
    },
    { readOnly: true },
  );

  tool(
    "set_button_action",
    'Set what buttons do when clicked (the page builder\'s "When clicked"), on a section page\'s draft (publish_page makes it live). buttons: [{section_id, path}] from list_page_buttons (path defaults to the section\'s first button). action: popup (popup_id from list_page_popups; default the main "#popup"), scroll (to: a section type on the page such as form, booking, checkout, pricing, faq, or contact for the last section), step (a page step of the page\'s funnel: its name, its page id, or "next"), link (url: https://…, a /path, tel: or mailto:) or none. Only the named buttons change.',
    {
      ...subArg,
      page_id: z.uuid(),
      buttons: z.array(z.object({ section_id: z.string().min(1).max(64), path: z.string().max(40).optional() })).min(1).max(40),
      action: z.discriminatedUnion("type", [
        z.object({ type: z.literal("popup"), popup_id: z.string().max(30).optional() }),
        z.object({ type: z.literal("scroll"), to: z.string().min(1).max(40) }),
        z.object({ type: z.literal("step"), step: z.string().min(1).max(200).describe('A page step\'s name, its page id, or "next"') }),
        z.object({ type: z.literal("link"), url: z.string().min(1).max(2000) }),
        z.object({ type: z.literal("none") }),
      ]),
    },
    async ({ sub_account_id, page_id, buttons, action }) => {
      const a = await funnelsAccess(sub_account_id);
      const r = await ctx.as((tx) =>
        setButtonAction(tx, a.scope.subAccountId, {
          pageId: page_id,
          buttons: buttons.map((b) => ({ sectionId: b.section_id, path: b.path })),
          action: action.type === "popup" ? { type: "popup", popupId: action.popup_id } : action,
        }),
      );
      return { href: r.href, action: actionOut(r.action), buttons: r.buttons.map((b) => ({ section_id: b.sectionId, path: b.path, label: b.label })), editor_url: editor(a.scope.subAccountId, page_id) };
    },
  );

  tool(
    "get_form_file",
    'A file a person attached to a form\'s "File upload" question: its name, size and type and a private link to download it that works for 10 minutes. Give the response\'s id and the file\'s path from list_form_submissions (the answer\'s file.path).',
    { ...subArg, form_id: z.uuid(), submission_id: z.uuid(), path: z.string().min(1).max(300) },
    async ({ sub_account_id, form_id, submission_id, path }) => {
      const a = await funnelsAccess(sub_account_id);
      // Read as the person first (RLS): only a file their own read of the response lists gets a link (server key).
      const file = await ctx.as((tx) => formSubmissionFile(tx, a.scope.subAccountId, form_id, submission_id, path));
      if (!file) throw new UserFacingError("That response has no such file.");
      const link = await formFileStore().signedUrl(file.path, 600, file.name);
      return { name: file.name, size: file.size, type: file.type, link };
    },
    { readOnly: true },
  );

  tool(
    "find_form_submissions",
    'A form\'s responses, newest first, as the Submissions page finds them (docs/FORMS.md "Find and delete submissions"): q searches every answer (any case; 5 or more digits also find phone numbers however they were written), from / to are days (YYYY-MM-DD, inclusive) in the client account\'s time zone, disqualified true keeps only disqualified responses. Pages with limit (1 to 200, default 50) and offset; total is how many match in all. Each response has id (for delete_form_submissions and get_form_file), created_at, contact_id, disqualified, ai_check and ai_reasons (forms with the AI answer check) and answers [{label, value}].',
    {
      ...subArg,
      form_id: z.uuid(),
      q: z.string().max(100).optional(),
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      disqualified: z.boolean().optional(),
      ai_rejected: z.boolean().optional().describe("Only responses the AI answer check turned down"),
      limit: z.number().int().min(1).max(200).default(50),
      offset: z.number().int().min(0).max(1_000_000).default(0),
    },
    async ({ sub_account_id, form_id, q, from, to, disqualified, ai_rejected, limit, offset }) => {
      const a = await funnelsAccess(sub_account_id);
      const filter = cleanSubmissionFilter({ q, from, to, disqualified, aiRejected: ai_rejected });
      const { rows, total } = await ctx.as((tx) => findSubmissions(tx, a.scope.subAccountId, form_id, filter, { limit, offset, timeZone: a.subAccount?.timezone }));
      return {
        total,
        offset,
        responses: rows.map((r) => ({ id: r.id, created_at: r.createdAt.toISOString(), contact_id: r.contactId, disqualified: r.disqualified, ...(r.aiCheck ? { ai_check: r.aiCheck, ai_reasons: r.aiReasons } : {}), answers: r.answers.map((x) => ({ label: x.label, value: x.value })) })),
      };
    },
    { readOnly: true },
  );

  tool(
    "list_form_ai_examples",
    'AI qualification training: what the team taught the AI answer check on one form, newest first. Each example has the answers, ai_verdict (what the AI said), should_be (the right call), reason and who saved it. The newest 20 go along with every check; the form\'s own description is ai_check.instructions in get_form.',
    { ...subArg, form_id: z.uuid() },
    async ({ sub_account_id, form_id }) => {
      const a = await funnelsAccess(sub_account_id);
      return { examples: (await ctx.as((tx) => listAiCorrections(tx, a.scope.subAccountId, form_id))).map((e) => ({ id: e.id, submission_id: e.submissionId, ai_verdict: e.aiVerdict, should_be: e.shouldBe, reason: e.reason, answers: e.answers, by: e.by, at: e.at.toISOString() })) };
    },
    { readOnly: true },
  );

  tool(
    "correct_form_ai_verdict",
    "\"Wrong call\" on a response the AI answer check judged: saves what it should have been and why as an example the AI learns from on this form (one per response; a later one replaces it). It doesn't change the lead: for that, the team uses Approve anyway or Wrong call on the response in the app. Only with a person's own judgement of the lead, never your guess.",
    { ...subArg, form_id: z.uuid(), submission_id: z.uuid().describe("From find_form_submissions"), should_be: z.enum(["approved", "rejected"]), reason: z.string().min(1).max(500) },
    async ({ sub_account_id, form_id, submission_id, should_be, reason }) => {
      const a = await funnelsAccess(sub_account_id);
      await ctx.as(async (tx) => {
        if (!(await getSubmission(tx, a.scope.subAccountId, form_id, submission_id))) throw new UserFacingError("No response with that id on this form.");
        await correctFormVerdict(tx, submission_id, { shouldBe: should_be, reason });
      });
      return { saved: true, submission_id, should_be };
    },
  );

  tool(
    "update_form_ai_example",
    "Change one training example of a form (id from list_form_ai_examples): the right call and the reason.",
    { ...subArg, form_id: z.uuid(), example_id: z.uuid(), should_be: z.enum(["approved", "rejected"]), reason: z.string().max(500) },
    async ({ sub_account_id, form_id, example_id, should_be, reason }) => {
      const a = await funnelsAccess(sub_account_id);
      await ctx.as((tx) => updateAiCorrection(tx, a.scope.subAccountId, form_id, example_id, { shouldBe: should_be, reason }));
      return { id: example_id, should_be, reason };
    },
  );

  tool(
    "delete_form_ai_example",
    "Delete one training example of a form (id from list_form_ai_examples), so the AI no longer learns from it. The response and contact stay.",
    { ...subArg, form_id: z.uuid(), example_id: z.uuid() },
    async ({ sub_account_id, form_id, example_id }) => {
      const a = await funnelsAccess(sub_account_id);
      await ctx.as((tx) => deleteAiCorrection(tx, a.scope.subAccountId, form_id, example_id));
      return { deleted: example_id };
    },
    { destructive: true },
  );

  tool(
    "delete_form_submissions",
    "Deletes responses of one form for good, by id (from find_form_submissions or list_form_submissions; up to 500). Only the account's admins can. The answers and attached files go; the contacts they created stay, with what was saved on them, and automations they started aren't undone. Ids of other forms are left alone. Ask the user first. Returns deleted (how many went).",
    { ...subArg, form_id: z.uuid(), submission_ids: z.array(z.uuid()).min(1).max(500) },
    async ({ sub_account_id, form_id, submission_ids }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "funnels", { admin: "Only the account's admins can delete responses." });
      const deleted = await ctx.as((tx) => deleteSubmissions(tx, a.scope.subAccountId, form_id, submission_ids));
      return { deleted };
    },
    { destructive: true },
  );

  tool(
    "get_form_prefill_link",
    'A form\'s link that opens with answers already filled in (docs/FORMS.md "Fill in from the link"). link has the contact\'s merge tags ({{contact.first_name}}, {{contact.email}}, {{contact.<custom field key>}}) for every field the contact has a value for: put it in an email, WhatsApp message, broadcast or automation and each contact gets the form with their own details typed in. fields lists each question with the link parameter that fills it (null for consent, signature, file, text blocks and hidden fields, which have their own param) and its merge tag. With values ({param: value}), filled_link is the link with those exact values (URL-encoded) and filled shows what the form will take; values that don\'t fit a field (a choice it doesn\'t have, a date not YYYY-MM-DD) are listed in ignored. Embeds and pop-ups take the parameters of the page they are on.',
    { ...subArg, form_id: z.uuid(), values: z.record(z.string().max(80), z.union([z.string().max(2000), z.array(z.string().max(200)).max(50)])).optional() },
    async ({ sub_account_id, form_id, values }) => {
      const a = await funnelsAccess(sub_account_id);
      const { form, defs } = await ctx.as(async (tx) => ({
        form: await getForm(tx, a.scope.subAccountId, form_id),
        defs: await listCustomFields(tx, a.scope.subAccountId, "contact").catch(() => []),
      }));
      if (!form) throw new UserFacingError("No form with that id.");
      const fields = form.fields;
      const url = `${(await ctx.audience(a.scope.subAccountId)).links}/f/${form.id}`;
      const out: Record<string, unknown> = {
        link: prefillLink(url, fields, defs) ?? url,
        fields: fields
          .filter((f) => f.kind !== "heading" && f.kind !== "page_break")
          .map((f) => ({ id: f.id, kind: f.kind, label: f.label, param: prefillParam(f, defs), merge_tag: prefillMergeTag(f, defs) })),
      };
      if (values && Object.keys(values).length) {
        const params = new URLSearchParams();
        for (const [k, v] of Object.entries(values)) for (const one of Array.isArray(v) ? v : [v]) params.append(k, one);
        const filled = prefillFromParams(fields, params, defs);
        const used = new Set(fields.filter((f) => filled[f.id] !== undefined).map((f) => prefillParam(f, defs)));
        // first_name / last_name also fill a full-name field; other names (mobile, company…) count as used too.
        const known = new Set(fields.flatMap((f) => (filled[f.id] !== undefined ? prefillAliases(f, defs) : [])));
        out.filled_link = `${url}?${params.toString()}`;
        out.filled = Object.fromEntries(fields.filter((f) => filled[f.id] !== undefined).map((f) => [f.id, { label: f.label, value: filled[f.id] }]));
        out.ignored = Object.keys(values).filter((k) => !used.has(k) && !known.has(k));
      }
      return out;
    },
    { readOnly: true },
  );

  tool(
    "list_page_popups",
    'A section page\'s pop-ups (draft): id, name, kind (form, calendar, order_form or message) with its form (formId), booking calendar (calendarId), product (productId) or message, header, when it opens by itself, how often, size, position, and href (the link that opens it: "#popup" for the first, "#popup:<id>" for the others). opens is false, with problem saying why, when it can\'t open on the live page (its form, calendar or product can\'t be found, its product is archived, or a message pop-up has no text); note flags a paused calendar. With with_numbers, over the last `days` days (default 30) in the account\'s time zone, every pop-up gets page_numbers, its own numbers on this live page: opens (times it opened), visitors (people it opened for) and conversions (people who sent its form or booked in it; always 0 for order form and message pop-ups, whose sales show under Payments). Each form pop-up also gets numbers, its form\'s numbers wherever the form shows: views, visitors and submissions.',
    { ...subArg, page_id: z.uuid(), with_numbers: z.boolean().optional(), days: z.number().int().min(1).max(90).optional() },
    async ({ sub_account_id, page_id, with_numbers, days }) => {
      const a = await funnelsAccess(sub_account_id);
      return ctx.as(async (tx) => {
        const list = await listPagePopups(tx, a.scope.subAccountId, page_id);
        if (!with_numbers) return list;
        const numbers = await popupFormNumbers(tx, a.scope.subAccountId, list.flatMap((p) => (p.formId ? [p.formId] : [])), days ?? 30);
        const onPage = await pagePopupNumbers(tx, a.scope.subAccountId, page_id, days ?? 30);
        return list.map((p) => {
          const page_numbers = onPage[p.id] ?? { opens: 0, visitors: 0, conversions: 0 };
          return p.formId ? { ...p, page_numbers, numbers: numbers[p.formId.toLowerCase()] ?? { views: 0, visitors: 0, submissions: 0 } } : { ...p, page_numbers };
        });
      });
    },
    { readOnly: true },
  );

  tool(
    "set_page_popups",
    'Replace all of a section page\'s pop-ups (the draft). Pass each kept pop-up\'s id (list_page_popups); one without an id is new. Each shows a form (form_id), a booking calendar (calendar_id: a "Book a call" pop-up), a product\'s order form (product_id: a "Buy now" pop-up; the visitor pays in it) or, without any of those, a message (message: heading, body, image_url, cta_label, cta_href). Leave one out to remove it; buttons that opened it then go to the last section. The first, "main" pop-up ("#popup" links, the page\'s original pop-up) needs a form and is kept when left out; pass remove_main true to remove it.',
    {
      ...subArg,
      page_id: z.uuid(),
      popups: z
        .array(
          popupArg.extend({
            id: z.string().max(30).optional(),
            name: z.string().min(1).max(80),
            form_id: z.uuid().nullable().optional(),
            calendar_id: z.uuid().nullable().optional().describe("A booking calendar to show instead of a form (list_calendars)"),
            product_id: z.uuid().nullable().optional().describe("A product whose order form (checkout) to show instead (list_products)"),
            message: z
              .object({ heading: z.string().max(200).nullable().optional(), body: z.string().max(2000).nullable().optional(), image_url: z.string().max(1000).nullable().optional(), cta_label: z.string().max(80).nullable().optional(), cta_href: z.string().max(1000).nullable().optional() })
              .nullable()
              .optional(),
          }),
        )
        .max(10),
      remove_main: z.boolean().optional().describe('true: also remove the main pop-up ("#popup") when it isn\'t in popups. Otherwise it is kept.'),
    },
    async ({ sub_account_id, page_id, popups, remove_main }) => {
      const a = await funnelsAccess(sub_account_id);
      const list = popups.map((p) => ({
        ...toPopup(p),
        ...(p.id ? { id: p.id } : {}),
        name: p.name,
        formId: p.form_id ?? null,
        ...(p.calendar_id ? { calendarId: p.calendar_id } : {}),
        ...(p.product_id ? { productId: p.product_id } : {}),
        message: p.message ? { heading: p.message.heading ?? null, body: p.message.body ?? null, imageUrl: p.message.image_url ?? null, ctaLabel: p.message.cta_label ?? null, ctaHref: p.message.cta_href ?? null } : null,
      }));
      const saved = await ctx.as((tx) => setPagePopups(tx, a.scope.subAccountId, page_id, list, { removeMain: remove_main === true }));
      return { popups: saved, editor_url: editor(a.scope.subAccountId, page_id) };
    },
  );

  tool(
    "create_calendar_quick",
    "Create a booking calendar in one step: name, length, open hours (Monday to Friday by default, in the account's time zone), location and confirmation message. Reuses a calendar with the same name. On a funnel page a booking goes on to the next step by itself. Use create_calendar for teams, questions and messages. Then embed_calendar puts it on a page.",
    {
      ...subArg,
      name: z.string().min(1).max(120),
      duration_minutes: z.number().int().min(5).max(480).default(30),
      description: z.string().max(1000).nullable().optional(),
      location: z.string().max(500).nullable().optional(),
      confirmation_message: z.string().max(1000).nullable().optional(),
      meeting_link: z.enum(["none", "google_meet", "zoom"]).optional(),
      weekly_hours: z.record(z.string(), z.array(z.object({ start: z.string(), end: z.string() }))).optional().describe('e.g. {"mon":[{"start":"10:00","end":"18:00"}]}; a day left out is closed'),
      timezone: z.string().optional(),
      page_id: z.uuid().optional().describe("Also put it on this page (a booking section)"),
    },
    async ({ sub_account_id, name, duration_minutes, description, location, confirmation_message, meeting_link, weekly_hours, timezone, page_id }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "calendars", { admin: "Only admins can create calendars." });
      const r = await ctx.as(async (tx) => {
        const cal = await createCalendarQuick(tx, { ...a.scope, timezone: a.subAccount?.timezone ?? undefined }, { name, durationMinutes: duration_minutes, description, location, confirmationMessage: confirmation_message, meetingLink: meeting_link, weeklyHours: weekly_hours, timezone });
        const placed = page_id ? await embedCalendar(tx, a.scope, { pageId: page_id, calendarId: cal.calendarId }) : null;
        return { ...cal, bookingUrl: `${(await clientOrigins(tx, a.scope.subAccountId, { preferred: ctx.origin })).links}${cal.bookingUrl}`, ...(placed ? { placed } : {}) };
      });
      return r;
    },
  );

  tool(
    "embed_calendar",
    'Put a booking calendar on a section page (the draft). mode inline (the default): the booking section already showing it (or section_id) is updated, else one is added at placement. mode popup: a "Book a call" pop-up showing the calendar (wide by default; popup_id to change one, else the one already showing it, else a new one; its href is "#popup:<id>"). mode cta: that pop-up, opened by the page\'s buttons (buttons "all", the default, takes only buttons with no link yet or a missing pop-up; or [{section_id, path}] as in embed_form). On a funnel page a booking goes on to the next step.',
    {
      ...subArg,
      page_id: z.uuid(),
      calendar_id: z.uuid(),
      mode: z.enum(["inline", "popup", "cta"]).optional(),
      section_id: z.string().max(64).optional(),
      placement: placementArg,
      heading: z.string().max(200).nullable().optional(),
      subheading: z.string().max(500).nullable().optional(),
      popup_id: z.string().max(30).optional().describe("popup / cta: the pop-up to change (list_page_popups)"),
      popup: popupArg.optional(),
      buttons: z
        .union([z.literal("all"), z.array(z.object({ section_id: z.string().max(64), path: z.string().max(40).optional() })).max(40)])
        .optional()
        .describe('cta: which buttons open it ("all" by default; see embed_form)'),
    },
    async ({ sub_account_id, page_id, calendar_id, mode, section_id, placement: where, heading, subheading, popup_id, popup, buttons }) => {
      const a = await funnelsAccess(sub_account_id);
      const r = await ctx.as((tx) =>
        embedCalendar(tx, a.scope, {
          pageId: page_id,
          calendarId: calendar_id,
          mode,
          sectionId: section_id,
          placement: placement(where),
          heading,
          subheading,
          popupId: popup_id,
          popup: toPopup(popup),
          buttons: buttons === undefined || buttons === "all" ? buttons : buttons.map((b) => ({ sectionId: b.section_id, path: b.path })),
        }),
      );
      return { ...r, editor_url: editor(a.scope.subAccountId, page_id) };
    },
  );

  tool(
    "embed_order_form",
    "Put an order form (checkout) on a section page (the draft): an existing product (product_id) or a new one-time product (product: name, price in rupees, currency, description), with an optional order bump and upsell (other products' ids). mode inline (the default): an order form section (section_id, or the one already showing the product, else a new one at placement). mode popup: a \"Buy now\" pop-up with the order form (popup_id to change one, else the one already showing the product, else a new one; its href is \"#popup:<id>\"). mode cta: that pop-up, opened by the page's buttons (buttons \"all\", the default, takes only buttons with no link yet or a missing pop-up; or [{section_id, path}] as in embed_form). Visitors pay right on the page with the account's payment gateway; nothing is charged by this tool.",
    {
      ...subArg,
      page_id: z.uuid(),
      product_id: z.uuid().optional(),
      product: z.object({ name: z.string().min(1).max(200), price: z.number().min(1).max(1_000_000), currency: z.string().max(3).optional(), description: z.string().max(2000).nullable().optional() }).optional(),
      bump: z.object({ product_id: z.uuid().nullable(), headline: z.string().max(200).nullable().optional(), description: z.string().max(1000).nullable().optional() }).optional(),
      upsell: z.object({ product_id: z.uuid().nullable(), headline: z.string().max(200).nullable().optional(), downsell_product_id: z.uuid().nullable().optional() }).optional(),
      section_id: z.string().max(64).optional(),
      placement: placementArg,
      heading: z.string().max(200).nullable().optional(),
      subheading: z.string().max(500).nullable().optional(),
      mode: z.enum(["inline", "popup", "cta"]).optional(),
      popup_id: z.string().max(30).optional().describe("popup / cta: the pop-up to change (list_page_popups)"),
      popup: popupArg.optional(),
      buttons: z
        .union([z.literal("all"), z.array(z.object({ section_id: z.string().max(64), path: z.string().max(40).optional() })).max(40)])
        .optional()
        .describe('cta: which buttons open it ("all" by default; see embed_form)'),
    },
    async ({ sub_account_id, page_id, product_id, product, bump, upsell, section_id, placement: where, heading, subheading, mode, popup_id, popup, buttons }) => {
      const a = await funnelsAccess(sub_account_id);
      requireModuleAccess(a, "payments", { permission: { key: "payments.manage", message: "You need permission to manage payments to add products." } });
      const r = await ctx.as((tx) =>
        embedOrderForm(tx, a.scope, {
          pageId: page_id,
          productId: product_id,
          product: product ? { name: product.name, price: product.price, currency: (product.currency?.toUpperCase() ?? "INR") as "INR", description: product.description } : undefined,
          bump: bump ? { productId: bump.product_id, headline: bump.headline, description: bump.description } : undefined,
          upsell: upsell ? { productId: upsell.product_id, headline: upsell.headline, downsellProductId: upsell.downsell_product_id } : undefined,
          sectionId: section_id,
          placement: placement(where),
          heading,
          subheading,
          mode,
          popupId: popup_id,
          popup: toPopup(popup),
          buttons: buttons === undefined || buttons === "all" ? buttons : buttons.map((b) => ({ sectionId: b.section_id, path: b.path })),
        }),
      );
      return { ...r, checkoutUrl: `${(await ctx.audience(a.scope.subAccountId)).links}${r.checkoutUrl}`, editor_url: editor(a.scope.subAccountId, page_id) };
    },
  );
}
