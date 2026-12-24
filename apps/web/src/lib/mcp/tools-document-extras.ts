import "server-only";
import {
  addDocumentSigner,
  clearDocumentPayment,
  deleteDocument,
  deliverMessage,
  getDocument,
  listDocumentSigners,
  refreshDocumentClient,
  removeDocumentPayment,
  removeDocumentSigner,
  SEND_CHANNELS,
  sendToSigner,
  signerLink,
  UserFacingError,
} from "@asr/core";
import { z } from "zod";
import { subArg, type McpCtx, type ToolFn } from "./context";

/**
 * The rest of a document's page (docs/DOCUMENTS.md): deleting a draft, the Signers card (more people who sign on their
 * own links), taking back a payment recorded by mistake and refreshing the client's details from the contact.
 * Countersigning ("We sign it too") stays in the app: it's a person's signature. Runs as the person under RLS through the app's own core
 * functions; the document is looked up in this account first.
 */
export function documentExtraTools(tool: ToolFn, ctx: McpCtx) {
  async function doc(sub: string, id: string) {
    const d = await ctx.as((tx) => getDocument(tx, sub, id));
    if (!d) throw new UserFacingError("No document with that id in this account.");
    return d;
  }
  /** Signers with their own link once the document is out (a draft has no link yet). */
  async function signers(sub: string, id: string) {
    const d = await doc(sub, id);
    const rows = await ctx.as((tx) => listDocumentSigners(tx, d.id));
    const out = d.status !== "draft";
    const origin = (await ctx.audience(sub)).links ?? ctx.origin;
    return rows.map((s) => ({ id: s.id, contactId: s.contactId, name: s.name, email: s.email, phone: s.phone, signedAt: s.signedAt, signedAs: s.signerName, link: out ? signerLink(origin, s.id) : null }));
  }

  tool(
    "delete_document",
    "Delete a draft proposal, estimate, contract or invoice (the newest draft's number goes back to its series). Sent documents are voided with void_document instead. Ask the user first.",
    { ...subArg, document_id: z.uuid() },
    async ({ sub_account_id, document_id }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      const d = await doc(sub, document_id);
      if (d.status !== "draft") throw new UserFacingError("Only drafts can be deleted; void a sent document with void_document instead.");
      await ctx.as((tx) => deleteDocument(tx, sub, document_id));
      return { ok: true };
    },
    { destructive: true },
  );

  tool(
    "list_document_signers",
    "The other people who sign a proposal, estimate or contract besides its client, in order: whether and as whom they signed, and each one's own signing link once the document is sent.",
    { ...subArg, document_id: z.uuid() },
    async ({ sub_account_id, document_id }) => {
      const a = await ctx.account(sub_account_id);
      return signers(a.scope.subAccountId, document_id);
    },
    { readOnly: true },
  );

  tool(
    "add_document_signer",
    "Add a contact who signs the document too, on their own link (up to 5; the document must ask for a signature and nobody has signed yet). The client signs on the main link. Returns the signers.",
    { ...subArg, document_id: z.uuid(), contact_id: z.uuid() },
    async ({ sub_account_id, document_id, contact_id }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      await doc(sub, document_id);
      await ctx.as((tx) => addDocumentSigner(tx, { agencyId: a.scope.agencyId, subAccountId: sub }, document_id, contact_id));
      return signers(sub, document_id);
    },
  );

  tool(
    "remove_document_signer",
    "Take a signer off the document (before anyone has signed). Signer ids from list_document_signers.",
    { ...subArg, document_id: z.uuid(), signer_id: z.uuid() },
    async ({ sub_account_id, document_id, signer_id }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      if (!(await signers(sub, document_id)).some((s) => s.id === signer_id)) throw new UserFacingError("No signer with that id on this document.");
      await ctx.as((tx) => removeDocumentSigner(tx, sub, document_id, signer_id));
      return { ok: true };
    },
    { destructive: true },
  );

  tool(
    "send_document_to_signer",
    "Send one signer their own signing link by email or WhatsApp (the document must already be sent to the client; send_document does that). Ask the user before sending.",
    { ...subArg, document_id: z.uuid(), signer_id: z.uuid(), channel: z.enum(SEND_CHANNELS) },
    async ({ sub_account_id, document_id, signer_id, channel }) => {
      const a = await ctx.account(sub_account_id);
      await doc(a.scope.subAccountId, document_id);
      const { link, queued } = await ctx.as((tx) => sendToSigner(tx, a.scope, document_id, signer_id, { channel, origin: ctx.origin }));
      return { link, status: await ctx.service((tx) => deliverMessage(tx, queued)) };
    },
  );

  tool(
    "remove_document_payment",
    "Take back an invoice payment recorded by mistake (payment ids in get_document's payments). Online (Razorpay) payments can't be removed: refund them from Payments.",
    { ...subArg, document_id: z.uuid(), payment_id: z.uuid() },
    async ({ sub_account_id, document_id, payment_id }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      await doc(sub, document_id);
      await ctx.as((tx) => removeDocumentPayment(tx, sub, document_id, payment_id));
      return { ok: true };
    },
    { destructive: true },
  );

  tool(
    "clear_document_payment",
    "Take back a payment marked on an invoice the old way (one amount, no payment rows: get_document shows paidAt and no payments). Payments listed in get_document's payments are removed one by one with remove_document_payment; online (Razorpay) payments are refunded from Payments instead. Ask the user first.",
    { ...subArg, document_id: z.uuid() },
    async ({ sub_account_id, document_id }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      await doc(sub, document_id);
      await ctx.as((tx) => clearDocumentPayment(tx, sub, document_id));
      return { ok: true };
    },
    { destructive: true },
  );

  tool(
    "refresh_document_client",
    "Copy the client's current details (name, email, phone, address, company, GSTIN and state, which sets the place of supply) from the linked contact and company onto a document, after they changed. Documents without a contact can't be refreshed.",
    { ...subArg, document_id: z.uuid() },
    async ({ sub_account_id, document_id }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      await doc(sub, document_id);
      await ctx.as((tx) => refreshDocumentClient(tx, sub, document_id));
      const d = await doc(sub, document_id);
      return { ok: true, client: d.client, placeOfSupply: d.placeOfSupply };
    },
  );
}
