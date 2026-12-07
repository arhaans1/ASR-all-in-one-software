import { amountInWords, formatMoney, stateName, type PublicDocument } from "@asr/core";
import { KIND_LABEL, PAYMENT_METHOD_LABEL, type PaymentMethod } from "@asr/core/document-math";
import { signaturePath, SIGNATURE_HEIGHT, SIGNATURE_WIDTH } from "@asr/core/form-signature";

const DATE = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: "Asia/Kolkata" });
const day = (d: string | null) => (d ? DATE.format(new Date(`${d}T12:00:00+05:30`)) : "");

export type ViewDocument = Omit<PublicDocument, "business" | "bank" | "fields" | "fieldValues"> & {
  fields?: PublicDocument["fields"];
  fieldValues?: PublicDocument["fieldValues"];
  business: string;
  bank: PublicDocument["bank"];
  paymentMethod?: string | null;
};

/** A client's answer as shown: a date written out, a ticked box as "Yes". */
function fieldText(type: string, v: string | boolean) {
  if (type === "checkbox") return v === true ? "Yes" : "No";
  if (type === "date" && typeof v === "string") return day(v);
  return String(v);
}

/** What a document is called at the top: a GST invoice is a "Tax invoice"; a non-GST one is just an "Invoice". */
function heading(d: ViewDocument) {
  if (d.kind === "invoice") return d.gstMode === "gst" ? "Tax invoice" : "Invoice";
  return KIND_LABEL[d.kind];
}

/**
 * A proposal, estimate, contract or invoice laid out for reading, printing or saving as PDF (docs/DOCUMENTS.md). Used on
 * the client's page and the team's preview.
 */
export function DocumentView({ doc: d }: { doc: ViewDocument }) {
  const money = (n: number) => formatMoney(n, d.currency);
  const gst = d.gstMode === "gst";
  const intra = d.igst === 0;
  const hasLines = d.lines.length > 0;
  const sig = signaturePath(d.signature);
  const seller = d.seller;
  const answered = (d.fields ?? []).filter((f) => d.fieldValues?.[f.id] !== undefined);
  return (
    <div className="mx-auto max-w-3xl bg-white p-6 text-[13px] text-[#0b0b10] sm:p-10 print:p-0">
      {d.status === "void" ? <p className="mb-4 rounded-md bg-[#fef3f2] px-3 py-2 font-semibold text-[#b42318]">This {d.kind} was cancelled.</p> : null}
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold">{heading(d)}</h1>
          {d.title ? <p className="mt-1 text-base">{d.title}</p> : null}
        </div>
        <div className="text-right">
          <p className="font-semibold">{d.number}</p>
          <p className="text-black/60">Date: {day(d.issueDate)}</p>
          {d.dueDate ? <p className="text-black/60">{d.kind === "invoice" ? "Due" : d.kind === "contract" ? "Starts" : "Valid until"}: {day(d.dueDate)}</p> : null}
          {!d.paidAt && d.amountPaid > 0 && d.status !== "void" ? <p className="mt-1 font-semibold text-[#b54708]">Part paid · {money(d.total - d.amountPaid)} due</p> : null}
          {d.paidAt ? <p className="mt-1 font-semibold text-[#067647]">Paid {DATE.format(new Date(d.paidAt))}{d.paymentMethod ? ` · ${PAYMENT_METHOD_LABEL[d.paymentMethod as PaymentMethod] ?? d.paymentMethod}` : ""}</p> : null}
        </div>
      </div>

      <div className="mb-6 grid gap-6 sm:grid-cols-2">
        <div>
          <p className="mb-1 text-xs font-semibold tracking-wide text-black/50 uppercase">From</p>
          <p className="font-semibold">{seller.legalName || seller.businessName || d.business}</p>
          {seller.legalName && seller.businessName && seller.businessName !== seller.legalName ? <p>{seller.businessName}</p> : null}
          {seller.address ? <p className="whitespace-pre-line">{seller.address}</p> : null}
          {gst && seller.gstin ? <p className="mt-1">GSTIN: {seller.gstin}</p> : null}
          {seller.stateCode ? <p>State: {stateName(seller.stateCode)} ({seller.stateCode})</p> : null}
        </div>
        <div>
          <p className="mb-1 text-xs font-semibold tracking-wide text-black/50 uppercase">{d.kind === "invoice" ? "Billed to" : "For"}</p>
          <p className="font-semibold">{d.client.companyName || d.client.name || "Client"}</p>
          {d.client.companyName && d.client.name ? <p>{d.client.name}</p> : null}
          {d.client.address ? <p className="whitespace-pre-line">{d.client.address}</p> : null}
          {d.client.email ? <p>{d.client.email}</p> : null}
          {d.client.phone ? <p>{d.client.phone}</p> : null}
          {d.client.gstin ? <p className="mt-1">GSTIN: {d.client.gstin}</p> : d.client.pan ? <p className="mt-1">PAN: {d.client.pan}</p> : null}
          {gst && d.placeOfSupply ? <p className="mt-1">Place of supply: {stateName(d.placeOfSupply)} ({d.placeOfSupply})</p> : null}
        </div>
      </div>

      {d.body ? <div className="mb-6 whitespace-pre-line leading-relaxed">{d.body}</div> : null}

      {hasLines ? (
        <>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="border-y border-black/15 text-xs text-black/60">
                  <th className="py-2 pr-2 font-medium">Item</th>
                  {gst ? <th className="px-2 py-2 font-medium">HSN/SAC</th> : null}
                  <th className="px-2 py-2 text-right font-medium">Qty</th>
                  <th className="px-2 py-2 text-right font-medium">Rate</th>
                  <th className="px-2 py-2 text-right font-medium">{gst ? "Taxable value" : "Amount"}</th>
                  {gst ? <th className="px-2 py-2 text-right font-medium">GST</th> : null}
                  {gst ? <th className="py-2 pl-2 text-right font-medium">Total</th> : null}
                </tr>
              </thead>
              <tbody>
                {d.lines.map((l, n) => (
                  <tr key={n} className={`border-b border-black/10 align-top${l.optional && !l.selected ? " text-black/50" : ""}`} data-optional-line={l.optional ? (l.selected ? "included" : "not-included") : undefined}>
                    <td className="py-2 pr-2">
                      {l.name}
                      {l.optional ? <span className="ml-1.5 rounded bg-black/5 px-1.5 py-0.5 text-[11px] font-medium text-black/60">Optional{l.selected ? "" : " · not included"}</span> : null}
                      {l.qtyEditable ? <span className="ml-1.5 rounded bg-black/5 px-1.5 py-0.5 text-[11px] font-medium text-black/60">You pick the quantity</span> : null}
                      {l.description ? <span className="block whitespace-pre-line text-xs text-black/60">{l.description}</span> : null}
                    </td>
                    {gst ? <td className="px-2 py-2">{l.hsnSac ?? "—"}</td> : null}
                    <td className="px-2 py-2 text-right">{l.qty}</td>
                    <td className="px-2 py-2 text-right">{money(l.unitPrice)}</td>
                    <td className="px-2 py-2 text-right">{money(l.amount)}</td>
                    {gst ? (
                      <td className="px-2 py-2 text-right">
                        {money(l.cgst + l.sgst + l.igst)}
                        <span className="block text-xs text-black/50">{l.rate}%</span>
                      </td>
                    ) : null}
                    {gst ? <td className="py-2 pl-2 text-right">{money(l.total)}</td> : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-4 ml-auto w-full max-w-xs space-y-1">
            <div className="flex justify-between"><span>{gst ? "Taxable value" : "Subtotal"}</span><span>{money(d.subtotal)}</span></div>
            {gst ? (
              intra ? (
                <>
                  <div className="flex justify-between"><span>CGST</span><span>{money(d.cgst)}</span></div>
                  <div className="flex justify-between"><span>SGST</span><span>{money(d.sgst)}</span></div>
                </>
              ) : (
                <div className="flex justify-between"><span>IGST</span><span>{money(d.igst)}</span></div>
              )
            ) : null}
            <div className="flex justify-between border-t border-black/15 pt-1 text-base font-semibold"><span>Total</span><span>{money(d.total)}</span></div>
          </div>
          {d.currency === "INR" ? <p className="mt-4 text-black/70">{amountInWords(d.total)}</p> : null}
          {!d.paidAt && d.amountPaid > 0 ? (
            <div className="mt-2 ml-auto w-full max-w-xs space-y-1">
              <div className="flex justify-between"><span>Paid so far</span><span>{money(d.amountPaid)}</span></div>
              <div className="flex justify-between font-semibold"><span>Balance due</span><span>{money(d.total - d.amountPaid)}</span></div>
            </div>
          ) : null}
        </>
      ) : null}

      {d.schedule && d.status !== "void" ? (
        <div className="mt-6" data-payment-schedule="">
          <p className="mb-1 text-xs font-semibold tracking-wide text-black/50 uppercase">Payment schedule</p>
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-y border-black/15 text-xs text-black/60">
                <th className="py-2 pr-2 font-medium">Part</th>
                <th className="px-2 py-2 font-medium">Due</th>
                <th className="px-2 py-2 text-right font-medium">Amount</th>
                <th className="py-2 pl-2 text-right font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {d.schedule.map((p, n) => (
                <tr key={n} className="border-b border-black/10">
                  <td className="py-2 pr-2">{p.label || `Part ${n + 1}`} <span className="text-black/50">({p.percent}%)</span></td>
                  <td className="px-2 py-2">{day(p.dueDate)}</td>
                  <td className="px-2 py-2 text-right">{money(p.amount)}</td>
                  <td className="py-2 pl-2 text-right">
                    {p.left === 0 ? <span className="text-[#067647]">Paid</span> : p.left < p.amount ? `${money(p.left)} left` : "Due"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {d.notes ? <div className="mt-6"><p className="mb-1 text-xs font-semibold tracking-wide text-black/50 uppercase">Notes</p><p className="whitespace-pre-line">{d.notes}</p></div> : null}
      {d.terms ? <div className="mt-6"><p className="mb-1 text-xs font-semibold tracking-wide text-black/50 uppercase">Terms</p><p className="whitespace-pre-line text-black/80">{d.terms}</p></div> : null}

      {d.bank && !d.paidAt && d.status !== "void" && hasLines ? (
        <div className="mt-6 rounded-lg border border-black/10 p-4">
          <p className="mb-2 text-xs font-semibold tracking-wide text-black/50 uppercase">Pay by bank transfer</p>
          <dl className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
            {d.bank.accountName ? <div><dt className="inline text-black/60">Account name: </dt><dd className="inline">{d.bank.accountName}</dd></div> : null}
            {d.bank.accountNumber ? <div><dt className="inline text-black/60">Account number: </dt><dd className="inline font-mono">{d.bank.accountNumber}</dd></div> : null}
            {d.bank.ifsc ? <div><dt className="inline text-black/60">IFSC: </dt><dd className="inline font-mono">{d.bank.ifsc}</dd></div> : null}
            {d.bank.bankName ? <div><dt className="inline text-black/60">Bank: </dt><dd className="inline">{[d.bank.bankName, d.bank.branch].filter(Boolean).join(", ")}</dd></div> : null}
            {d.bank.upiId ? <div><dt className="inline text-black/60">UPI: </dt><dd className="inline font-mono">{d.bank.upiId}</dd></div> : null}
          </dl>
          {d.bank.note ? <p className="mt-2 text-black/70">{d.bank.note}</p> : null}
        </div>
      ) : null}

      {answered.length ? (
        <div className="mt-6 rounded-lg border border-black/10 p-4" data-field-answers="">
          <p className="mb-2 text-xs font-semibold tracking-wide text-black/50 uppercase">Filled in by the client</p>
          <dl className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
            {answered.map((f) => (
              <div key={f.id}>
                <dt className="inline text-black/60">{f.label}: </dt>
                <dd className="inline">{fieldText(f.type, d.fieldValues![f.id]!)}</dd>
              </div>
            ))}
          </dl>
        </div>
      ) : null}

      {d.signing && (d.signing.clientSigned || d.signing.countersignedAt || d.signing.signers.some((x) => x.signedAt)) ? (
        <div className="mt-8 border-t border-black/10 pt-4" data-signatures="">
          <p className="text-xs font-semibold tracking-wide text-black/50 uppercase">
            {d.status === "signed" || d.status === "accepted" ? "Signed by everyone" : "Signatures so far"}
          </p>
          <div className="mt-2 grid gap-4 sm:grid-cols-2">
            {[
              ...(d.signing.clientSigned ? [{ key: "client", name: d.signerName, role: d.client.companyName || d.client.name || "Client", signature: d.signature, at: null as string | null }] : []),
              ...d.signing.signers.filter((x) => x.signedAt).map((x, i) => ({ key: `s${i}`, name: x.signerName, role: x.name, signature: x.signature, at: x.signedAt })),
              ...(d.signing.countersignedAt ? [{ key: "us", name: d.signing.countersignerName, role: d.business, signature: d.signing.countersignature, at: d.signing.countersignedAt }] : []),
            ].map((x) => {
              const path = signaturePath(x.signature);
              return (
                <div key={x.key}>
                  {path ? (
                    <svg viewBox={`0 0 ${SIGNATURE_WIDTH} ${SIGNATURE_HEIGHT}`} className="h-16 w-48" role="img" aria-label={`Signature of ${x.name ?? x.role}`}>
                      <path d={path} fill="none" stroke="#111827" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  ) : null}
                  <p>
                    {x.name}
                    {x.role && x.role !== x.name ? <span className="text-black/50"> · {x.role}</span> : null}
                  </p>
                  {x.at ? <p className="text-black/50">{DATE.format(new Date(x.at))}</p> : null}
                </div>
              );
            })}
          </div>
        </div>
      ) : d.respondedAt && (d.status === "accepted" || d.status === "signed") ? (
        <div className="mt-8 border-t border-black/10 pt-4">
          <p className="text-xs font-semibold tracking-wide text-black/50 uppercase">{d.status === "signed" ? "Signed" : "Accepted"}</p>
          {sig ? (
            <svg viewBox={`0 0 ${SIGNATURE_WIDTH} ${SIGNATURE_HEIGHT}`} className="mt-1 h-16 w-48" role="img" aria-label={`Signature of ${d.signerName ?? "the client"}`}>
              <path d={sig} fill="none" stroke="#111827" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          ) : null}
          <p>{d.signerName ? `${d.signerName} · ` : ""}{DATE.format(new Date(d.respondedAt))}</p>
        </div>
      ) : null}
      {d.status === "declined" ? (
        <p className="mt-8 border-t border-black/10 pt-4 text-[#b42318]">Declined{d.declineReason ? `: ${d.declineReason}` : ""}</p>
      ) : null}
      {d.kind === "invoice" && gst ? <p className="mt-6 text-xs text-black/50">This is a computer-generated invoice and needs no signature. Tax payable on reverse charge: No.</p> : null}
    </div>
  );
}
