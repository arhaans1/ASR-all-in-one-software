import { documentPalette, formatMoney, getPublicDocument, getSignerDocument, type PublicDocument } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { everyLabel } from "@asr/core/document-math";
import { DocumentView } from "@/components/billing-doc/document-view";
import { DownloadPdfLink } from "@/components/billing-doc/download-pdf";
import { PrintButton } from "@/components/invoice/print-button";
import { PayButton } from "./pay-button";
import { RespondForm } from "./respond-form";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: { absolute: "Document" }, robots: { index: false, follow: false } };

/**
 * The client's copy of a proposal, estimate, contract or invoice (docs/DOCUMENTS.md), from the signed link the team
 * sent. They accept, sign or decline it here, and pay (online when the team turned on a payment link, or by bank transfer).
 */
export default async function DocumentPage({ params }: { params: Promise<{ token: string }> }) {
  const token = decodeURIComponent((await params).token);
  // Another signer's own link ("s.<id>.<signature>"): the same document, signed on their own line.
  if (token.startsWith("s.")) return <SignerPage token={token} />;
  const doc = await withService(getDatabase(), (tx) => getPublicDocument(tx, token));
  if (!doc) notFound();
  const look = documentPalette(doc.accentColor, doc.style);
  const rec = doc.recurring && doc.recurring.error === undefined ? doc.recurring : null;
  // The schedule's next part ("Part 2 of 3" or its label), for the Pay button.
  const nextIndex = doc.schedule?.findIndex((p) => p.left > 0) ?? -1;
  const nextPart = nextIndex >= 0 ? doc.schedule![nextIndex]!.label || `part ${nextIndex + 1} of ${doc.schedule!.length}` : null;
  const out = doc.kind !== "invoice" && (doc.status === "sent" || doc.status === "viewed");
  // With more signers, the client signs once and the document waits for the others.
  const canRespond = out && !doc.signing?.clientSigned;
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
              fields={doc.fields ?? []}
            />
          </div>
        ) : null}
        {out && doc.signing?.clientSigned ? (
          <div className="rounded-2xl bg-white p-6 shadow-sm ring-1 ring-black/5 print:hidden" role="status">
            <h2 className="text-lg font-semibold">You&apos;ve signed. Thank you!</h2>
            <p className="mt-1 text-sm text-neutral-600">It&apos;s complete once {waitingFor(doc).join(", ")} {waitingFor(doc).length === 1 ? "has" : "have"} signed too.</p>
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
              colors={{ background: look.accent, color: look.onAccent }}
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
        <div className="flex justify-end gap-2 print:hidden">
          <DownloadPdfLink href={`/doc/${encodeURIComponent(token)}/pdf`} />
          <PrintButton />
        </div>
      </div>
    </main>
  );
}

/** Who still has to sign a document that's out with several signers. */
function waitingFor(doc: PublicDocument) {
  const s = doc.signing;
  if (!s) return [];
  return [...s.signers.filter((x) => !x.signedAt).map((x) => x.name), ...(s.countersign && !s.countersignedAt ? [doc.business] : [])];
}

/** Everyone who still has to sign, the client included. */
const stillToSign = (doc: PublicDocument) => [...(doc.signing?.clientSigned ? [] : [doc.client.name || "the client"]), ...waitingFor(doc)];

async function SignerPage({ token }: { token: string }) {
  const page = await withService(getDatabase(), (tx) => getSignerDocument(tx, token));
  if (!page) notFound();
  const { doc, signer } = page;
  return (
    <main data-light-page="" className="min-h-dvh bg-neutral-100 py-6 text-neutral-900 sm:py-10 print:bg-white print:py-0">
      <div className="mx-auto max-w-3xl space-y-4 px-4 sm:px-0 print:px-0">
        <div className="overflow-hidden rounded-2xl shadow-sm ring-1 ring-black/5 print:rounded-none print:shadow-none print:ring-0">
          <DocumentView doc={doc} />
        </div>
        <div className="rounded-2xl bg-white p-6 shadow-sm ring-1 ring-black/5 print:hidden">
          {signer.signedAt ? (
            <div role="status">
              <h2 className="text-lg font-semibold">You&apos;ve signed. Thank you!</h2>
              <p className="mt-1 text-sm text-neutral-600">{doc.status === "signed" || doc.status === "accepted" ? "Everyone has signed." : `It's complete once ${stillToSign(doc).join(", ")} ${stillToSign(doc).length === 1 ? "has" : "have"} signed too.`}</p>
            </div>
          ) : signer.waitingForClient && signer.canSign ? (
            <div role="status">
              <h2 className="text-lg font-semibold">Not ready to sign yet</h2>
              <p className="mt-1 text-sm text-neutral-600">{doc.client.name || "The client"} picks their items first. Open this link again once they have.</p>
            </div>
          ) : signer.canSign ? (
            <RespondForm token={token} kind={doc.kind} requiresSignature defaultName={signer.name} signer />
          ) : (
            <p className="text-sm text-neutral-600">{doc.status === "declined" ? "This document was declined, so it can't be signed now." : "This document can't be signed now."}</p>
          )}
        </div>
        <div className="flex justify-end gap-2 print:hidden">
          <DownloadPdfLink href={`/doc/${encodeURIComponent(token)}/pdf`} />
          <PrintButton />
        </div>
      </div>
    </main>
  );
}
