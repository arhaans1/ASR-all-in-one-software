import { documentPdfResponse } from "@/lib/document-pdf";
import { requireModule } from "@/lib/session";
import { teamDocument } from "@/lib/team-document";

export const dynamic = "force-dynamic";

/** A document as a PDF for the team, drafts included: only after the person's own read of it (RLS). */
export async function GET(_: Request, { params }: { params: Promise<{ subAccountId: string; documentId: string }> }) {
  const { subAccountId, documentId } = await params;
  await requireModule(subAccountId, "payments");
  const doc = await teamDocument(subAccountId, documentId);
  if (!doc) return new Response("Not found", { status: 404 });
  return documentPdfResponse(doc);
}
