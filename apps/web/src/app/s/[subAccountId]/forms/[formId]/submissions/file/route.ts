import { FORM_FILES_BUCKET, formSubmissionFile } from "@asr/core";
import { NextResponse, type NextRequest } from "next/server";
import { asUser, requireModule } from "@/lib/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * Downloads a file a visitor attached to a form's "File upload" question (docs/FORMS.md "File upload"): a one-minute
 * signed link made with the person's own session (storage RLS: the funnels module), for a file their own read of the
 * response (RLS) lists.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ subAccountId: string; formId: string }> }) {
  const { subAccountId, formId } = await params;
  const submissionId = req.nextUrl.searchParams.get("submission") ?? "";
  const path = req.nextUrl.searchParams.get("path") ?? "";
  await requireModule(subAccountId, "funnels");
  const file = await asUser((tx) => formSubmissionFile(tx, subAccountId, formId, submissionId, path)).catch(() => null);
  if (!file) return new Response("Not found", { status: 404 });
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.storage.from(FORM_FILES_BUCKET).createSignedUrl(file.path, 60, { download: file.name });
  if (!data?.signedUrl) return new Response("Not found", { status: 404 });
  return NextResponse.redirect(data.signedUrl, { status: 302, headers: { "cache-control": "no-store" } });
}
