import { documentPdfName, renderDocumentPdf, type PublicDocument } from "@asr/core";

/** A document's PDF as a download, never kept by caches. */
export async function documentPdfResponse(doc: PublicDocument): Promise<Response> {
  const pdf = await renderDocumentPdf(doc);
  return new Response(new Uint8Array(pdf), {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `attachment; filename="${documentPdfName(doc)}"`,
      "cache-control": "private, no-store",
      "x-robots-tag": "noindex",
      "x-content-type-options": "nosniff",
    },
  });
}
