import type { MessageAttachment, UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import sharp from "sharp";
import { ATTACHMENT_MAX_BYTES, newAttachmentPath, safeFileName, serverStorageConfigured, uploadAttachmentAsServer } from "./attachments";
import { deliverMessage, type QueuedMessage } from "./conversations";
import { renderPdf } from "./doc-export";
import { documentHeading, documentPalette, documentSignatures, dueLabel, imageUrl } from "./document-look";
import { KIND_LABEL, PAYMENT_METHOD_LABEL, type PaymentMethod } from "./document-math";
import { cleanPdfText, documentTextPdf, keepHeadings, pdfText } from "./document-text";
import type { PublicDocument } from "./documents";
import { signaturePath, SIGNATURE_HEIGHT, SIGNATURE_WIDTH } from "./form-signature";
import { amountInWords, stateName } from "./gst";
import { downloadPublicFile } from "./media-import";
import { formatMoney } from "./payments";

/**
 * The PDF of a proposal, estimate, contract or invoice (docs/DOCUMENTS.md "PDF files"): the same content and look as the
 * client's page. It's downloaded from the document's page and the client's page, and goes with the emails that carry an invoice.
 */

type Content = Record<string, unknown>;
type Img = { data: string; width: number; height: number };
type Download = (url: string) => Promise<{ data: Buffer }>;

const MUTED = "#6b7280";
const GREEN = "#067647";
const LINE = "#d9dce1";
const DATE = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: "Asia/Kolkata" });
const day = (d: string | null) => (d ? DATE.format(new Date(`${d}T12:00:00+05:30`)) : "");
const RED = "#b42318";
const AMBER = "#b54708";
/** A4 without the side margins. */
const WIDTH = 515;
const rules = { hLineWidth: () => 0.5, vLineWidth: () => 0, hLineColor: () => LINE, paddingLeft: () => 6, paddingRight: () => 6, paddingTop: () => 5, paddingBottom: () => 5 };
/** A one-cell coloured badge. */
const badge = (text: string, fill: string, color: string, extra: Content = {}): Content => ({
  table: { body: [[{ text, bold: true, fontSize: 9, color, fillColor: fill }]] },
  layout: { hLineWidth: () => 0, vLineWidth: () => 0, paddingLeft: () => 8, paddingRight: () => 8, paddingTop: () => 3.5, paddingBottom: () => 2.5 },
  ...extra,
});

/** How long an image may take: a slow one is left out rather than holding up the email. */
const IMAGE_TIMEOUT_MS = 8000;

/** An image re-encoded and embedded (pdfmake reads any other image string as a file path), or null if it can't be had. */
async function image(url: string | null, download: Download): Promise<Img | null> {
  if (!url) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const file = await Promise.race([
      download(url),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timed out")), IMAGE_TIMEOUT_MS);
      }),
    ]);
    const { data, info } = await sharp(file.data).rotate().resize({ width: 800, height: 400, fit: "inside", withoutEnlargement: true }).png().toBuffer({ resolveWithObject: true });
    return { data: `data:image/png;base64,${data.toString("base64")}`, width: info.width, height: info.height };
  } catch (error) {
    console.error("document image left out", error instanceof Error ? error.message : "error");
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const picture = (img: Img, fit: [number, number], margin: number[] = [0, 0, 0, 0]): Content => ({ image: img.data, fit, margin });

/** Renders a document as an A4 PDF. */
export async function renderDocumentPdf(d: PublicDocument, deps: { download?: Download } = {}): Promise<Buffer> {
  const download = deps.download ?? ((url: string) => downloadPublicFile(url));
  const signatures = documentSignatures(d);
  const urls = [...new Set([imageUrl(d.seller.logoUrl), ...(signatures?.blocks ?? []).flatMap((b) => [imageUrl(b.signature), b.stampUrl])].filter((u): u is string => !!u))];
  const images = new Map(await Promise.all(urls.map(async (u) => [u, await image(u, download)] as const)));
  const at = (u: string | null | undefined) => (u ? (images.get(u) ?? null) : null);

  const money = (n: number) => formatMoney(n, d.currency);
  const gst = d.gstMode === "gst";
  const seller = d.seller;
  const c = documentPalette(d.accentColor);
  const right = (text: string, extra: Content = {}): Content => ({ text, alignment: "right", ...extra });
  const label = (text: string, extra: Content = {}): Content => ({ text: text.toUpperCase(), fontSize: 8, bold: true, color: c.ink, characterSpacing: 0.5, margin: [0, 0, 0, 4], ...extra });
  /** A section's heading with its rule, and what's in it. */
  const section = (title: string, inner: Content[], extra: Content = {}): Content => ({
    margin: [0, 16, 0, 0],
    stack: [{ text: title, fontSize: 12, bold: true, color: c.ink, margin: [0, 0, 0, 3], ...(extra.unbreakable ? {} : { headlineLevel: 1 }) }, { canvas: [{ type: "line", x1: 0, y1: 0, x2: WIDTH, y2: 0, lineWidth: 0.75, lineColor: c.line }], margin: [0, 0, 0, 7] }, ...inner],
    ...extra,
  });
  /** Boxes side by side, the same height, kept on one page. */
  const cards = (cells: Content[][], fill: string | undefined, margin: number[]): Content => {
    const none = [false, false, false, false];
    return {
      margin,
      table: { widths: cells.flatMap((_, n) => (n ? [6, "*"] : ["*"])), dontBreakRows: true, body: [cells.flatMap((stack, n) => [...(n ? [{ text: "", border: none }] : []), stack.length ? { stack, fillColor: fill, border: [true, true, true, true] } : { text: "", border: none }])] },
      layout: { hLineWidth: () => 0.75, vLineWidth: () => 0.75, hLineColor: () => c.line, vLineColor: () => c.line, paddingLeft: (i: number) => (i % 2 ? 0 : 12), paddingRight: (i: number) => (i % 2 ? 0 : 12), paddingTop: () => 10, paddingBottom: () => 10 },
    };
  };
  const content: Content[] = [];

  if (d.status === "void") content.push(badge(`This ${d.kind} was cancelled.`, "#fef3f2", RED, { margin: [0, 0, 0, 12] }));

  // ── Logo, kind, number and dates ──
  const logo = at(seller.logoUrl);
  const business = seller.businessName || seller.legalName || d.business;
  const meta: [string, string][] = [["Issue date", day(d.issueDate)], ...(d.dueDate ? ([[dueLabel(d.kind), day(d.dueDate)]] as [string, string][]) : [])];
  const state: Content[] = [];
  if (d.status === "draft") state.push(badge("Draft", "#f3f4f6", MUTED));
  else if (d.paidAt && d.status !== "void") state.push(badge("PAID", "#ecfdf3", GREEN));
  else if (d.amountPaid > 0 && d.status !== "void") state.push(badge("Part paid", "#fffaeb", AMBER));
  const method = d.paymentMethod ? ` · ${PAYMENT_METHOD_LABEL[d.paymentMethod as PaymentMethod] ?? d.paymentMethod}` : "";
  content.push({
    columns: [
      {
        width: "*",
        stack: [
          logo ? picture(logo, [180, 54], [0, 0, 0, 14]) : { text: business, fontSize: 14, bold: true, margin: [0, 0, 0, 12] },
          { columns: [{ width: "auto", ...badge(documentHeading(d), c.accent, c.onAccent) }, ...state.map((x) => ({ width: "auto", ...x }))], columnGap: 6 },
          ...(d.title ? [{ text: d.title, fontSize: 17, bold: true, lineHeight: 1.15, margin: [0, 9, 0, 0] }] : []),
        ],
      },
      {
        width: 190,
        stack: [
          right(`${documentHeading(d)} no.`, { color: MUTED, fontSize: 8.5 }),
          right(d.number, { bold: true, fontSize: 13, margin: [0, 0, 0, 6] }),
          ...meta.map(([k, v]) => right("", { text: [{ text: `${k}  `, color: MUTED }, { text: v, bold: true }], fontSize: 9.5, margin: [0, 0, 0, 2] })),
          ...(d.paidAt ? [right(`Paid ${DATE.format(new Date(d.paidAt))}${method}`, { color: GREEN, bold: true, fontSize: 9.5 })] : []),
          ...(!d.paidAt && d.amountPaid > 0 && d.status !== "void" ? [right(`${money(d.total - d.amountPaid)} due`, { color: AMBER, bold: true, fontSize: 9.5 })] : []),
        ],
      },
    ],
    columnGap: 20,
    margin: [0, 0, 0, 18],
  });

  // ── From and to ──
  const small = (k: string, v: string): Content => ({ text: [{ text: `${k}: `, color: MUTED }, v], fontSize: 9.5 });
  const present = (list: (Content | string | null | undefined | false)[]) => list.filter(Boolean).map((x) => (typeof x === "string" ? { text: x, fontSize: 9.5 } : x)) as Content[];
  const to = d.client;
  content.push(
    cards(
      [
        present([
          label("From"),
          { text: seller.legalName || seller.businessName || d.business, bold: true, fontSize: 11, margin: [0, 0, 0, 2] },
          seller.legalName && seller.businessName && seller.businessName !== seller.legalName && seller.businessName,
          seller.address,
          gst && seller.gstin && small("GSTIN", seller.gstin),
          seller.stateCode && small("State", `${stateName(seller.stateCode)} (${seller.stateCode})`),
        ]),
        present([
          label(d.kind === "invoice" ? "Billed to" : "For"),
          { text: to.companyName || to.name || "Client", bold: true, fontSize: 11, margin: [0, 0, 0, 2] },
          to.companyName && to.name,
          to.address,
          to.email,
          to.phone,
          to.gstin ? small("GSTIN", to.gstin) : to.pan && small("PAN", to.pan),
          gst && d.placeOfSupply && small("Place of supply", `${stateName(d.placeOfSupply)} (${d.placeOfSupply})`),
        ]),
      ],
      c.tint,
      [0, 0, 0, 0],
    ),
  );

  if (d.body) content.push({ stack: documentTextPdf(d.body, c, WIDTH), fontSize: 10.5, lineHeight: 1.35, margin: [0, 20, 0, 0] });

  // ── Lines and totals ──
  const hasLines = d.lines.length > 0;
  if (hasLines) {
    const head = ["Item", ...(gst ? ["HSN/SAC"] : []), "Qty", "Rate", gst ? "Taxable value" : "Amount", ...(gst ? ["GST", "Total"] : [])];
    const left = gst ? 2 : 1;
    const table: Content = {
      table: {
        headerRows: 1,
        keepWithHeaderRows: 1,
        // A line stays on one page, unless its description is so long that it might not fit on one.
        dontBreakRows: d.lines.every((l) => (l.description?.length ?? 0) < 1200),
        widths: ["*", ...head.slice(1).map(() => "auto")],
        body: [
          head.map((text, i) => ({ text, color: c.ink, bold: true, fillColor: c.tint, fontSize: 8.5, noWrap: i > 0, alignment: i < left ? "left" : "right" })),
          ...d.lines.map((l) => [
            {
              stack: [
                { text: [{ text: l.name, bold: true }, ...(l.optional ? [{ text: `  Optional${l.selected ? "" : " · not included"}`, color: MUTED, fontSize: 8.5 }] : [])] },
                ...(l.description ? [{ text: l.description, color: MUTED, fontSize: 8.5, margin: [0, 1, 0, 0] }] : []),
              ],
              color: l.optional && !l.selected ? MUTED : undefined,
            },
            ...(gst ? [{ text: l.hsnSac ?? "—" }] : []),
            right(String(l.qty)),
            right(money(l.unitPrice), { noWrap: true }),
            right(money(l.amount), { noWrap: true }),
            ...(gst ? [{ stack: [right(money(l.cgst + l.sgst + l.igst), { noWrap: true }), right(`${l.rate}%`, { color: MUTED, fontSize: 8.5 })] }, right(money(l.total), { noWrap: true, bold: true })] : []),
          ]),
        ],
      },
      layout: rules,
      fontSize: 9.5,
    };
    content.push(d.kind === "invoice" ? { ...table, margin: [0, 20, 0, 0] } : section("Investment", [table]));

    const row = (k: string, v: string, extra: Content = {}, fill?: string): Content[] => [{ text: k, fillColor: fill, ...extra }, right(v, { noWrap: true, fillColor: fill, ...extra })];
    const quiet = { color: MUTED };
    const totals: Content[][] = [
      row(gst ? "Taxable value" : "Subtotal", money(d.subtotal), quiet),
      ...(gst ? (d.igst === 0 ? [row("CGST", money(d.cgst), quiet), row("SGST", money(d.sgst), quiet)] : [row("IGST", money(d.igst), quiet)]) : []),
      row("Total", money(d.total), { bold: true, fontSize: 12.5, color: c.ink }, c.tint),
      ...(d.status === "void"
        ? []
        : d.paidAt
          ? [row("Paid", money(d.amountPaid), { bold: true, color: GREEN }, "#ecfdf3")]
          : d.amountPaid > 0
            ? [row("Paid so far", money(d.amountPaid), { color: GREEN }), row("Balance due", money(d.total - d.amountPaid), { bold: true, color: AMBER }, "#fffaeb")]
            : []),
    ];
    content.push({
      unbreakable: true,
      margin: [0, 12, 0, 0],
      columns: [
        { width: "*", stack: d.currency === "INR" ? [label("Amount in words", { margin: [0, 6, 0, 2] }), { text: amountInWords(d.total), fontSize: 9.5 }] : [] },
        {
          width: 230,
          table: { widths: ["*", "auto"], body: totals },
          layout: { hLineWidth: (i: number, node: { table: { body: unknown[] } }) => (i === 0 || i === node.table.body.length ? 0.75 : 0), vLineWidth: (i: number) => (i === 1 ? 0 : 0.75), hLineColor: () => c.line, vLineColor: () => c.line, paddingLeft: () => 10, paddingRight: () => 10, paddingTop: () => 5, paddingBottom: () => 4 },
        },
      ],
      columnGap: 20,
    });
  }

  if (d.schedule && d.status !== "void") {
    content.push(
      section("Payment schedule", [
        {
          table: {
            headerRows: 1,
            keepWithHeaderRows: 1,
            dontBreakRows: true,
            widths: ["*", "auto", "auto", "auto"],
            body: [
              [{ text: "Part" }, { text: "Due" }, right("Amount"), right("Status")].map((x) => ({ ...x, color: c.ink, bold: true, fillColor: c.tint, fontSize: 8.5 })),
              ...d.schedule.map((p, n) => [{ text: `${p.label || `Part ${n + 1}`} (${p.percent}%)` }, { text: day(p.dueDate) }, right(money(p.amount)), right(p.left === 0 ? "Paid" : p.left < p.amount ? `${money(p.left)} left` : "Due", { color: p.left === 0 ? GREEN : undefined })]),
            ],
          },
          layout: rules,
          fontSize: 9.5,
        },
      ]),
    );
  }

  // ── How to pay ──
  if (d.bank && !d.paidAt && d.status !== "void" && hasLines) {
    const b = d.bank;
    const facts = ([["Bank name", b.bankName], ["Account name", b.accountName], ["Account number", b.accountNumber], ["IFSC", b.ifsc], ["Branch", b.branch], ["UPI ID", b.upiId]] as const).filter(([, v]) => v).map(([k, v]) => ({ width: "33%", stack: [{ text: k, color: MUTED, fontSize: 8.5 }, { text: v!, bold: true }], margin: [0, 0, 6, 7] }));
    const rows: Content[] = [];
    for (let i = 0; i < facts.length; i += 3) rows.push({ columns: facts.slice(i, i + 3) });
    content.push(cards([[label("Pay by bank transfer or UPI", { margin: [0, 0, 0, 7] }), ...rows, ...(b.note ? [{ text: b.note, color: MUTED, fontSize: 9.5 }] : [])]], undefined, [0, 20, 0, 0]));
  }

  for (const [name, text] of [["Notes", d.notes], ["Terms", d.terms]] as const) if (text?.trim()) content.push(section(name, [{ stack: documentTextPdf(text, c, WIDTH), fontSize: 9.5, lineHeight: 1.3 }]));

  const answered = (d.fields ?? []).filter((f) => d.fieldValues?.[f.id] !== undefined);
  if (answered.length) {
    const text = (type: string, v: string | boolean) => (type === "checkbox" ? (v === true ? "Yes" : "No") : type === "date" && typeof v === "string" ? day(v) : String(v));
    content.push(section("Filled in by the client", answered.map((f) => ({ text: [{ text: `${f.label}: `, color: MUTED }, text(f.type, d.fieldValues[f.id]!)], margin: [0, 0, 0, 2] }))));
  }

  // ── Signatures and stamp ──
  if (signatures) {
    const block = (b: (typeof signatures.blocks)[number]): Content[] => {
      const drawn = signaturePath(b.signature);
      const saved = at(imageUrl(b.signature));
      const stamp = at(b.stampUrl);
      const marks: Content[] = [
        ...(drawn ? [{ svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SIGNATURE_WIDTH} ${SIGNATURE_HEIGHT}"><path d="${drawn}" fill="none" stroke="#111827" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>`, width: 138, height: 46, margin: [0, 9, 0, 9] }] : []),
        ...(saved ? [picture(saved, [130, 50], [0, 7, 0, 7])] : []),
        ...(stamp ? [picture(stamp, [64, 64])] : []),
      ];
      return [
        label(b.label, { margin: [0, 0, 0, 6] }),
        marks.length ? { columns: marks.map((m) => ({ width: "auto", ...m })), columnGap: 10 } : { text: "", margin: [0, 0, 0, 52] },
        { canvas: [{ type: "line", x1: 0, y1: 0, x2: 228, y2: 0, lineWidth: 0.75, lineColor: "#9ca3af", ...(marks.length ? {} : { dash: { length: 3 } }) }], margin: [0, 2, 0, 5] },
        ...(b.name ? [{ text: b.name, bold: true }] : b.waiting ? [{ text: b.waiting, color: MUTED }] : []),
        ...(b.role && b.role !== b.name ? [{ text: b.role, color: MUTED, fontSize: 9.5 }] : []),
        ...(b.at ? [{ text: `Date: ${DATE.format(new Date(b.at))}`, color: MUTED, fontSize: 9.5 }] : []),
      ];
    };
    const rows: Content[] = [];
    for (let i = 0; i < signatures.blocks.length; i += 2) rows.push(cards([block(signatures.blocks[i]!), signatures.blocks[i + 1] ? block(signatures.blocks[i + 1]!) : []], undefined, [0, i ? 8 : 0, 0, 0]));
    content.push(section(signatures.title, rows, { margin: [0, 24, 0, 0], unbreakable: signatures.blocks.length <= 4 }));
  }
  if (d.status === "declined") content.push({ text: `Declined${d.declineReason ? `: ${d.declineReason}` : ""}`, color: RED, bold: true, margin: [0, 20, 0, 0] });
  if (d.kind === "invoice" && gst) content.push({ text: "This is a computer-generated invoice and needs no signature. Tax payable on reverse charge: No.", color: MUTED, fontSize: 8.5, margin: [0, 18, 0, 0] });

  return renderPdf({
    info: { title: `${documentHeading(d)} ${d.number}`, author: d.business },
    pageSize: "A4",
    pageMargins: [40, 44, 40, 48],
    defaultStyle: { font: "Roboto", fontSize: 10, lineHeight: 1.2, color: "#1f2430" },
    // The brand's bar along the top edge of the first page.
    background: (page: number, size: { width: number }) => (page === 1 ? { canvas: [{ type: "rect", x: 0, y: 0, w: size.width, h: 7, color: c.accent }] } : null),
    content: cleanPdfText(content),
    pageBreakBefore: keepHeadings,
    footer: (page: number, pages: number) => ({
      margin: [40, 16, 40, 0],
      columns: [
        { text: pdfText(`${business} · ${d.number}`) },
        { text: `Page ${page} of ${pages}`, alignment: "right", width: "auto" },
      ],
      color: MUTED,
      fontSize: 8,
    }),
  });
}

/** "Invoice-INV-12.pdf". */
export const documentPdfName = (d: Pick<PublicDocument, "kind" | "number">) => safeFileName(`${KIND_LABEL[d.kind]}-${d.number.replace(/[^\w.-]+/g, "-")}.pdf`);

/**
 * A document as its client sees it, drafts included, without marking it opened (withService: only after the person's own
 * read of it passed RLS, or for the email that carries it).
 */
export async function documentSnapshot(service: UserTx, documentId: string): Promise<PublicDocument | null> {
  const [r] = await service.execute<{ doc: PublicDocument | null }>(sql`select app.document_snapshot(${documentId}::uuid) as doc`);
  return r?.doc ?? null;
}

export type DocumentMailDeps = NonNullable<Parameters<typeof deliverMessage>[2]> & {
  /** For tests: how images are fetched and where the PDF is kept. */
  pdf?: { download?: Download; upload?: (path: string, content: Buffer, type: string) => Promise<void> };
};

/**
 * Delivers a queued message about a document (withService). An invoice sent by email carries its PDF, kept with the
 * conversation's files too. If the PDF can't be made, the email still goes with its link.
 */
export async function deliverDocumentMessage(service: UserTx, documentId: string, queued: QueuedMessage, deps: DocumentMailDeps = {}): Promise<"sent" | "failed"> {
  return deliverMessage(service, queued.channel === "email" ? await withInvoicePdf(service, documentId, queued, deps) : queued, deps);
}

async function withInvoicePdf(service: UserTx, documentId: string, queued: QueuedMessage, deps: DocumentMailDeps): Promise<QueuedMessage> {
  try {
    // Database steps run in savepoints: a failure there leaves the email's own transaction usable.
    const doc = await service.transaction((sp) => documentSnapshot(sp as unknown as UserTx, documentId));
    if (!doc || doc.kind !== "invoice") return queued;
    const content = await renderDocumentPdf(doc, { download: deps.pdf?.download });
    if (content.length > ATTACHMENT_MAX_BYTES) return queued;
    const name = documentPdfName(doc);
    const out: QueuedMessage = { ...queued, files: [...(queued.files ?? []), { filename: name, contentType: "application/pdf", content }] };
    const upload = deps.pdf?.upload ?? (serverStorageConfigured() ? uploadAttachmentAsServer : null);
    if (!upload) return out;
    try {
      const file: MessageAttachment = { path: newAttachmentPath(queued.subAccountId, name), name, size: content.length, type: "application/pdf" };
      await upload(file.path, content, file.type);
      await service.transaction((sp) => sp.execute(sql`select app.document_email_file(${queued.messageId}::uuid, ${documentId}::uuid, ${JSON.stringify(file)}::jsonb)`));
    } catch (error) {
      console.error("invoice PDF not kept with the conversation", documentId, error);
    }
    return out;
  } catch (error) {
    console.error("invoice PDF failed, sending the link only", documentId, error);
    return queued;
  }
}
