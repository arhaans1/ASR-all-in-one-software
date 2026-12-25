import { getPublicDocument, getSignerDocument } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { documentPdfResponse } from "@/lib/document-pdf";

export const dynamic = "force-dynamic";

/** The client's (or another signer's) document as a PDF, from the same signed link as their page. */
export async function GET(_: Request, { params }: { params: Promise<{ token: string }> }) {
  const token = decodeURIComponent((await params).token);
  const doc = await withService(getDatabase(), async (tx) => (token.startsWith("s.") ? ((await getSignerDocument(tx, token))?.doc ?? null) : getPublicDocument(tx, token)));
  if (!doc) return new Response("Not found", { status: 404 });
  return documentPdfResponse(doc);
}
