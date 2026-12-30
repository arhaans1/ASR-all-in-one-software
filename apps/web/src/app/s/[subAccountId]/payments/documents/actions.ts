"use server";

import {
  clearDocumentPayment,
  removeDocumentPayment,
  convertDocument,
  createDocument,
  createDocumentFromTemplate,
  createRecurringInvoice,
  deleteRecurringInvoice,
  pauseRecurringInvoice,
  resumeRecurringInvoice,
  updateRecurringInvoice,
  type RecurringInvoiceInput,
  type RecurringUnit,
  deleteDocument,
  deleteDocumentTemplate,
  getBillingSettings,
  getDocumentTemplate,
  saveDocumentAsTemplate,
  updateDocumentTemplate,
  deliverDocumentMessage,
  deliverMessage,
  setDocumentImage,
  publishDocument,
  recordDocumentPayment,
  refreshDocumentClient,
  saveBillingSettings,
  sendDocument,
  updateDocument,
  UserFacingError,
  voidDocument,
  addDocumentSigner,
  removeDocumentSigner,
  sendToSigner,
  countersignDocument,
  type DocumentInput,
  type DocumentKind,
  type DocumentStyle,
  type SendChannel,
  writeDocumentText,
} from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { formText, requestOrigin, runAction, runDataAction, type ActionState, type DataResult } from "@/lib/actions";
import { uploadBrandingImage } from "@/lib/branding-image";
import { asUser, requireModule } from "@/lib/session";

const base = (sub: string) => `/s/${sub}/payments/documents`;
const refresh = (sub: string) => revalidatePath(base(sub), "layout");

/** Payments users with payments.manage write and send documents (the database checks it too). */
async function manager(sub: string) {
  const ctx = await requireModule(sub, "payments");
  if (ctx.level !== "platform_admin" && !ctx.permissions.includes("payments.manage")) throw new UserFacingError("You need permission to manage payments to do that.");
  return { ctx, scope: { agencyId: ctx.agency.id, subAccountId: sub, userId: ctx.userId } };
}

/** Document settings (bank details, UPI, numbering, signature and stamp) need settings.edit (the database checks it too). */
async function settingsAdmin(sub: string) {
  const ctx = await requireModule(sub, "payments");
  if (ctx.level !== "platform_admin" && !ctx.permissions.includes("settings.edit")) throw new UserFacingError("Only people who can change the account's settings can change document settings.");
  return { agencyId: ctx.agency.id, subAccountId: sub };
}

/** The Look fields (look-fields.tsx): blank follows Document settings. */
const look = (form: FormData) => ({
  style: formText(form, "style") as DocumentStyle | "",
  accentColor: formText(form, "accentColor"),
  subtitle: formText(form, "subtitle"),
  headerLocation: formText(form, "headerLocation"),
});

const bool = (form: FormData, key: string) => form.get(key) === "on" || form.get(key) === "true";

export async function createDocumentAction(sub: string, _: ActionState, form: FormData): Promise<ActionState> {
  let id = "";
  const result = await runAction(async () => {
    const { scope } = await manager(sub);
    const productId = formText(form, "productId");
    const templateId = formText(form, "templateId");
    const dealId = formText(form, "dealId") || null;
    // A template brings its own type, tax setting and lines; the client and a typed title still apply.
    if (templateId) {
      id = await asUser((tx) => createDocumentFromTemplate(tx, scope, templateId, { contactId: formText(form, "contactId") || null, dealId, title: formText(form, "title") || null }));
      return;
    }
    id = await asUser((tx) =>
      createDocument(tx, scope, {
        kind: formText(form, "kind") as DocumentKind,
        contactId: formText(form, "contactId") || null,
        dealId,
        dealValueLine: bool(form, "dealValueLine"),
        gstMode: formText(form, "gstMode") === "non_gst" ? "non_gst" : "gst",
        title: formText(form, "title"),
        productIds: productId ? [productId] : [],
      }),
    );
  });
  if (!result?.ok) return result;
  refresh(sub);
  redirect(`${base(sub)}/${id}`);
}

/** The editor's save: every field, with the lines as JSON (prices in paise). */
export async function updateDocumentAction(sub: string, id: string, _: ActionState, form: FormData): Promise<ActionState> {
  const result = await runAction(async () => {
    await manager(sub);
    let lines: unknown;
    let schedule: unknown;
    let fields: unknown;
    try {
      lines = JSON.parse(formText(form, "lines") || "[]");
      fields = form.has("fields") ? JSON.parse(formText(form, "fields") || "[]") : undefined;
      schedule = form.has("paymentSchedule") ? JSON.parse(formText(form, "paymentSchedule") || "null") : undefined;
    } catch {
      throw new UserFacingError("The lines couldn't be read. Reload the page and try again.");
    }
    await asUser((tx) =>
      updateDocument(tx, sub, id, {
        title: formText(form, "title"),
        ...(form.has("lookShown") ? look(form) : {}),
        number: formText(form, "number"),
        issueDate: formText(form, "issueDate"),
        dueDate: formText(form, "dueDate"),
        gstMode: formText(form, "gstMode") === "non_gst" ? "non_gst" : "gst",
        currency: form.has("currency") ? (formText(form, "currency") as DocumentInput["currency"]) : undefined,
        placeOfSupply: formText(form, "placeOfSupply"),
        client: {
          name: formText(form, "clientName"),
          companyName: formText(form, "clientCompany"),
          email: formText(form, "clientEmail"),
          phone: formText(form, "clientPhone"),
          gstin: formText(form, "clientGstin"),
          pan: formText(form, "clientPan"),
          address: formText(form, "clientAddress"),
          stateCode: formText(form, "clientState"),
        },
        lines: lines as never,
        body: form.has("body") ? formText(form, "body") : undefined,
        notes: formText(form, "notes"),
        terms: formText(form, "terms"),
        showBankDetails: bool(form, "showBankDetails"),
        requiresSignature: form.has("requiresSignatureShown") ? bool(form, "requiresSignature") : undefined,
        countersign: form.has("countersignShown") ? bool(form, "countersign") : undefined,
        paymentLink: form.has("paymentLinkShown") ? bool(form, "paymentLink") : undefined,
        paymentSchedule: schedule as never,
        fields: fields as never,
        reminders: form.has("remindersShown") ? bool(form, "reminders") : undefined,
      }),
    );
  });
  if (result?.ok) refresh(sub);
  return result;
}

export async function refreshClientAction(sub: string, id: string): Promise<ActionState> {
  const result = await runAction(async () => {
    await manager(sub);
    await asUser((tx) => refreshDocumentClient(tx, sub, id));
    return { message: "Client details updated from the contact." };
  });
  if (result?.ok) refresh(sub);
  return result;
}

/** Marks it sent and returns the client's link, to share it yourself. */
export async function publishDocumentAction(sub: string, id: string): Promise<ActionState> {
  const result = await runAction(async () => {
    await manager(sub);
    const origin = await requestOrigin();
    const link = await asUser((tx) => publishDocument(tx, sub, id, origin));
    return { link, message: "Ready to share. Copy the link." };
  });
  if (result?.ok) refresh(sub);
  return result;
}

export async function sendDocumentAction(sub: string, id: string, _: ActionState, form: FormData): Promise<ActionState> {
  const result = await runAction(async () => {
    const { scope } = await manager(sub);
    const origin = await requestOrigin();
    const { queued } = await asUser((tx) => sendDocument(tx, scope, id, { channel: formText(form, "channel") as SendChannel, origin, message: formText(form, "message") }));
    // An invoice sent by email carries its PDF.
    const sent = await withService(getDatabase(), (tx) => deliverDocumentMessage(tx, id, queued));
    if (sent === "failed") throw new UserFacingError("It's marked sent, but the message didn't go out. Check the conversation for the error, or copy the link.");
    return { message: "Sent." };
  });
  if (result?.ok) refresh(sub);
  return result;
}

export async function addSignerAction(sub: string, id: string, _: ActionState, form: FormData): Promise<ActionState> {
  const result = await runAction(async () => {
    const { scope } = await manager(sub);
    const contactId = formText(form, "contactId");
    if (!contactId) throw new UserFacingError("Pick a contact.");
    await asUser((tx) => addDocumentSigner(tx, scope, id, contactId));
    return { message: "Signer added." };
  });
  if (result?.ok) refresh(sub);
  return result;
}

export async function removeSignerAction(sub: string, id: string, signerId: string): Promise<ActionState> {
  const result = await runAction(async () => {
    await manager(sub);
    await asUser((tx) => removeDocumentSigner(tx, sub, id, signerId));
    return { message: "Signer removed." };
  });
  if (result?.ok) refresh(sub);
  return result;
}

export async function sendToSignerAction(sub: string, id: string, signerId: string, _: ActionState, form: FormData): Promise<ActionState> {
  const result = await runAction(async () => {
    const { scope } = await manager(sub);
    const origin = await requestOrigin();
    const { queued } = await asUser((tx) => sendToSigner(tx, scope, id, signerId, { channel: formText(form, "channel") as SendChannel, origin }));
    const sent = await withService(getDatabase(), (tx) => deliverMessage(tx, queued));
    if (sent === "failed") throw new UserFacingError("The message didn't go out. Check the conversation for the error, or copy the link.");
    return { message: "Sent." };
  });
  if (result?.ok) refresh(sub);
  return result;
}

export async function countersignAction(sub: string, id: string, _: ActionState, form: FormData): Promise<ActionState> {
  const result = await runAction(async () => {
    await manager(sub);
    const status = await asUser((tx) => countersignDocument(tx, sub, id, { name: formText(form, "name"), signature: form.get("useSaved") === "on" ? "saved" : formText(form, "signature") }));
    return { message: status === "waiting" ? "Countersigned. It's waiting for the others to sign." : "Countersigned. Everyone has signed." };
  });
  if (result?.ok) refresh(sub);
  return result;
}

export async function recordPaymentAction(sub: string, id: string, _: ActionState, form: FormData): Promise<ActionState> {
  const result = await runAction(async () => {
    await manager(sub);
    const rupees = formText(form, "amount").replace(/[,\s₹]/g, "");
    if (rupees && !/^\d+(\.\d{1,2})?$/.test(rupees)) throw new UserFacingError("Enter the amount in rupees, like 59000 or 59000.50.");
    await asUser((tx) =>
      recordDocumentPayment(tx, sub, id, {
        method: formText(form, "method") as never,
        reference: formText(form, "reference"),
        amount: rupees ? Math.round(Number(rupees) * 100) : null,
        paidOn: formText(form, "paidOn"),
      }),
    );
    return { message: "Payment recorded." };
  });
  if (result?.ok) refresh(sub);
  return result;
}

export async function clearPaymentAction(sub: string, id: string): Promise<ActionState> {
  const result = await runAction(async () => {
    await manager(sub);
    await asUser((tx) => clearDocumentPayment(tx, sub, id));
    return { message: "Payment removed." };
  });
  if (result?.ok) refresh(sub);
  return result;
}

export async function removePaymentAction(sub: string, id: string, paymentId: string): Promise<ActionState> {
  const result = await runAction(async () => {
    await manager(sub);
    await asUser((tx) => removeDocumentPayment(tx, sub, id, paymentId));
    return { message: "Payment removed." };
  });
  if (result?.ok) refresh(sub);
  return result;
}

export async function convertDocumentAction(sub: string, id: string, to: DocumentKind): Promise<ActionState> {
  let newId = "";
  const result = await runAction(async () => {
    const { scope } = await manager(sub);
    newId = (await asUser((tx) => convertDocument(tx, scope, id, to)))!;
  });
  if (!result?.ok) return result;
  refresh(sub);
  redirect(`${base(sub)}/${newId}`);
}

export async function voidDocumentAction(sub: string, id: string): Promise<ActionState> {
  const result = await runAction(async () => {
    await manager(sub);
    await asUser((tx) => voidDocument(tx, sub, id));
    return { message: "Voided." };
  });
  if (result?.ok) refresh(sub);
  return result;
}

export async function deleteDocumentAction(sub: string, id: string): Promise<ActionState> {
  const result = await runAction(async () => {
    await manager(sub);
    await asUser((tx) => deleteDocument(tx, sub, id));
  });
  if (!result?.ok) return result;
  refresh(sub);
  redirect(base(sub));
}

export async function saveBillingSettingsAction(sub: string, _: ActionState, form: FormData): Promise<ActionState> {
  const result = await runAction(async () => {
    const scope = await settingsAdmin(sub);
    const t = (k: string) => formText(form, k);
    await asUser(async (tx) => {
      // The signature and stamp images have their own upload (below).
      const { signatureImageUrl, stampImageUrl } = await getBillingSettings(tx, sub);
      await saveBillingSettings(tx, scope, {
        ...look(form),
        signatureImageUrl,
        stampImageUrl,
        defaultSignerName: t("defaultSignerName"),
        bankAccountName: t("bankAccountName"),
        bankAccountNumber: t("bankAccountNumber"),
        bankIfsc: t("bankIfsc"),
        bankName: t("bankName"),
        bankBranch: t("bankBranch"),
        upiId: t("upiId"),
        paymentNote: t("paymentNote"),
        defaultTerms: t("defaultTerms"),
        defaultContract: t("defaultContract"),
        proposalPrefix: t("proposalPrefix"),
        proposalNext: t("proposalNext"),
        estimatePrefix: t("estimatePrefix"),
        estimateNext: t("estimateNext"),
        contractPrefix: t("contractPrefix"),
        contractNext: t("contractNext"),
        invoicePrefix: t("invoicePrefix"),
        invoiceNext: t("invoiceNext"),
        nonGstPrefix: t("nonGstPrefix"),
        nonGstNext: t("nonGstNext"),
        numberPadding: t("numberPadding") || 0,
        remindersEnabled: bool(form, "remindersEnabled"),
        reminderDays: form.getAll("reminderDays").map((v) => Number(v)),
        signRemindersEnabled: bool(form, "signRemindersEnabled"),
        signReminderEvery: t("signReminderEvery") || 3,
        signReminderMax: t("signReminderMax") || 3,
      });
    });
    return { message: "Settings saved." };
  });
  if (result?.ok) refresh(sub);
  return result;
}

const IMAGE_NAME = { signature: "signature", stamp: "company stamp" } as const;

/**
 * The saved signature or company stamp (Document settings). The file a new one replaces stays in storage: contracts
 * already sent carry its address.
 */
export async function uploadDocumentImageAction(sub: string, which: "signature" | "stamp", _: ActionState, form: FormData): Promise<ActionState> {
  const result = await runAction(async () => {
    const scope = await settingsAdmin(sub);
    const kind = which === "stamp" ? "stamp" : "signature";
    const url = await uploadBrandingImage(scope, kind, IMAGE_NAME[kind], form.get("image"));
    await asUser((tx) => setDocumentImage(tx, scope, kind, url));
    return { message: kind === "stamp" ? "Stamp saved." : "Signature saved." };
  });
  if (result?.ok) refresh(sub);
  return result;
}

export async function removeDocumentImageAction(sub: string, which: "signature" | "stamp", _: ActionState): Promise<ActionState> {
  const result = await runAction(async () => {
    const scope = await settingsAdmin(sub);
    await asUser((tx) => setDocumentImage(tx, scope, which === "stamp" ? "stamp" : "signature", null));
    return { message: which === "stamp" ? "Stamp removed." : "Signature removed." };
  });
  if (result?.ok) refresh(sub);
  return result;
}

/** "Save as template" on a document: a new template, or over an existing one (how a template's lines change). */
export async function saveAsTemplateAction(sub: string, id: string, _: ActionState, form: FormData): Promise<ActionState> {
  const result = await runAction(async () => {
    const { scope } = await manager(sub);
    await asUser((tx) => saveDocumentAsTemplate(tx, scope, id, formText(form, "name"), { replaceId: formText(form, "replaceId") || null }));
    return { message: "Saved as a template." };
  });
  if (result?.ok) refresh(sub);
  return result;
}

/** A template's name, title, due days, notes, terms and payment options; its lines come from "Save as template". */
export async function updateTemplateAction(sub: string, templateId: string, _: ActionState, form: FormData): Promise<ActionState> {
  const result = await runAction(async () => {
    await manager(sub);
    await asUser(async (tx) => {
      const t = await getDocumentTemplate(tx, sub, templateId);
      if (!t) throw new UserFacingError("That template is gone.");
      const due = formText(form, "dueDays");
      await updateDocumentTemplate(tx, sub, templateId, {
        kind: t.kind,
        name: formText(form, "name"),
        title: formText(form, "title") || null,
        ...look(form),
        gstMode: t.gstMode as "gst" | "non_gst",
        lines: t.lines,
        body: t.body,
        notes: formText(form, "notes") || null,
        terms: formText(form, "terms") || null,
        showBankDetails: bool(form, "showBankDetails"),
        paymentLink: t.kind === "proposal" ? t.paymentLink : bool(form, "paymentLink"),
        requiresSignature: t.kind === "proposal" || t.kind === "estimate" ? bool(form, "requiresSignature") : t.requiresSignature,
        dueDays: due === "" ? null : Number(due),
        paymentSchedule: t.paymentSchedule,
        fields: t.fields,
      });
    });
    return { message: "Template saved." };
  });
  if (result?.ok) refresh(sub);
  return result;
}

export async function deleteTemplateAction(sub: string, templateId: string): Promise<ActionState> {
  const result = await runAction(async () => {
    await manager(sub);
    await asUser((tx) => deleteDocumentTemplate(tx, sub, templateId));
    return { message: "Template removed. Documents made from it stay." };
  });
  if (result?.ok) refresh(sub);
  return result;
}

// ── Recurring invoices (docs/DOCUMENTS.md "Recurring invoices") ───────────────────────

function recurringFrom(form: FormData): RecurringInvoiceInput {
  const max = formText(form, "maxCount");
  return {
    templateId: formText(form, "templateId"),
    contactId: formText(form, "contactId"),
    every: Number(formText(form, "every") || 1),
    unit: (formText(form, "unit") || "month") as RecurringUnit,
    startOn: formText(form, "startOn"),
    maxCount: max ? Number(max) : null,
    autoSend: bool(form, "autoSend"),
  };
}

export async function createRecurringAction(sub: string, _: ActionState, form: FormData): Promise<ActionState> {
  const result = await runAction(async () => {
    const { scope } = await manager(sub);
    await asUser((tx) => createRecurringInvoice(tx, scope, recurringFrom(form)));
    return { message: "Recurring invoice set up." };
  });
  if (result?.ok) refresh(sub);
  return result;
}

export async function updateRecurringAction(sub: string, id: string, _: ActionState, form: FormData): Promise<ActionState> {
  const result = await runAction(async () => {
    await manager(sub);
    await asUser((tx) => updateRecurringInvoice(tx, sub, id, recurringFrom(form)));
    return { message: "Recurring invoice saved." };
  });
  if (result?.ok) refresh(sub);
  return result;
}

export async function pauseRecurringAction(sub: string, id: string, resume: boolean): Promise<ActionState> {
  const result = await runAction(async () => {
    await manager(sub);
    await asUser((tx) => (resume ? resumeRecurringInvoice(tx, sub, id) : pauseRecurringInvoice(tx, sub, id)));
    return { message: resume ? "Resumed." : "Paused." };
  });
  if (result?.ok) refresh(sub);
  return result;
}

export async function deleteRecurringAction(sub: string, id: string): Promise<ActionState> {
  const result = await runAction(async () => {
    await manager(sub);
    await asUser((tx) => deleteRecurringInvoice(tx, sub, id));
    return { message: "Recurring invoice removed. The invoices it made stay." };
  });
  if (result?.ok) refresh(sub);
  return result;
}

/** "Write with AI" on a proposal or contract (docs/DOCUMENTS.md "Write with AI"): returns the text; nothing is saved. */
export async function writeDocumentTextAction(sub: string, id: string, input: { instruction: string; draft: string }): Promise<DataResult<{ text: string }>> {
  return runDataAction(async () => {
    const { scope } = await manager(sub);
    return writeDocumentText(asUser, { agencyId: scope.agencyId, subAccountId: sub }, id, input);
  });
}
