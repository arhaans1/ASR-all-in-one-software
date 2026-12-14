import { ASSIGNMENT_BUCKET, assignmentSubmissionFiles, findAssignmentFile } from "@asr/core";
import { NextResponse, type NextRequest } from "next/server";
import { asUser, requireModule } from "@/lib/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * Downloads a file a student attached to an assignment answer (docs/COURSES.md "Assignments"): a one-minute signed
 * link made with the person's own session (storage RLS: the courses module), for a file their own read of the answer
 * (RLS) lists.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ subAccountId: string; courseId: string }> }) {
  const { subAccountId } = await params;
  const submissionId = req.nextUrl.searchParams.get("submission") ?? "";
  const path = req.nextUrl.searchParams.get("path") ?? "";
  await requireModule(subAccountId, "courses");
  const files = await asUser((tx) => assignmentSubmissionFiles(tx, subAccountId, submissionId)).catch(() => null);
  const file = findAssignmentFile(files ?? [], path);
  if (!file) return new Response("Not found", { status: 404 });
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.storage.from(ASSIGNMENT_BUCKET).createSignedUrl(file.path, 60, { download: file.name });
  if (!data?.signedUrl) return new Response("Not found", { status: 404 });
  return NextResponse.redirect(data.signedUrl, { status: 302, headers: { "cache-control": "no-store" } });
}
