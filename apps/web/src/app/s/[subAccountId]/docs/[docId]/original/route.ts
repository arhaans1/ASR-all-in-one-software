import { DOCS_BUCKET, getDoc } from "@asr/core";
import { NextResponse } from "next/server";
import { asUser, requireModule } from "@/lib/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/** Downloads an imported doc's original Word file: a one-minute signed link, if the person can open the doc. */
export async function GET(_request: Request, { params }: { params: Promise<{ subAccountId: string; docId: string }> }) {
  const { subAccountId, docId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(docId)) return new Response("Not found", { status: 404 });
  await requireModule(subAccountId, "docs");
  const doc = await asUser((tx) => getDoc(tx, subAccountId, docId)).catch(() => null);
  if (!doc?.originalPath) return new Response("Not found", { status: 404 });
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.storage.from(DOCS_BUCKET).createSignedUrl(doc.originalPath, 60, { download: doc.originalName ?? true });
  if (!data?.signedUrl) return new Response("Not found", { status: 404 });
  return NextResponse.redirect(data.signedUrl, 302);
}
