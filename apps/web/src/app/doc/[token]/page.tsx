import { formatMoney, getPublicDocument } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { DocumentView } from "@/components/billing-doc/document-view";
import { PrintButton } from "@/components/invoice/print-button";
import { PayButton } from "./pay-button";
import { RespondForm } from "./respond-form";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Document", robots: { index: false, follow: false } };

/**
 * The client's copy of a proposal, estimate, contract or invoice (docs/DOCUMENTS.md), from the signed link the team
 * sent. They accept, sign or decline it here, and pay (online when the team turned on a payment link, or by bank transfer).
 */
export default async function DocumentPage({ params }: { params: Promise<{ token: string }> }) {
  const token = decodeURIComponent((await params).token);
  const doc = await withService(getDatabase(), (tx) => getPublicDocument(tx, token));
  if (!doc) notFound();
  const canRespond = doc.kind !== "invoice" && (doc.status === "sent" || doc.status === "viewed");
  return (
    <main className="min-h-dvh bg-neutral-100 py-6 text-neutral-900 sm:py-10 print:bg-white print:py-0">
      <div className="mx-auto max-w-3xl space-y-4 px-4 sm:px-0 print:px-0">
        <div className="overflow-hidden rounded-2xl shadow-sm ring-1 ring-black/5 print:rounded-none print:shadow-none print:ring-0">
          <DocumentView doc={doc} />
        </div>
        {canRespond ? (
          <div className="rounded-2xl bg-white p-6 shadow-sm ring-1 ring-black/5 print:hidden">
            <RespondForm token={token} kind={doc.kind} requiresSignature={doc.requiresSignature} defaultName={doc.client.name ?? ""} />
          </div>
        ) : null}
        {doc.payOnline ? (
          <div className="rounded-2xl bg-white p-6 shadow-sm ring-1 ring-black/5 print:hidden">
            <h2 className="mb-3 text-lg font-semibold">Pay online</h2>
            <PayButton token={token} label={`Pay ${formatMoney(doc.total, doc.currency)} online`} />
          </div>
        ) : null}
        <div className="flex justify-end print:hidden">
          <PrintButton />
        </div>
      </div>
    </main>
  );
}
