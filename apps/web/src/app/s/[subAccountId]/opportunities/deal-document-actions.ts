"use server";

import { listDocuments, listDocumentTemplates, oneByOne } from "@asr/core";
import type { DocumentKind } from "@asr/core/document-math";
import { asUser, requireModule } from "@/lib/session";

export type DealDocuments = {
  documents: { id: string; kind: DocumentKind; number: string; title: string | null; status: string; total: number; currency: string; paid: boolean; amountPaid: number; dueDate: string | null; issueDate: string; paymentSchedule: Awaited<ReturnType<typeof listDocuments>>[number]["paymentSchedule"]; linked: boolean }[];
  templates: { id: string; name: string; kind: DocumentKind }[];
  canManage: boolean;
};

/** For the deal panel: the deal's proposals, contracts and invoices, and its contact's that aren't for any deal. */
export async function dealDocumentsAction(subAccountId: string, dealId: string): Promise<DealDocuments | null> {
  if (!/^[0-9a-f-]{36}$/i.test(dealId)) return null;
  const ctx = await requireModule(subAccountId, "payments");
  const canManage = ctx.level === "platform_admin" || ctx.permissions.includes("payments.manage");
  const [rows, templates] = await asUser((tx) =>
    oneByOne(
      () => listDocuments(tx, subAccountId, { dealId, limit: 50 }),
      () => (canManage ? listDocumentTemplates(tx, subAccountId) : []),
    ),
  );
  return {
    documents: rows.map((d) => ({
      id: d.id,
      kind: d.kind as DocumentKind,
      number: d.number,
      title: d.title,
      status: d.status,
      total: d.total,
      currency: d.currency,
      paid: Boolean(d.paidAt),
      amountPaid: d.amountPaid,
      dueDate: d.dueDate,
      issueDate: d.issueDate,
      paymentSchedule: d.paymentSchedule,
      linked: d.dealId === dealId,
    })),
    templates: templates.map((t) => ({ id: t.id, name: t.name, kind: t.kind })),
    canManage,
  };
}
