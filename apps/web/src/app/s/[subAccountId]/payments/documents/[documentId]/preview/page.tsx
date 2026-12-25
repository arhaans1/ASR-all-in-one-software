import { KIND_LABEL } from "@asr/core/document-math";
import { ArrowLeft, Download } from "lucide-react";
import { notFound } from "next/navigation";
import { DocumentView } from "@/components/billing-doc/document-view";
import { IntentLink as Link } from "@/components/intent-link";
import { buttonClass, Card, PageHeader } from "@/components/ui";
import { requireModule } from "@/lib/session";
import { teamDocument } from "@/lib/team-document";

export const metadata = { title: "Document preview" };

/** The saved document as the client will see it, before it's sent (docs/DOCUMENTS.md "How documents look"). */
export default async function DocumentPreviewPage({ params }: { params: Promise<{ subAccountId: string; documentId: string }> }) {
  const { subAccountId, documentId } = await params;
  await requireModule(subAccountId, "payments");
  const doc = await teamDocument(subAccountId, documentId);
  if (!doc) notFound();
  const base = `/s/${subAccountId}/payments/documents/${doc.id}`;
  return (
    <>
      <PageHeader
        eyebrow={
          <Link href={base} className="inline-flex items-center gap-1 hover:text-ink">
            <ArrowLeft className="size-3" /> {KIND_LABEL[doc.kind]} {doc.number}
          </Link>
        }
        title="Preview"
        description="What your client will see, as last saved."
        actions={
          <a href={`${base}/pdf`} download className={buttonClass("secondary")}>
            <Download /> Download PDF
          </a>
        }
      />
      <Card className="mx-auto max-w-3xl overflow-hidden">
        <DocumentView doc={doc} />
      </Card>
    </>
  );
}
