import { DOC_EXPORT_TYPES, docExportFileName, docToDocx, docToPdf, getDoc } from "@asr/core";
import { asUser, requireModule } from "@/lib/session";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Downloads a doc as a Word file (?format=docx) or a PDF (?format=pdf), for anyone who can open it. */
export async function GET(request: Request, { params }: { params: Promise<{ subAccountId: string; docId: string }> }) {
  const { subAccountId, docId } = await params;
  const format = new URL(request.url).searchParams.get("format");
  if (!/^[0-9a-f-]{36}$/i.test(docId) || (format !== "docx" && format !== "pdf")) return new Response("Not found", { status: 404 });
  await requireModule(subAccountId, "docs");
  const doc = await asUser((tx) => getDoc(tx, subAccountId, docId)).catch(() => null);
  if (!doc) return new Response("Not found", { status: 404 });
  const file = format === "docx" ? await docToDocx(doc.title, doc.html) : await docToPdf(doc.title, doc.html);
  const name = docExportFileName(doc.title, format);
  return new Response(new Uint8Array(file), {
    headers: {
      "content-type": DOC_EXPORT_TYPES[format],
      "content-disposition": `attachment; filename="${name.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "")}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      "cache-control": "private, no-store",
    },
  });
}
