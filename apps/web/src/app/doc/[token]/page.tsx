import { formatMoney, getPublicDocument } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { everyLabel } from "@asr/core/document-math";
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
  const rec = doc.recurring && doc.recurring.error === undefined ? doc.recurring : null;
  // The schedule's next part ("Part 2 of 3" or its label), for the Pay button.
  const nextIndex = doc.schedule?.findIndex((p) => p.left > 0) ?? -1;
  const nextPart = nextIndex >= 0 ? doc.schedule![nextIndex]!.label || `part ${nextIndex + 1} of ${doc.schedule!.length}` : null;
  const canRespond = doc.kind !== "invoice" && (doc.status === "sent" || doc.status === "viewed");
  return (
    <main data-light-page="" className="min-h-dvh bg-neutral-100 py-6 text-neutral-900 sm:py-10 print:bg-white print:py-0">
      <div className="mx-auto max-w-3xl space-y-4 px-4 sm:px-0 print:px-0">
        <div className="overflow-hidden rounded-2xl shadow-sm ring-1 ring-black/5 print:rounded-none print:shadow-none print:ring-0">
          <DocumentView doc={doc} />
        </div>
        {canRespond ? (
          <div className="rounded-2xl bg-white p-6 shadow-sm ring-1 ring-black/5 print:hidden">
            <RespondForm
              token={token}
              kind={doc.kind}
              requiresSignature={doc.requiresSignature}
              defaultName={doc.client.name ?? ""}
              pricing={{ lines: doc.lines, gstMode: doc.gstMode, sellerState: doc.seller.stateCode, placeOfSupply: doc.placeOfSupply, currency: doc.currency }}
            />
          </div>
        ) : null}
        {rec ? (
          <div className="rounded-2xl bg-white p-6 text-sm shadow-sm ring-1 ring-black/5 print:rounded-none print:shadow-none print:ring-0">
            <h2 className="mb-1 text-lg font-semibold">{rec.billing === "instalments" ? "Instalments" : "Subscription"}</h2>
            <p>
              {formatMoney(rec.amount, doc.currency)} {everyLabel(rec.interval, rec.intervalCount)}
              {rec.totalCount ? `, ${rec.totalCount} payments` : ", until cancelled"}
              {rec.oneTime > 0 ? `. The first payment is ${formatMoney(rec.firstAmount, doc.currency)}, with the one-time items.` : "."}
            </p>
            {doc.payOnline ? <p className="mt-1 text-neutral-600">It&apos;s charged automatically with Razorpay. You get a paid invoice by email after each payment.</p> : null}
          </div>
        ) : null}
        {doc.payOnline ? (
          <div className="rounded-2xl bg-white p-6 shadow-sm ring-1 ring-black/5 print:hidden">
            <h2 className="mb-3 text-lg font-semibold">Pay online</h2>
            <PayButton
              token={token}
              label={
                rec
                  ? `Start ${rec.billing === "instalments" ? "instalments" : "subscription"}: pay ${formatMoney(rec.firstAmount, doc.currency)}`
                  : doc.dueNow < doc.total
                    ? `Pay ${formatMoney(doc.dueNow, doc.currency)} now${nextPart ? ` (${nextPart})` : ""}`
                    : `Pay ${formatMoney(doc.total, doc.currency)} online`
              }
            />
          </div>
        ) : null}
        <div className="flex justify-end print:hidden">
          <PrintButton />
        </div>
      </div>
    </main>
  );
}
