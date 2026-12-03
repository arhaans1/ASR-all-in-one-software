import { amountInWords, formatMoney, stateName, type CreditNote, type Invoice } from "@asr/core";
import { PrintButton } from "./print-button";

const DATE = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: "Asia/Kolkata" });

/**
 * A GST tax invoice, laid out for printing or saving as PDF (the browser's print dialog). With
 * `note`, the same layout as a credit note for a refund, naming the invoice it adjusts.
 */
export function InvoiceView({ invoice: i, note }: { invoice: Invoice; note?: Pick<CreditNote, "invoiceNumber" | "invoiceDate" | "reason" | "cancelledAt"> }) {
  const money = (n: number) => formatMoney(n, i.currency);
  const intra = i.igst === 0;
  return (
    <div className="mx-auto max-w-3xl bg-white p-6 text-[13px] text-[#0b0b10] sm:p-10 print:p-0">
      <div className="mb-6 flex items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold">{note ? "Credit note" : "Tax invoice"}</h1>
          <p className="mt-1 text-black/60">Original for recipient</p>
          {note?.cancelledAt ? <p className="mt-1 font-semibold text-[#b42318]">Cancelled on {DATE.format(note.cancelledAt)}: the refund didn&apos;t go through</p> : null}
        </div>
        <div className="text-right">
          <p className="font-semibold">{i.number}</p>
          <p className="text-black/60">Date: {DATE.format(i.issuedAt)}</p>
          {note ? (
            <p className="mt-1 text-black/60">
              Against invoice {note.invoiceNumber}
              <span className="block">dated {DATE.format(note.invoiceDate)}</span>
            </p>
          ) : null}
        </div>
      </div>
      <div className="mb-6 grid gap-6 sm:grid-cols-2">
        <div>
          <p className="mb-1 text-xs font-semibold tracking-wide text-black/50 uppercase">From</p>
          <p className="font-semibold">{i.seller.legalName}</p>
          {i.seller.businessName && i.seller.businessName !== i.seller.legalName ? <p>{i.seller.businessName}</p> : null}
          <p className="whitespace-pre-line">{i.seller.address}</p>
          <p className="mt-1">GSTIN: {i.seller.gstin}</p>
          <p>State: {stateName(i.seller.stateCode)} ({i.seller.stateCode})</p>
        </div>
        <div>
          <p className="mb-1 text-xs font-semibold tracking-wide text-black/50 uppercase">Billed to</p>
          <p className="font-semibold">{i.buyer.name || "Customer"}</p>
          {i.buyer.address ? <p className="whitespace-pre-line">{i.buyer.address}</p> : null}
          {i.buyer.email ? <p>{i.buyer.email}</p> : null}
          {i.buyer.phone ? <p>{i.buyer.phone}</p> : null}
          {i.buyer.gstin ? <p className="mt-1">GSTIN: {i.buyer.gstin}</p> : null}
          <p className="mt-1">Place of supply: {stateName(i.placeOfSupply)} ({i.placeOfSupply})</p>
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="border-y border-black/15 text-xs text-black/60">
              <th className="py-2 pr-2 font-medium">Item</th>
              <th className="px-2 py-2 font-medium">HSN/SAC</th>
              <th className="px-2 py-2 text-right font-medium">Taxable value</th>
              {intra ? (
                <>
                  <th className="px-2 py-2 text-right font-medium">CGST</th>
                  <th className="px-2 py-2 text-right font-medium">SGST</th>
                </>
              ) : (
                <th className="px-2 py-2 text-right font-medium">IGST</th>
              )}
              <th className="py-2 pl-2 text-right font-medium">Total</th>
            </tr>
          </thead>
          <tbody>
            {i.lines.map((l, n) => (
              <tr key={n} className="border-b border-black/10 align-top">
                <td className="py-2 pr-2">{l.name}</td>
                <td className="px-2 py-2">{l.hsnSac ?? "—"}</td>
                <td className="px-2 py-2 text-right">{money(l.taxable)}</td>
                {intra ? (
                  <>
                    <td className="px-2 py-2 text-right">{money(l.cgst)}<span className="block text-xs text-black/50">{l.rate / 2}%</span></td>
                    <td className="px-2 py-2 text-right">{money(l.sgst)}<span className="block text-xs text-black/50">{l.rate / 2}%</span></td>
                  </>
                ) : (
                  <td className="px-2 py-2 text-right">{money(l.igst)}<span className="block text-xs text-black/50">{l.rate}%</span></td>
                )}
                <td className="py-2 pl-2 text-right">{money(l.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-4 ml-auto w-full max-w-xs space-y-1">
        <div className="flex justify-between"><span>Taxable value</span><span>{money(i.taxable)}</span></div>
        {intra ? (
          <>
            <div className="flex justify-between"><span>CGST</span><span>{money(i.cgst)}</span></div>
            <div className="flex justify-between"><span>SGST</span><span>{money(i.sgst)}</span></div>
          </>
        ) : (
          <div className="flex justify-between"><span>IGST</span><span>{money(i.igst)}</span></div>
        )}
        <div className="flex justify-between border-t border-black/15 pt-1 text-base font-semibold"><span>Total</span><span>{money(i.total)}</span></div>
      </div>
      <p className="mt-4 text-black/70">{amountInWords(i.total)}</p>
      {note?.reason ? <p className="mt-2 text-black/70">Reason: {note.reason}</p> : null}
      <p className="mt-6 text-xs text-black/50">
        {note
          ? "Refund of an online payment. This is a computer-generated credit note and needs no signature."
          : "Paid online. This is a computer-generated invoice and needs no signature. Tax payable on reverse charge: No."}
      </p>
      <div className="mt-6 print:hidden">
        <PrintButton />
      </div>
    </div>
  );
}
