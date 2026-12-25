import { amountInWords, defaultDocumentStyle, documentHeading, documentPalette, documentSignatures, dueLabel, editorialOpening, formatMoney, imageUrl, longDate, stateName, type PublicDocument } from "@asr/core";
import { PAYMENT_METHOD_LABEL, type PaymentMethod } from "@asr/core/document-math";
import { signaturePath, SIGNATURE_HEIGHT, SIGNATURE_WIDTH } from "@asr/core/form-signature";
import localFont from "next/font/local";
import type { CSSProperties, ReactNode } from "react";
import { DocText } from "./document-blocks";
import css from "./document-view.module.css";

// The editorial style's fonts, the same as the PDF's (document-fonts.generated.ts in core). Not preloaded: only a
// document in that style asks for them.
const display = localFont({
  src: [
    { path: "./fonts/Poppins-Regular.woff2", weight: "400" },
    { path: "./fonts/Poppins-Medium.woff2", weight: "500" },
    { path: "./fonts/Poppins-Bold.woff2", weight: "700" },
  ],
  variable: "--doc-display-font",
  preload: false,
});
const body = localFont({
  src: [
    { path: "./fonts/FiraSans-Regular.woff2", weight: "400" },
    { path: "./fonts/FiraSans-Italic.woff2", weight: "400", style: "italic" },
    { path: "./fonts/FiraSans-SemiBold.woff2", weight: "600" },
    { path: "./fonts/FiraSans-SemiBoldItalic.woff2", weight: "600", style: "italic" },
  ],
  variable: "--doc-body-font",
  preload: false,
});

const DATE = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: "Asia/Kolkata" });
const day = (d: string | null) => (d ? DATE.format(new Date(`${d}T12:00:00+05:30`)) : "");

export type ViewDocument = Omit<PublicDocument, "business" | "bank" | "fields" | "fieldValues"> & {
  fields?: PublicDocument["fields"];
  fieldValues?: PublicDocument["fieldValues"];
  business: string;
  accentColor?: PublicDocument["accentColor"];
  bank: PublicDocument["bank"];
  paymentMethod?: string | null;
};

/** A client's answer as shown: a date written out, a ticked box as "Yes". */
function fieldText(type: string, v: string | boolean) {
  if (type === "checkbox") return v === true ? "Yes" : "No";
  if (type === "date" && typeof v === "string") return day(v);
  return String(v);
}

const CARD = "rounded-xl border border-[var(--doc-line)] p-4 break-inside-avoid sm:p-5";
const LABEL = "text-[11px] font-semibold tracking-wider text-[var(--doc-label)] uppercase";
const NUM = "text-right whitespace-nowrap tabular-nums";
/** Columns a phone has no room for: quantity, price and GST are under the item's name there. */
const WIDE = "max-sm:hidden print:table-cell";
const HEAD = "bg-[var(--doc-tint)] text-xs text-[var(--doc-ink)]";

function Section({ title, className = "mt-9", children, ...rest }: { title: string; className?: string; children: ReactNode } & Record<`data-${string}`, string>) {
  return (
    <section className={className} {...rest}>
      <h2 className={`${css.heading} mb-3 border-b border-[var(--doc-line)] pb-1.5 text-base font-semibold text-[var(--doc-ink)] [break-after:avoid]`}>{title}</h2>
      {children}
    </section>
  );
}

function Fact({ label, children, mono }: { label: string; children: ReactNode; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-black/55">{label}</dt>
      <dd className={`font-medium [overflow-wrap:anywhere]${mono ? " font-mono text-[13px]" : ""}`}>{children}</dd>
    </div>
  );
}

const Row = ({ label, children, className = "text-black/65" }: { label: string; children: ReactNode; className?: string }) => (
  <div className={`flex justify-between gap-4 px-4 py-1.5 tabular-nums ${className}`}>
    <span>{label}</span>
    <span className="whitespace-nowrap">{children}</span>
  </div>
);

/**
 * A proposal, estimate, contract or invoice laid out for reading, printing or saving as PDF (docs/DOCUMENTS.md "How
 * documents look"). Used on the client's page and the team's preview; document-pdf.ts in core draws the same.
 */
export function DocumentView({ doc: d }: { doc: ViewDocument }) {
  const money = (n: number) => formatMoney(n, d.currency);
  const gst = d.gstMode === "gst";
  const intra = d.igst === 0;
  const hasLines = d.lines.length > 0;
  const live = d.status !== "void";
  const seller = d.seller;
  const logo = imageUrl(seller.logoUrl);
  const signatures = documentSignatures(d);
  const answered = (d.fields ?? []).filter((f) => d.fieldValues?.[f.id] !== undefined);
  const style = d.style ?? defaultDocumentStyle(d.kind);
  const editorial = style === "editorial";
  const c = documentPalette(d.accentColor, style);
  const opening = editorialOpening(d);
  const heading = documentHeading(d);
  const colors = { "--doc-accent": c.accent, "--doc-on-accent": c.onAccent, "--doc-ink": c.ink, "--doc-label": c.label, "--doc-tint": c.tint, "--doc-line": c.line, "--doc-figure": c.figure, "--doc-stone": c.stone, "--doc-stone-line": c.stoneLine, "--doc-soft": c.soft, "--doc-dark": c.dark, "--doc-on-dark": c.onDark, "--doc-muted": c.muted } as CSSProperties;
  const paidLine = !d.paidAt && d.amountPaid > 0 && live ? (
    <p className="mt-2 font-semibold text-[#b54708]">Part paid · {money(d.total - d.amountPaid)} due</p>
  ) : d.paidAt ? (
    <p className="mt-2 font-semibold text-[#067647]">Paid {DATE.format(new Date(d.paidAt))}{d.paymentMethod ? ` · ${PAYMENT_METHOD_LABEL[d.paymentMethod as PaymentMethod] ?? d.paymentMethod}` : ""}</p>
  ) : null;

  const long = opening.title.length;
  const openingHeader = (
    <>
      <header className="mb-8 flex items-center justify-between gap-5" data-document-meta="">
        <div className="flex min-w-0 items-center gap-4 sm:gap-6">
          {logo ? (
            // eslint-disable-next-line @next/next/no-img-element -- the business's own logo, at its stored address
            <img src={logo} alt={`${seller.businessName || d.business} logo`} className="max-h-14 max-w-28 shrink-0 object-contain object-left sm:max-h-18 sm:max-w-44" data-document-logo="" />
          ) : null}
          <div className="min-w-0">
            <p className={`${css.display} text-base leading-snug font-bold text-[var(--doc-ink)] [overflow-wrap:anywhere] sm:text-xl`}>{opening.business}</p>
            {d.headerLocation ? <p className="mt-0.5 text-[13px] text-[var(--doc-muted)]" data-document-city="">{d.headerLocation}</p> : null}
          </div>
        </div>
        <div className="shrink-0 text-right">
          <p className="text-xs font-semibold text-[var(--doc-muted)] uppercase">{opening.heading}</p>
          <p className="mt-0.5 text-[var(--doc-ink)] sm:text-[15px]">{longDate(d.issueDate)}</p>
          <p className="mt-0.5 text-xs text-[var(--doc-muted)]"><span className="whitespace-nowrap">{d.number}</span>{d.dueDate ? <span className="max-sm:block sm:before:mx-1.5 sm:before:content-['·']">{dueLabel(d.kind)} {day(d.dueDate)}</span> : null}</p>
          {paidLine}
        </div>
      </header>
      <div className="mb-7">
        <h1 className={`${css.display} ${long > 90 ? "text-2xl" : long > 45 ? "text-[1.75rem] sm:text-3xl" : "text-[2rem] sm:text-[2.6rem]"} leading-[1.15] font-bold tracking-tight text-balance text-[var(--doc-ink)] [overflow-wrap:anywhere]`}>{opening.title}</h1>
        {opening.subtitle.length ? (
          <p className={`${css.display} mt-1 text-xl leading-snug text-[var(--doc-ink)] sm:text-2xl`} data-document-subtitle="">
            {opening.subtitle.map((r, n) => <span key={n} className={r.accent ? "text-[var(--doc-figure)]" : undefined}>{r.text}</span>)}
          </p>
        ) : null}
      </div>
      {opening.meta.length ? <DocText text={[":::meta", ...opening.meta.map((r) => `${r.label}: ${r.value.replace(/\s*\n\s*/g, ", ")}`), ":::"].join("\n")} className="mb-9 text-[15px]" /> : null}
    </>
  );
  const classicHeader = (
      <header className="mb-8 flex flex-col justify-between gap-6 sm:flex-row print:flex-row">
        <div className="min-w-0">
          {logo ? (
            // eslint-disable-next-line @next/next/no-img-element -- the business's own logo, at its stored address
            <img src={logo} alt={`${seller.businessName || d.business} logo`} className="mb-5 max-h-16 max-w-[200px] object-contain object-left" data-document-logo="" />
          ) : (
            <p className="mb-4 text-lg font-bold">{seller.businessName || seller.legalName || d.business}</p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="rounded-full bg-[var(--doc-accent)] px-3.5 py-1 text-[13px] font-semibold text-[var(--doc-on-accent)]">{heading}</h1>
            {d.paidAt && live ? <span className="rounded-full bg-[#ecfdf3] px-3 py-1 text-[13px] font-semibold text-[#067647]">Paid</span> : null}
          </div>
          {d.title ? <p className="mt-3 text-2xl leading-tight font-bold tracking-tight text-balance">{d.title}</p> : null}
          {opening.subtitle.length ? <p className="mt-1 text-base text-black/65" data-document-subtitle="">{opening.subtitle.map((r, n) => <span key={n} className={r.accent ? "text-[var(--doc-ink)]" : undefined}>{r.text}</span>)}</p> : null}
        </div>
        <div className="shrink-0 sm:text-right print:text-right" data-document-meta="">
          <p className="text-xs text-black/55">{heading} no.</p>
          <p className="mb-2 text-lg font-bold">{d.number}</p>
          <dl className="inline-grid grid-cols-[auto_auto] gap-x-4 gap-y-1 text-[13px]">
            <dt className="text-black/55">Issue date</dt>
            <dd className="font-medium sm:text-right print:text-right">{day(d.issueDate)}</dd>
            {d.dueDate ? (
              <>
                <dt className="text-black/55">{dueLabel(d.kind)}</dt>
                <dd className="font-medium sm:text-right print:text-right">{day(d.dueDate)}</dd>
              </>
            ) : null}
          </dl>
          {paidLine}
        </div>
      </header>
  );
  const parties = (
    <div className="grid gap-3 leading-relaxed sm:grid-cols-2 print:grid-cols-2">
      <div className={`${CARD} bg-[var(--doc-tint)]`}>
        <p className={`mb-1.5 ${LABEL}`}>From</p>
        <p className="text-[15px] font-semibold">{seller.legalName || seller.businessName || d.business}</p>
        {seller.legalName && seller.businessName && seller.businessName !== seller.legalName ? <p>{seller.businessName}</p> : null}
        {seller.address ? <p className="whitespace-pre-line">{seller.address}</p> : null}
        {gst && seller.gstin ? <p>GSTIN: {seller.gstin}</p> : null}
        {seller.stateCode ? <p>State: {stateName(seller.stateCode)} ({seller.stateCode})</p> : null}
      </div>
      <div className={`${CARD} bg-[var(--doc-tint)]`}>
        <p className={`mb-1.5 ${LABEL}`}>{d.kind === "invoice" ? "Billed to" : "For"}</p>
        <p className="text-[15px] font-semibold">{d.client.companyName || d.client.name || "Client"}</p>
        {d.client.companyName && d.client.name ? <p>{d.client.name}</p> : null}
        {d.client.address ? <p className="whitespace-pre-line">{d.client.address}</p> : null}
        {d.client.email ? <p className="[overflow-wrap:anywhere]">{d.client.email}</p> : null}
        {d.client.phone ? <p>{d.client.phone}</p> : null}
        {d.client.gstin ? <p>GSTIN: {d.client.gstin}</p> : d.client.pan ? <p>PAN: {d.client.pan}</p> : null}
        {gst && d.placeOfSupply ? <p>Place of supply: {stateName(d.placeOfSupply)} ({d.placeOfSupply})</p> : null}
      </div>
    </div>
  );

  const table = (
    <div className="overflow-x-auto print:overflow-visible">
      <table className="w-full border-collapse text-left text-[13px] sm:text-sm">
        <thead>
          <tr className={HEAD}>
            <th className="rounded-l-md py-2.5 pr-2 pl-3 font-semibold">Item</th>
            {gst ? <th className={`px-2 py-2.5 font-semibold whitespace-nowrap ${WIDE}`}>HSN/SAC</th> : null}
            <th className={`px-2 py-2.5 text-right font-semibold ${WIDE}`}>Qty</th>
            <th className={`px-2 py-2.5 text-right font-semibold ${WIDE}`}>Rate</th>
            <th className={`px-2 py-2.5 text-right font-semibold whitespace-nowrap${gst ? ` ${WIDE}` : " rounded-r-md pr-3"}`}>{gst ? "Taxable value" : "Amount"}</th>
            {gst ? <th className={`px-2 py-2.5 text-right font-semibold ${WIDE}`}>GST</th> : null}
            {gst ? <th className="rounded-r-md py-2.5 pr-3 pl-2 text-right font-semibold">Total</th> : null}
          </tr>
        </thead>
        <tbody>
          {d.lines.map((l, n) => (
            <tr key={n} className={`border-b border-black/10 align-top break-inside-avoid${l.optional && !l.selected ? " text-black/50" : ""}`} data-optional-line={l.optional ? (l.selected ? "included" : "not-included") : undefined}>
              <td className="min-w-40 py-3 pr-2 pl-3">
                <span className="font-medium">{l.name}</span>
                {l.optional ? <span className="ml-1.5 rounded bg-black/5 px-1.5 py-0.5 text-[11px] font-medium text-black/60">Optional{l.selected ? "" : " · not included"}</span> : null}
                {l.qtyEditable ? <span className="ml-1.5 rounded bg-black/5 px-1.5 py-0.5 text-[11px] font-medium text-black/60">You pick the quantity</span> : null}
                <span className="mt-0.5 block text-[13px] text-black/60 sm:hidden print:hidden">
                  {l.qty} × {money(l.unitPrice)}
                  {gst ? ` + ${l.rate}% GST` : ""}
                </span>
                {l.description ? <span className="mt-0.5 block text-[13px] leading-relaxed whitespace-pre-line text-black/60">{l.description}</span> : null}
              </td>
              {gst ? <td className={`px-2 py-3 ${WIDE}`}>{l.hsnSac ?? "—"}</td> : null}
              <td className={`px-2 py-3 ${NUM} ${WIDE}`}>{l.qty}</td>
              <td className={`px-2 py-3 ${NUM} ${WIDE}`}>{money(l.unitPrice)}</td>
              <td className={`px-2 py-3 ${NUM}${gst ? ` ${WIDE}` : " pr-3 font-medium"}`}>{money(l.amount)}</td>
              {gst ? (
                <td className={`px-2 py-3 ${NUM} ${WIDE}`}>
                  {money(l.cgst + l.sgst + l.igst)}
                  <span className="block text-xs text-black/50">{l.rate}%</span>
                </td>
              ) : null}
              {gst ? <td className={`py-3 pr-3 pl-2 font-medium ${NUM}`}>{money(l.total)}</td> : null}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  return (
    <article className={`mx-auto max-w-3xl bg-white text-sm [print-color-adjust:exact] ${editorial ? `${css.editorial} ${display.variable} ${body.variable}` : "text-[#1f2430]"}`} style={colors} data-document="" data-document-style={style}>
      {editorial ? null : <div className="h-1.5 bg-[var(--doc-accent)]" />}
      <div className={`p-5 ${editorial ? "sm:p-14" : "sm:p-10"} print:px-0 print:pt-6 print:pb-0`}>
        {!live ? <p className="mb-6 rounded-lg bg-[#fef3f2] px-4 py-2.5 font-semibold text-[#b42318]">This {d.kind} was cancelled.</p> : null}
        {editorial ? openingHeader : classicHeader}

        {!editorial || opening.parties === "top" ? parties : null}

        {d.body ? <DocText text={d.body} lead={editorial && d.kind === "proposal"} className={`text-[15px] leading-7${editorial && opening.parties !== "top" ? "" : " mt-9"}`} /> : null}

        {editorial && opening.parties === "end" ? <div className="mt-10">{parties}</div> : null}

        {hasLines ? (
          <>
            {d.kind === "invoice" ? <div className="mt-9">{table}</div> : <Section title="Investment">{table}</Section>}
            <div className="mt-5 flex flex-col-reverse justify-between gap-5 break-inside-avoid sm:flex-row print:flex-row">
              <div className="max-w-xs">
                {d.currency === "INR" ? (
                  <>
                    <p className={LABEL}>Amount in words</p>
                    <p className="mt-1 text-black/70">{amountInWords(d.total)}</p>
                  </>
                ) : null}
              </div>
              <div className="w-full shrink-0 overflow-hidden rounded-xl border border-[var(--doc-line)] pt-1.5 sm:w-72 print:w-72" data-document-totals="">
                <Row label={gst ? "Taxable value" : "Subtotal"}>{money(d.subtotal)}</Row>
                {gst ? (
                  intra ? (
                    <>
                      <Row label="CGST">{money(d.cgst)}</Row>
                      <Row label="SGST">{money(d.sgst)}</Row>
                    </>
                  ) : (
                    <Row label="IGST">{money(d.igst)}</Row>
                  )
                ) : null}
                <Row label="Total" className={`mt-1.5 ${editorial ? "bg-[var(--doc-soft)]" : "bg-[var(--doc-tint)]"} !py-3 text-lg font-bold text-[var(--doc-ink)]`}>{money(d.total)}</Row>
                {!live ? null : d.paidAt ? (
                  <Row label="Paid" className="bg-[#ecfdf3] !py-2.5 font-semibold text-[#067647]">{money(d.amountPaid)}</Row>
                ) : d.amountPaid > 0 ? (
                  <>
                    <Row label="Paid so far" className="!py-2 text-[#067647]">{money(d.amountPaid)}</Row>
                    <Row label="Balance due" className="bg-[#fffaeb] !py-2.5 font-semibold text-[#b54708]">{money(d.total - d.amountPaid)}</Row>
                  </>
                ) : null}
              </div>
            </div>
          </>
        ) : null}

        {d.schedule && live ? (
          <Section title="Payment schedule" data-payment-schedule="">
            <table className="w-full border-collapse text-left text-[13px] sm:text-sm">
              <thead>
                <tr className={HEAD}>
                  <th className="rounded-l-md py-2.5 pr-2 pl-3 font-semibold">Part</th>
                  <th className="px-2 py-2.5 font-semibold">Due</th>
                  <th className="px-2 py-2.5 text-right font-semibold">Amount</th>
                  <th className="rounded-r-md py-2.5 pr-3 pl-2 text-right font-semibold">Status</th>
                </tr>
              </thead>
              <tbody>
                {d.schedule.map((p, n) => (
                  <tr key={n} className="border-b border-black/10 break-inside-avoid">
                    <td className="py-2.5 pr-2 pl-3">{p.label || `Part ${n + 1}`} <span className="text-black/50">({p.percent}%)</span></td>
                    <td className="px-2 py-2.5">{day(p.dueDate)}</td>
                    <td className={`px-2 py-2.5 ${NUM}`}>{money(p.amount)}</td>
                    <td className="py-2.5 pr-3 pl-2 text-right tabular-nums">
                      {p.left === 0 ? <span className="font-medium text-[#067647]">Paid</span> : p.left < p.amount ? `${money(p.left)} left` : "Due"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Section>
        ) : null}

        {d.bank && !d.paidAt && live && hasLines ? (
          <div className={`mt-9 ${CARD}`} data-document-bank="">
            <p className={`mb-3 ${LABEL}`}>Pay by bank transfer or UPI</p>
            <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3 print:grid-cols-3">
              {d.bank.bankName ? <Fact label="Bank name">{d.bank.bankName}</Fact> : null}
              {d.bank.accountName ? <Fact label="Account name">{d.bank.accountName}</Fact> : null}
              {d.bank.accountNumber ? <Fact label="Account number" mono>{d.bank.accountNumber}</Fact> : null}
              {d.bank.ifsc ? <Fact label="IFSC" mono>{d.bank.ifsc}</Fact> : null}
              {d.bank.branch ? <Fact label="Branch">{d.bank.branch}</Fact> : null}
              {d.bank.upiId ? <Fact label="UPI ID" mono>{d.bank.upiId}</Fact> : null}
            </dl>
            {d.bank.note ? <p className="mt-3 border-t border-black/10 pt-3 whitespace-pre-line text-black/70">{d.bank.note}</p> : null}
          </div>
        ) : null}

        {d.notes?.trim() ? <Section title="Notes"><DocText text={d.notes} className="leading-relaxed" /></Section> : null}
        {d.terms?.trim() ? <Section title="Terms"><DocText text={d.terms} className="leading-relaxed text-black/80" /></Section> : null}

        {answered.length ? (
          <Section title="Filled in by the client" data-field-answers="">
            <dl className="grid gap-x-6 gap-y-1.5 sm:grid-cols-2 print:grid-cols-2">
              {answered.map((f) => (
                <div key={f.id}>
                  <dt className="inline text-black/60">{f.label}: </dt>
                  <dd className="inline font-medium">{fieldText(f.type, d.fieldValues![f.id]!)}</dd>
                </div>
              ))}
            </dl>
          </Section>
        ) : null}

        {signatures ? (
          <Section title={signatures.title} className="mt-10 break-inside-avoid" data-signatures="">
            <div className="grid gap-3 sm:grid-cols-2 print:grid-cols-2">
              {signatures.blocks.map((x) => {
                const path = signaturePath(x.signature);
                const saved = imageUrl(x.signature);
                const by = x.name ?? x.role ?? "the client";
                const marked = Boolean(path || saved || x.stampUrl);
                return (
                  <div key={x.key} className={`${CARD} flex flex-col`} data-signature-block={x.key}>
                    <p className={LABEL}>{x.label}</p>
                    <div className={`mt-2 mb-2.5 flex min-h-16 flex-1 sm:min-h-24 items-end gap-3 border-b pb-1.5 ${marked ? "border-black/30" : "border-dashed border-black/25"}`}>
                      {path ? (
                        <svg viewBox={`0 0 ${SIGNATURE_WIDTH} ${SIGNATURE_HEIGHT}`} className="h-16 w-48 max-w-full" role="img" aria-label={`Signature of ${by}`}>
                          <path d={path} fill="none" stroke="#111827" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                      ) : null}
                      {/* eslint-disable-next-line @next/next/no-img-element -- the saved signature, at its stored address */}
                      {saved ? <img src={saved} alt={`Signature of ${by}`} className="max-h-16 max-w-[55%] object-contain" /> : null}
                      {/* eslint-disable-next-line @next/next/no-img-element -- the saved stamp, at its stored address */}
                      {x.stampUrl ? <img src={x.stampUrl} alt="Company stamp" className="max-h-24 max-w-[40%] object-contain" /> : null}
                    </div>
                    {x.name ? <p className="font-semibold">{x.name}</p> : x.waiting ? <p className="text-black/50">{x.waiting}</p> : null}
                    {x.role && x.role !== x.name ? <p className="text-[13px] text-black/60">{x.role}</p> : null}
                    {x.at ? <p className="text-[13px] text-black/60">Date: {DATE.format(new Date(x.at))}</p> : null}
                  </div>
                );
              })}
            </div>
          </Section>
        ) : null}
        {d.status === "declined" ? (
          <p className="mt-8 rounded-lg bg-[#fef3f2] px-4 py-2.5 font-medium text-[#b42318]">Declined{d.declineReason ? `: ${d.declineReason}` : ""}</p>
        ) : null}
        {d.kind === "invoice" && gst ? <p className="mt-8 border-t border-black/10 pt-4 text-xs text-black/55">This is a computer-generated invoice and needs no signature. Tax payable on reverse charge: No.</p> : null}
      </div>
    </article>
  );
}
