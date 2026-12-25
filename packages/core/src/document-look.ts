import { hasDocumentBlock, subtitleRuns } from "./document-blocks";
import type { PublicDocument } from "./documents";
import { isHex, mix, nudgeForContrast, readableOn } from "./portal-colors";

/**
 * What a proposal, estimate, contract or invoice shows, worked out once for the web page (DocumentView) and the PDF
 * (document-pdf.ts), so both say the same (docs/DOCUMENTS.md).
 */

/** What a document is called at the top: a GST invoice is a "Tax Invoice", a contract an "Agreement". */
export function documentHeading(d: Pick<PublicDocument, "kind" | "gstMode">) {
  if (d.kind === "invoice") return d.gstMode === "gst" ? "Tax Invoice" : "Invoice";
  return { proposal: "Proposal", estimate: "Estimate", contract: "Agreement" }[d.kind];
}

/** What the date under the issue date means. */
export const dueLabel = (kind: PublicDocument["kind"]) => (kind === "invoice" ? "Due date" : kind === "contract" ? "Start date" : "Valid until");

export const DOCUMENT_STYLES = ["editorial", "classic"] as const;
export type DocumentStyle = (typeof DOCUMENT_STYLES)[number];
/** A kind's style when neither the document nor Document settings choose one (app.document_json does the same). */
export const defaultDocumentStyle = (kind: PublicDocument["kind"]): DocumentStyle => (kind === "proposal" || kind === "contract" ? "editorial" : "classic");

/** Without a colour of the document's, the settings' or the Brand Kit's. */
export const DOCUMENT_ACCENT = "#334155";
export const EDITORIAL_ACCENT = "#d45b43";

export type DocumentPalette = {
  style: DocumentStyle;
  /** Bars and small marks. */
  accent: string;
  /** Text on the accent. */
  onAccent: string;
  /** Headings and marks: classic, the accent dark enough to read on white and the tint (4.5:1); editorial, near black. */
  ink: string;
  /** Small uppercase labels. */
  label: string;
  /** Card and table header backgrounds. */
  tint: string;
  /** Borders and rules. */
  line: string;
  // The visual blocks, the same in both styles.
  /** Big figures and numbers in the accent (3:1 on white, stone and soft: large text). */
  figure: string;
  stone: string;
  stoneLine: string;
  /** The accent, very light: figures' cards and callouts. */
  soft: string;
  /** The highlighted step, and the accent on it. */
  dark: string;
  onDark: string;
  muted: string;
};

const STONE = "#f4f2ee";
const STONE_LINE = "#e2dfd9";
const DARK = "#141414";

/** A document's colours, readable whatever its accent is. */
export function documentPalette(color: string | null | undefined, style: DocumentStyle = "classic"): DocumentPalette {
  const c = (color ?? "").toLowerCase();
  const editorial = style === "editorial";
  const accent = isHex(c) ? c : editorial ? EDITORIAL_ACCENT : DOCUMENT_ACCENT;
  const tint = editorial ? STONE : mix(accent, "#ffffff", 0.94);
  const soft = mix(accent, "#ffffff", 0.88);
  return {
    style,
    accent,
    onAccent: readableOn(accent),
    ink: editorial ? DARK : nudgeForContrast(accent, tint),
    label: editorial ? "#66625c" : nudgeForContrast(accent, tint),
    tint,
    line: editorial ? STONE_LINE : mix(accent, "#ffffff", 0.78),
    figure: nudgeForContrast(nudgeForContrast(accent, soft, 3), STONE, 3),
    stone: STONE,
    stoneLine: STONE_LINE,
    soft,
    dark: DARK,
    onDark: nudgeForContrast(accent, DARK),
    muted: "#66625c",
  };
}

const LONG_DATE = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Kolkata" });
/** "10 December 2026". */
export const longDate = (d: string | null | undefined) => (d ? LONG_DATE.format(new Date(`${d}T12:00:00+05:30`)) : "");

/** How the editorial style opens a document, worked out once for the web page and the PDF. */
export function editorialOpening(d: Pick<PublicDocument, "kind" | "gstMode" | "title" | "subtitle" | "client" | "seller" | "business" | "number" | "dueDate" | "body"> & { lines: unknown[] }) {
  const heading = documentHeading(d);
  const business = d.seller.businessName || d.seller.legalName || d.business;
  const client = d.client.name || d.client.companyName || "";
  const subtitle = subtitleRuns(d.subtitle, [d.client.name, d.client.companyName]);
  const pitch = d.kind === "proposal" || d.kind === "contract";
  const title = d.title || heading;
  // A proposal says who it's for right away, unless its text has its own details block.
  const meta = pitch && !hasDocumentBlock(d.body, "meta") ? [["Prepared for", [d.client.name, d.client.companyName].filter(Boolean).join(", ")], ["Prepared by", business], ["Number", d.number], [dueLabel(d.kind), longDate(d.dueDate)]].filter(([, v]) => v).map(([label, value]) => ({ label: label!, value: value! })) : [];
  return {
    heading,
    business,
    client,
    title,
    subtitle,
    meta,
    /** The full From and For details: up front on an invoice or estimate, by the prices or the signatures otherwise. */
    parties: !pitch ? ("top" as const) : d.lines.length || d.kind === "contract" ? ("end" as const) : null,
    footer: `${business} · ${title}${subtitle.length ? ` ${subtitle.map((r) => r.text).join("")}` : ""}`,
  };
}

export type SignatureBlock = {
  key: string;
  /** "Authorized Signatory", "Client Acceptance"… */
  label: string;
  name: string | null;
  role: string | null;
  /** A drawn signature ("signature:v1:…") or the business's saved signature image (https). */
  signature: string | null;
  stampUrl: string | null;
  at: string | null;
  /** Nobody has signed here yet: an empty line, with this under it. */
  waiting: string | null;
};

type Signed = Pick<PublicDocument, "kind" | "status" | "client" | "seller" | "business" | "signing" | "signerName" | "signature" | "respondedAt" | "requiresSignature">;

/** A saved signature or stamp: only https images are ever shown. */
export const imageUrl = (v: string | null | undefined) => (v && /^https:\/\//i.test(v) ? v : null);

/**
 * The signatures on a document, and the line above them (null: nothing to show). Agreements and proposals always have the
 * business's box next to the client's; an empty one is there to sign (also on paper). The business's saved signature and
 * stamp (Document settings) are in it from the start, unless someone in the account countersigns: then once they have.
 * Other documents only show who accepted or signed.
 */
export function documentSignatures(d: Signed): { title: string; blocks: SignatureBlock[] } | null {
  const s = d.signing;
  const done = d.status === "signed" || d.status === "accepted";
  const both = d.kind === "contract" || d.kind === "proposal";
  const open = both && d.status !== "void" && d.status !== "declined";
  const signs = d.requiresSignature || d.kind === "contract";
  const business = d.seller.legalName || d.seller.businessName || d.business;
  const blocks: SignatureBlock[] = [];

  const us = { key: "business", label: "Authorized Signatory", role: business ? `For ${business}` : null };
  const saved = { signature: imageUrl(d.seller.signatureUrl), stampUrl: imageUrl(d.seller.stampUrl) };
  if (s?.countersign) {
    if (s.countersignedAt) blocks.push({ ...us, name: s.countersignerName, signature: s.countersignature, stampUrl: imageUrl(d.seller.stampUrl), at: s.countersignedAt, waiting: null });
    else if (open) blocks.push({ ...us, name: null, signature: null, stampUrl: null, at: null, waiting: "Not signed yet" });
  } else if (both && (saved.signature || saved.stampUrl)) blocks.push({ ...us, ...saved, name: d.seller.signerName || null, at: null, waiting: null });
  else if (open) blocks.push({ ...us, name: d.seller.signerName || null, signature: null, stampUrl: null, at: null, waiting: "Name and signature" });

  const client = { key: "client", label: signs ? "Client Signature" : "Client Acceptance", role: d.client.companyName || d.client.name || "Client", stampUrl: null };
  const clientDone = s ? s.clientSigned : Boolean(d.respondedAt && done);
  if (clientDone) blocks.push({ ...client, name: d.signerName, signature: d.signature, at: s ? null : d.respondedAt, waiting: null });
  else if (open) blocks.push({ ...client, name: null, signature: null, at: null, waiting: signs ? "Not signed yet" : "Not accepted yet" });

  s?.signers.forEach((x, i) => {
    if (x.signedAt) blocks.push({ key: `s${i}`, label: "Signer", name: x.signerName, role: x.name, signature: x.signature, stampUrl: null, at: x.signedAt, waiting: null });
    else if (open) blocks.push({ key: `s${i}`, label: "Signer", name: null, role: x.name, signature: null, stampUrl: null, at: null, waiting: "Not signed yet" });
  });
  if (!blocks.length) return null;
  const someone = clientDone || Boolean(s?.countersignedAt) || Boolean(s?.signers.some((x) => x.signedAt));
  const title = !someone ? (signs ? "Signatures" : "Acceptance") : s ? (done ? "Signed by everyone" : "Signatures so far") : d.status === "signed" ? "Signed" : "Accepted";
  return { title, blocks };
}
