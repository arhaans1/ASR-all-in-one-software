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

/** Without a Brand Kit colour. */
export const DOCUMENT_ACCENT = "#334155";

export type DocumentPalette = {
  /** The bar at the top and small marks. */
  accent: string;
  /** Text on the accent. */
  onAccent: string;
  /** The accent dark enough to read as text on white (4.5:1) and on the tint. */
  ink: string;
  /** Card and table header backgrounds. */
  tint: string;
  /** Borders and rules in the accent's shade. */
  line: string;
};

/** A document's colours from the account's Brand Kit colour, readable whatever colour that is. */
export function documentPalette(color: string | null | undefined): DocumentPalette {
  const c = (color ?? "").toLowerCase();
  const accent = isHex(c) ? c : DOCUMENT_ACCENT;
  const tint = mix(accent, "#ffffff", 0.94);
  return { accent, onAccent: readableOn(accent), ink: nudgeForContrast(accent, tint), tint, line: mix(accent, "#ffffff", 0.78) };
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
