import "server-only";
import {
  convertDocument,
  DOCUMENT_BLOCK_GUIDE,
  DOCUMENT_STYLES,
  createDocument,
  createPaymentRequest,
  createDocumentFromTemplate,
  createDocumentTemplate,
  createRecurringInvoice,
  deleteRecurringInvoice,
  listRecurringInvoices,
  pauseRecurringInvoice,
  RECURRING_UNITS,
  resumeRecurringInvoice,
  updateRecurringInvoice,
  deleteDocumentTemplate,
  deliverDocumentMessage,
  documentLink,
  getBillingSettings,
  getDocument,
  listDocuments,
  listDocumentTemplates,
  saveDocumentAsTemplate,
  publishDocument,
  recordDocumentPayment,
  saveBillingSettings,
  SEND_CHANNELS,
  sendDocument,
  updateDocument,
  updateDocumentTemplate,
  getDocumentTemplate,
  UserFacingError,
  voidDocument,
} from "@asr/core";
import { DOCUMENT_CURRENCIES, DOCUMENT_KINDS, DOCUMENT_STATUSES, PAYMENT_METHODS } from "@asr/core/document-math";
import { z } from "zod";
import { subArg, type McpCtx, type ToolFn } from "./context";

const fieldsArg = z
  .array(z.object({ id: z.string().regex(/^[a-z0-9]{1,12}$/).optional().describe("Keep a field's id when changing it"), label: z.string().min(1).max(80), type: z.enum(["text", "long_text", "date", "number", "checkbox", "initials"]), required: z.boolean().default(false) }))
  .max(20)
  .optional()
  .describe("Proposals, estimates and contracts: up to 20 fields the client fills in when they accept or sign (text, long_text, date, number, checkbox, initials). Replaces them all; the answers show on the document (fieldValues, by field id).");
/** How a document looks (docs/DOCUMENTS.md "Styles"); null goes back to the account's default. */
const lookArgs = (unset: string) => ({
  style: z.enum(DOCUMENT_STYLES).nullable().optional().describe(`The look, on the web page and in the PDF. editorial: a clean printed look (large bold title, headings with a short accent bar, warm stone panels); classic: the accent colour throughout. ${unset}`),
  accent_color: z.string().max(7).nullable().optional().describe(`The accent colour as hex, e.g. #D45B43. ${unset}`),
  header_location: z.string().max(100).nullable().optional().describe(`The city or place under the business name at the top, e.g. Mumbai. ${unset}`),
});
const subtitleArg = z.string().max(200).nullable().optional();
const ownLook = {
  ...lookArgs("null or left out on create: Document settings' (update_document_settings)."),
  subtitle: subtitleArg.describe("The line right under the title, e.g. 'for {{contact.name}}'; the client's name in it shows in the accent colour (or what's between **…**). New proposals and contracts start with the account's; null or empty for none"),
};
type Look = { style?: (typeof DOCUMENT_STYLES)[number] | null; accent_color?: string | null; header_location?: string | null; subtitle?: string | null };
const toLook = (i: Look) => ({ style: i.style, accentColor: i.accent_color, headerLocation: i.header_location, subtitle: i.subtitle });
const BODY = `Proposal or agreement text. ${DOCUMENT_BLOCK_GUIDE}`;

const lineArg = z.object({
  product_id: z.uuid().optional(),
  name: z.string().min(1).max(200),
  description: z.string().max(2000).optional(),
  hsn_sac: z.string().max(8).optional(),
  qty: z.number().positive().max(1_000_000),
  unit_price: z.number().min(0).describe("Price per unit BEFORE GST, in rupees (e.g. 45000 or 45000.50). Overrides the product's price for this document only."),
  gst_rate: z.number().int().min(0).max(40).default(18),
  optional: z.boolean().optional().describe("Proposals and estimates only: the client can tick or untick this line on their link; unticked, it isn't in the total."),
  selected: z.boolean().optional().describe("For an optional line: ticked to start (default false)."),
  client_picks_qty: z.boolean().optional().describe("Proposals and estimates only: the client picks the quantity on their link (1 to max_qty)."),
  max_qty: z.number().int().min(1).max(1_000_000).optional().describe("The most the client can pick (default 1000)."),
});
const toLines = (lines: z.infer<typeof lineArg>[]) =>
  lines.map((l) => ({
    productId: l.product_id ?? null,
    name: l.name,
    description: l.description ?? null,
    hsnSac: l.hsn_sac ?? null,
    qty: l.qty,
    unitPrice: Math.round(l.unit_price * 100),
    rate: l.gst_rate,
    optional: l.optional,
    selected: l.selected,
    qtyEditable: l.client_picks_qty,
    maxQty: l.max_qty ?? null,
  }));
const clientArg = z
  .object({
    name: z.string().max(200).optional(),
    company_name: z.string().max(200).optional(),
    email: z.string().max(200).optional(),
    phone: z.string().max(40).optional(),
    gstin: z.string().max(15).optional(),
    pan: z.string().max(10).optional(),
    address: z.string().max(500).optional(),
    state_code: z.string().length(2).optional().describe("Two-digit GST state code, e.g. 27 for Maharashtra"),
  })
  .optional();
const toClient = (c: z.infer<typeof clientArg>) =>
  c && { name: c.name, companyName: c.company_name, email: c.email, phone: c.phone, gstin: c.gstin, pan: c.pan, address: c.address, stateCode: c.state_code };

/** Proposals, estimates, contracts and invoices (docs/DOCUMENTS.md). Amounts in tool results are in paise. */
export function documentTools(tool: ToolFn, ctx: McpCtx) {
  const url = (sub: string, id: string) => `${ctx.origin}/s/${sub}/payments/documents/${id}`;

  tool(
    "list_documents",
    "Proposals, estimates, contracts and invoices, newest first. Amounts are in paise.",
    { ...subArg, kind: z.enum(DOCUMENT_KINDS).optional(), status: z.enum(DOCUMENT_STATUSES).optional(), contact_id: z.uuid().optional(), deal_id: z.uuid().optional().describe("A deal's documents, and its contact's that aren't for any deal"), q: z.string().max(100).optional() },
    async ({ sub_account_id, kind, status, contact_id, deal_id, q }) => {
      const a = await ctx.account(sub_account_id);
      const rows = await ctx.as((tx) => listDocuments(tx, a.scope.subAccountId, { kind, status, contactId: contact_id, dealId: deal_id, q, limit: 100 }));
      return rows.map((r) => ({ ...r, url: url(a.scope.subAccountId, r.id) }));
    },
    { readOnly: true },
  );

  tool(
    "get_document",
    "One document with its client, lines, GST, totals (paise), status, signature details, payment, and the documents it came from or was made into. style, accentColor and headerLocation are as shown; look has the ones set on this document itself (null follows Document settings). The client's link is included once it's sent.",
    { ...subArg, document_id: z.uuid() },
    async ({ sub_account_id, document_id }) => {
      const a = await ctx.account(sub_account_id);
      const d = await ctx.as((tx) => getDocument(tx, a.scope.subAccountId, document_id));
      if (!d) throw new UserFacingError("No document with that id in this account.");
      const { signature, ...rest } = d;
      return { ...rest, signed: Boolean(signature), url: url(a.scope.subAccountId, d.id), clientLink: d.status === "draft" ? null : documentLink((await ctx.audience(a.scope.subAccountId)).links ?? ctx.origin, d.id) };
    },
    { readOnly: true },
  );

  tool(
    "create_document",
    "Create a draft proposal, estimate, contract or invoice. With contact_id the client details come from the contact and their company. Lines from product_ids start at the product's price; pass lines to set prices for this client. The number comes from the account's series unless given. With template_id (list_document_templates) the draft starts from that template instead: its kind, GST setting, lines, text, settings and due days, with merge fields filled for the contact; only contact_id, deal_id, title, subtitle and the look are used then (change the rest with update_document). For a polished proposal, write body with the visual blocks it describes (:::meta, :::steps, :::stats, :::scope, :::cards, :::grid, :::callout) and set title, subtitle, style and accent_color. Merge fields stay as typed in a draft and are filled when it's sent.",
    {
      ...subArg,
      template_id: z.uuid().optional().describe("Start from this document template (kind is then taken from the template)"),
      kind: z.enum(DOCUMENT_KINDS),
      contact_id: z.uuid().optional(),
      deal_id: z.uuid().optional().describe("The deal (opportunity) it's for: shown in the deal's panel; its contact is used when contact_id is left out"),
      gst_mode: z.enum(["gst", "non_gst"]).default("gst"),
      currency: z.enum(DOCUMENT_CURRENCIES).optional().describe("What the amounts are in: INR, USD, EUR, GBP, AED, SGD or AUD (default INR). Nothing is converted. PayPal can take online payments in USD, EUR, GBP, SGD and AUD, not INR or AED"),
      title: z.string().max(200).optional(),
      ...ownLook,
      number: z.string().max(30).optional(),
      product_ids: z.array(z.uuid()).max(50).optional(),
      lines: z.array(lineArg).max(100).optional(),
      client: clientArg,
      body: z.string().max(50000).optional().describe(BODY),
      notes: z.string().max(5000).optional(),
      terms: z.string().max(20000).optional(),
      due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Invoice due date, or 'valid until' for proposals and estimates"),
      show_bank_details: z.boolean().optional(),
      requires_signature: z.boolean().optional(),
      fields: fieldsArg,
      payment_link: z.boolean().optional().describe("Let the client pay online with the account's connected gateway (estimates, contracts and invoices)"),
      payment_schedule: z
        .array(z.object({ percent: z.number().positive().lt(100), due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), label: z.string().max(60).optional() }))
        .min(2)
        .max(12)
        .nullable()
        .optional()
        .describe("Invoices: split the total into 2-12 parts (percent of the total, adding up to 100, due dates in order). The client's Pay button pays the next part. null removes it."),
      reminders: z.boolean().optional().describe("Send the account's reminders for this one: payment reminders on invoices, reminders to sign on proposals, estimates and contracts (default true; the account turns them on in document settings)"),
    },
    async (i) => {
      const a = await ctx.account(i.sub_account_id);
      if (i.template_id) {
        const id = await ctx.as((tx) => createDocumentFromTemplate(tx, a.scope, i.template_id!, { contactId: i.contact_id ?? null, dealId: i.deal_id ?? null, title: i.title ?? null, look: toLook(i) }));
        return { id, url: url(a.scope.subAccountId, id) };
      }
      const id = await ctx.as((tx) =>
        createDocument(tx, a.scope, {
          kind: i.kind,
          contactId: i.contact_id ?? null,
          dealId: i.deal_id ?? null,
          gstMode: i.gst_mode,
          currency: i.currency,
          title: i.title,
          ...toLook(i),
          number: i.number,
          productIds: i.product_ids,
          lines: i.lines ? toLines(i.lines) : undefined,
          client: toClient(i.client),
          body: i.body,
          notes: i.notes,
          terms: i.terms,
          dueDate: i.due_date,
          showBankDetails: i.show_bank_details,
          requiresSignature: i.requires_signature,
          fields: i.fields,
          paymentLink: i.payment_link,
          paymentSchedule: i.payment_schedule === undefined ? undefined : i.payment_schedule && i.payment_schedule.map((x) => ({ percent: x.percent, dueDate: x.due_date, label: x.label ?? null })),
          reminders: i.reminders,
        }),
      );
      return { id, url: url(a.scope.subAccountId, id) };
    },
  );

  tool(
    "update_document",
    "Change a document that the client hasn't accepted, signed or paid: number (must stay unique), title, client, GST setting, place of supply, lines (replaces them all), text (the same Markdown and visual blocks as create_document's body), dates, and its look: style, accent_color, subtitle, header_location. Only the fields given change.",
    {
      ...subArg,
      document_id: z.uuid(),
      number: z.string().min(1).max(30).optional(),
      title: z.string().max(200).optional(),
      ...ownLook,
      gst_mode: z.enum(["gst", "non_gst"]).optional(),
      currency: z.enum(DOCUMENT_CURRENCIES).optional().describe("What the amounts are in: INR, USD, EUR, GBP, AED, SGD or AUD (default INR). Nothing is converted. PayPal can take online payments in USD, EUR, GBP, SGD and AUD, not INR or AED"),
      place_of_supply: z.string().length(2).optional(),
      lines: z.array(lineArg).max(100).optional(),
      client: clientArg,
      body: z.string().max(50000).optional().describe("The whole text again: Markdown and the visual blocks (:::steps … :::) explained at create_document's body"),
      notes: z.string().max(5000).optional(),
      terms: z.string().max(20000).optional(),
      due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      show_bank_details: z.boolean().optional(),
      requires_signature: z.boolean().optional(),
      fields: fieldsArg,
      payment_link: z.boolean().optional().describe("Let the client pay online with the account's connected gateway (estimates, contracts and invoices)"),
      payment_schedule: z
        .array(z.object({ percent: z.number().positive().lt(100), due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), label: z.string().max(60).optional() }))
        .min(2)
        .max(12)
        .nullable()
        .optional()
        .describe("Invoices: split the total into 2-12 parts (percent of the total, adding up to 100, due dates in order). The client's Pay button pays the next part. null removes it."),
      reminders: z.boolean().optional().describe("Send the account's reminders for this one: payment reminders on invoices, reminders to sign on proposals, estimates and contracts (default true; the account turns them on in document settings)"),
    },
    async (i) => {
      const a = await ctx.account(i.sub_account_id);
      await ctx.as((tx) =>
        updateDocument(tx, a.scope.subAccountId, i.document_id, {
          number: i.number,
          title: i.title,
          ...toLook(i),
          gstMode: i.gst_mode,
          currency: i.currency,
          placeOfSupply: i.place_of_supply,
          lines: i.lines ? toLines(i.lines) : undefined,
          client: toClient(i.client),
          body: i.body,
          notes: i.notes,
          terms: i.terms,
          dueDate: i.due_date,
          showBankDetails: i.show_bank_details,
          requiresSignature: i.requires_signature,
          fields: i.fields,
          paymentLink: i.payment_link,
          paymentSchedule: i.payment_schedule === undefined ? undefined : i.payment_schedule && i.payment_schedule.map((x) => ({ percent: x.percent, dueDate: x.due_date, label: x.label ?? null })),
          reminders: i.reminders,
        }),
      );
      return { ok: true, url: url(a.scope.subAccountId, i.document_id) };
    },
  );

  tool(
    "send_document",
    "Send a document's link to its contact by email or WhatsApp (they view, accept or sign, and pay there; an invoice sent by email also has its PDF attached), or with channel 'link' just mark it sent and return the link to share. Ask the user before sending.",
    { ...subArg, document_id: z.uuid(), channel: z.enum([...SEND_CHANNELS, "link"]), message: z.string().max(2000).optional().describe("Optional text; {{link}} places the link") },
    async ({ sub_account_id, document_id, channel, message }) => {
      const a = await ctx.account(sub_account_id);
      if (channel === "link") return { link: await ctx.as((tx) => publishDocument(tx, a.scope.subAccountId, document_id, ctx.origin)) };
      const { link, queued } = await ctx.as((tx) => sendDocument(tx, a.scope, document_id, { channel, origin: ctx.origin, message }));
      return { link, status: await ctx.service((tx) => deliverDocumentMessage(tx, document_id, queued)) };
    },
  );

  tool(
    "request_payment",
    "Request a payment from a contact for any amount, like Request payment in the inbox (GoHighLevel's Text2Pay): makes a one-line invoice, marks it sent and returns its link and a ready message. With a payment gateway connected the contact pays online; otherwise the invoice shows the bank details. Amount in rupees, before GST. With channel, also sends the message to the contact (ask the user first); without, share the link yourself.",
    {
      ...subArg,
      contact_id: z.uuid(),
      description: z.string().min(1).max(200).describe("What the payment is for; the invoice's line and title"),
      amount: z.number().min(1).max(10_000_000).describe("Rupees, before GST"),
      gst_rate: z.union([z.literal(0), z.literal(5), z.literal(12), z.literal(18), z.literal(28)]).default(0).describe("GST % added on top (needs your GSTIN in Business profile); 0 makes a non-GST invoice"),
      channel: z.enum(SEND_CHANNELS).optional().describe("Send the message to the contact on this channel"),
    },
    async ({ sub_account_id, contact_id, description, amount, gst_rate, channel }) => {
      const a = await ctx.account(sub_account_id);
      const request = await ctx.as((tx) => createPaymentRequest(tx, a.scope, contact_id, { description, amount, gstRate: gst_rate }, ctx.origin));
      const out = { documentId: request.documentId, number: request.number, total: request.total / 100, currency: request.currency, link: request.link, payOnline: request.online, message: request.message, url: url(a.scope.subAccountId, request.documentId) };
      if (!channel) return out;
      const { queued } = await ctx.as((tx) => sendDocument(tx, a.scope, request.documentId, { channel, origin: ctx.origin, message: request.message.replace(request.link, "{{link}}") }));
      return { ...out, status: await ctx.service((tx) => deliverDocumentMessage(tx, request.documentId, queued)) };
    },
  );

  tool(
    "convert_document",
    "Make the next document from this one (proposal → estimate → contract → invoice) with the same client, lines and GST setting. An invoice from a paid estimate or contract comes out paid. Returns the new draft.",
    { ...subArg, document_id: z.uuid(), to: z.enum(["estimate", "contract", "invoice"]) },
    async ({ sub_account_id, document_id, to }) => {
      const a = await ctx.account(sub_account_id);
      const id = (await ctx.as((tx) => convertDocument(tx, a.scope, document_id, to)))!;
      return { id, url: url(a.scope.subAccountId, id) };
    },
  );

  tool(
    "record_document_payment",
    "Record a payment received outside the app (bank transfer, UPI, cash, cheque). Invoices take payments in parts and turn paid once they add up to the total; estimates and contracts are paid in one go. Amount in rupees; what's left (invoices) or the total when left out.",
    { ...subArg, document_id: z.uuid(), method: z.enum(PAYMENT_METHODS).default("bank"), amount: z.number().positive().optional(), reference: z.string().max(200).optional(), paid_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() },
    async ({ sub_account_id, document_id, method, amount, reference, paid_on }) => {
      const a = await ctx.account(sub_account_id);
      await ctx.as((tx) => recordDocumentPayment(tx, a.scope.subAccountId, document_id, { method, amount: amount ? Math.round(amount * 100) : null, reference, paidOn: paid_on }));
      return { ok: true };
    },
  );

  tool(
    "void_document",
    "Cancel a sent document. It keeps its number and the client sees it was cancelled.",
    { ...subArg, document_id: z.uuid() },
    async ({ sub_account_id, document_id }) => {
      const a = await ctx.account(sub_account_id);
      await ctx.as((tx) => voidDocument(tx, a.scope.subAccountId, document_id));
      return { ok: true };
    },
    { destructive: true },
  );

  tool(
    "get_document_settings",
    "The account's document settings: bank details, number series (prefix and next number per type; GST and non-GST invoices separate), default terms and agreement text, the saved signature, stamp and signatory for contracts, and how documents look (style, accentColor, subtitle, headerLocation; null: the default).",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await ctx.account(sub_account_id);
      return ctx.as((tx) => getBillingSettings(tx, a.scope.subAccountId));
    },
    { readOnly: true },
  );

  tool(
    "update_document_settings",
    "Change document settings (needs permission to change the account's settings). Only the fields given change. E.g. invoice_prefix 'INV-' and invoice_next 33 makes the next GST invoice INV-33. style, accent_color, subtitle and header_location set how the account's documents look; a template or document can have its own.",
    {
      ...subArg,
      ...lookArgs("null: the default (editorial for proposals and contracts, classic for estimates and invoices; the Brand Kit's first colour; no city)."),
      subtitle: subtitleArg.describe("What new proposals and contracts say under their title (starts as 'for {{contact.name}}'); null or empty for none"),
      bank_account_name: z.string().max(200).optional(),
      bank_account_number: z.string().max(40).optional(),
      bank_ifsc: z.string().max(11).optional(),
      bank_name: z.string().max(200).optional(),
      bank_branch: z.string().max(200).optional(),
      upi_id: z.string().max(100).optional(),
      payment_note: z.string().max(1000).optional(),
      default_terms: z.string().max(20000).optional(),
      default_contract: z.string().max(50000).optional(),
      proposal_prefix: z.string().max(10).optional(),
      proposal_next: z.number().int().min(1).optional(),
      estimate_prefix: z.string().max(10).optional(),
      estimate_next: z.number().int().min(1).optional(),
      contract_prefix: z.string().max(10).optional(),
      contract_next: z.number().int().min(1).optional(),
      invoice_prefix: z.string().max(10).optional(),
      invoice_next: z.number().int().min(1).optional(),
      non_gst_prefix: z.string().max(10).optional(),
      non_gst_next: z.number().int().min(1).optional(),
      number_padding: z.number().int().min(0).max(6).optional(),
      reminders_enabled: z.boolean().optional().describe("Email clients payment reminders for unpaid invoices"),
      reminder_days: z
        .array(z.number().int())
        .optional()
        .describe("Days from the due date to send reminders on: any of -7, -3, -1, 0, 1, 3, 7, 14, 30 (-3 is three days before, 0 the due date)"),
      sign_reminders_enabled: z.boolean().optional().describe("Email whoever hasn't signed or accepted a proposal, estimate or contract yet"),
      sign_reminder_every: z.number().int().min(1).max(14).optional().describe("Days between reminders to sign (the first that many days after it was sent)"),
      sign_reminder_max: z.number().int().min(1).max(5).optional().describe("Reminders to sign per person at most"),
      signature_image_url: z.string().max(1000).optional().describe("Contracts and proposals: the business's saved signature, a public https image (e.g. from upload_media); empty removes it. Goes on every contract and proposal sent from now on, so ask the user first"),
      stamp_image_url: z.string().max(1000).optional().describe("Contracts and proposals: the company stamp, a public https image; empty removes it"),
      default_signer_name: z.string().max(120).optional().describe("Contracts and proposals: who signs for the business"),
    },
    async ({ sub_account_id, ...i }) => {
      const a = await ctx.account(sub_account_id);
      const camel = Object.fromEntries(Object.entries(i).filter(([, v]) => v !== undefined).map(([k, v]) => [k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase()), v]));
      await ctx.as(async (tx) => {
        const { saved: _saved, ...current } = await getBillingSettings(tx, a.scope.subAccountId);
        await saveBillingSettings(tx, { agencyId: a.scope.agencyId, subAccountId: a.scope.subAccountId }, { ...current, ...camel });
      });
      return { ok: true };
    },
  );

  const templateArgs = {
    name: z.string().min(1).max(80),
    title: z.string().max(200).nullable().optional().describe("Merge fields like {{contact.first_name}} are filled when a document is made from it"),
    ...lookArgs("null or left out: Document settings'."),
    subtitle: subtitleArg.describe("The line under the title, e.g. 'for {{contact.name}}'; null or left out: Document settings'"),
    gst_mode: z.enum(["gst", "non_gst"]).default("gst"),
    lines: z.array(lineArg).max(100).default([]),
    body: z.string().max(50000).nullable().optional().describe(BODY),
    notes: z.string().max(5000).nullable().optional(),
    terms: z.string().max(20000).nullable().optional(),
    show_bank_details: z.boolean().default(true),
    payment_link: z.boolean().default(false),
    requires_signature: z.boolean().optional().describe("Proposals and estimates; contracts always need one"),
    fields: fieldsArg,
    due_days: z.number().int().min(0).max(365).nullable().optional().describe("Due date (or 'valid until') as days after the document's date; null for none. Not for contracts."),
    payment_schedule: z
      .array(z.object({ percent: z.number().positive().lt(100), days: z.number().int().min(0).max(365), label: z.string().max(60).optional() }))
      .min(2)
      .max(12)
      .nullable()
      .optional()
      .describe("Invoices: 2-12 parts (percents adding up to 100), each due this many days after the document's date, in order"),
  };
  type TemplateArgs = z.infer<z.ZodObject<typeof templateArgs>>;
  const toTemplate = (kind: (typeof DOCUMENT_KINDS)[number], i: TemplateArgs) => ({
    kind,
    name: i.name,
    title: i.title ?? null,
    ...toLook(i),
    gstMode: i.gst_mode,
    lines: toLines(i.lines),
    body: i.body ?? null,
    notes: i.notes ?? null,
    terms: i.terms ?? null,
    showBankDetails: i.show_bank_details,
    paymentLink: i.payment_link,
    requiresSignature: i.requires_signature,
    fields: i.fields ?? [],
    dueDays: i.due_days ?? null,
    paymentSchedule: i.payment_schedule ? i.payment_schedule.map((x) => ({ percent: x.percent, days: x.days, label: x.label ?? null })) : null,
  });

  tool(
    "list_document_templates",
    "The account's document templates (reusable proposals, estimates, contracts and invoices), with their lines (unitPrice in paise), text, settings, due days and look (style, accentColor, subtitle, headerLocation; null follows Document settings). Use one with create_document's template_id.",
    { ...subArg, kind: z.enum(DOCUMENT_KINDS).optional() },
    async ({ sub_account_id, kind }) => {
      const a = await ctx.account(sub_account_id);
      return ctx.as((tx) => listDocumentTemplates(tx, a.scope.subAccountId, { kind }));
    },
    { readOnly: true },
  );

  tool(
    "create_document_template",
    "Add a document template: a reusable proposal, estimate, contract or invoice, with its look and its text in Markdown and visual blocks. Names are unique in the account (any case). Prices in rupees before GST.",
    { ...subArg, kind: z.enum(DOCUMENT_KINDS), ...templateArgs },
    async ({ sub_account_id, kind, ...i }) => {
      const a = await ctx.account(sub_account_id);
      const id = await ctx.as((tx) => createDocumentTemplate(tx, a.scope, toTemplate(kind, i)));
      return { id };
    },
  );

  tool(
    "update_document_template",
    "Replace a document template's name, lines, text, look and settings (its kind stays). Send every field you want to keep; body takes the same Markdown and visual blocks as create_document_template's.",
    { ...subArg, template_id: z.uuid(), ...templateArgs, body: z.string().max(50000).nullable().optional().describe("Proposal or agreement text: Markdown and the visual blocks (:::steps … :::) explained at create_document_template's body") },
    async ({ sub_account_id, template_id, ...i }) => {
      const a = await ctx.account(sub_account_id);
      await ctx.as(async (tx) => {
        const t = await getDocumentTemplate(tx, a.scope.subAccountId, template_id);
        if (!t) throw new UserFacingError("No template with that id in this account.");
        await updateDocumentTemplate(tx, a.scope.subAccountId, template_id, toTemplate(t.kind, i));
      });
      return { ok: true };
    },
  );

  tool(
    "save_document_as_template",
    "Save a document as a template: its kind, lines, text and settings, with its due date and schedule dates as days after its date (the client, number and dates aren't kept). With replace_template_id it overwrites that template instead.",
    { ...subArg, document_id: z.uuid(), name: z.string().min(1).max(80), replace_template_id: z.uuid().optional() },
    async ({ sub_account_id, document_id, name, replace_template_id }) => {
      const a = await ctx.account(sub_account_id);
      const id = await ctx.as((tx) => saveDocumentAsTemplate(tx, a.scope, document_id, name, { replaceId: replace_template_id ?? null }));
      return { id };
    },
  );

  tool(
    "delete_document_template",
    "Remove a document template. Documents made from it stay.",
    { ...subArg, template_id: z.uuid() },
    async ({ sub_account_id, template_id }) => {
      const a = await ctx.account(sub_account_id);
      await ctx.as((tx) => deleteDocumentTemplate(tx, a.scope.subAccountId, template_id));
      return { ok: true };
    },
    { destructive: true },
  );

  const recurringArgs = {
    template_id: z.uuid().describe("An invoice template (list_document_templates kind=invoice)"),
    contact_id: z.uuid(),
    every: z.number().int().min(1).max(12).default(1),
    unit: z.enum(RECURRING_UNITS).default("month"),
    start_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("The first invoice's date (today or later, India time)"),
    max_count: z.number().int().min(1).max(120).nullable().optional().describe("Stop after this many invoices; null or left out: until stopped"),
    auto_send: z.boolean().default(true).describe("Email each invoice to the client with its link to pay (false: saved as a draft to check and send)"),
  };
  type RecurringArgs = z.infer<z.ZodObject<typeof recurringArgs>>;
  const toRecurring = (i: RecurringArgs) => ({ templateId: i.template_id, contactId: i.contact_id, every: i.every, unit: i.unit, startOn: i.start_on, maxCount: i.max_count ?? null, autoSend: i.auto_send });

  tool(
    "list_recurring_invoices",
    "Recurring invoices: an invoice template sent to a client every N weeks, months or years. Shows the schedule, next date, how many were made, the last invoice, status (active, paused, ended) and the last error.",
    { ...subArg, contact_id: z.uuid().optional() },
    async ({ sub_account_id, contact_id }) => {
      const a = await ctx.account(sub_account_id);
      return ctx.as((tx) => listRecurringInvoices(tx, a.scope.subAccountId, { contactId: contact_id }));
    },
    { readOnly: true },
  );

  tool(
    "create_recurring_invoice",
    "Start billing a client on a schedule from an invoice template. Each invoice is made on its date (from 9 am in the account's time zone) from the template as it is then, with merge fields filled for the client, numbered from the account's series, and emailed with its link (auto_send). To change the lines later, change the template.",
    { ...subArg, ...recurringArgs },
    async ({ sub_account_id, ...i }) => {
      const a = await ctx.account(sub_account_id);
      const id = await ctx.as((tx) => createRecurringInvoice(tx, a.scope, toRecurring(i)));
      return { id };
    },
  );

  tool(
    "update_recurring_invoice",
    "Change a recurring invoice's template, client, schedule or sending (send every field). A changed schedule starts from its next date from today. status 'paused' pauses it; 'active' resumes it (dates missed while paused are skipped).",
    { ...subArg, recurring_id: z.uuid(), ...recurringArgs, status: z.enum(["active", "paused"]).optional() },
    async ({ sub_account_id, recurring_id, status, ...i }) => {
      const a = await ctx.account(sub_account_id);
      await ctx.as(async (tx) => {
        await updateRecurringInvoice(tx, a.scope.subAccountId, recurring_id, toRecurring(i));
        if (status === "paused") await pauseRecurringInvoice(tx, a.scope.subAccountId, recurring_id).catch(() => {});
        if (status === "active") await resumeRecurringInvoice(tx, a.scope.subAccountId, recurring_id);
      });
      return { ok: true };
    },
  );

  tool(
    "delete_recurring_invoice",
    "Stop and remove a recurring invoice. The invoices it made stay.",
    { ...subArg, recurring_id: z.uuid() },
    async ({ sub_account_id, recurring_id }) => {
      const a = await ctx.account(sub_account_id);
      await ctx.as((tx) => deleteRecurringInvoice(tx, a.scope.subAccountId, recurring_id));
      return { ok: true };
    },
    { destructive: true },
  );
}
