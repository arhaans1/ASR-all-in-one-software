import { documentSnapshot, getDocument } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { documentPdfResponse } from "@/lib/document-pdf";
import { asUser, requireModule } from "@/lib/session";

export const dynamic = "force-dynamic";

/** A document as a PDF for the team, drafts included: only after the person's own read of it (RLS). */
export async function GET(_: Request, { params }: { params: Promise<{ subAccountId: string; documentId: string }> }) {
  const { subAccountId, documentId } = await params;
  await requireModule(subAccountId, "payments");
  const own = await asUser((tx) => getDocument(tx, subAccountId, documentId));
  const doc = own ? await withService(getDatabase(), (tx) => documentSnapshot(tx, own.id)) : null;
  if (!doc) return new Response("Not found", { status: 404 });
  return documentPdfResponse(doc);
}
