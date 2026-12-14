import { assignmentFileStore, findAssignmentFile, studentLesson } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { NextResponse, type NextRequest } from "next/server";
import { currentStudent } from "@/lib/learn";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A student downloads a file they attached to an assignment answer (docs/COURSES.md "Assignments"): only the signed-in
 * student, only a file their own read of the lesson lists (signed session), through a 10-minute signed link made with
 * the server key (CLAUDE.md exception; the bucket is private and students have no Supabase session).
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const lessonId = req.nextUrl.searchParams.get("lesson") ?? "";
  const path = req.nextUrl.searchParams.get("path") ?? "";
  const contactId = UUID.test(lessonId) ? await currentStudent(subAccountId) : null;
  if (!contactId) return new NextResponse("Not found", { status: 404 });
  const lesson = await withService(getDatabase(), (tx) => studentLesson(tx, subAccountId, contactId, lessonId));
  const file = findAssignmentFile(lesson?.assignment?.submission?.files, path);
  if (!file) return new NextResponse("Not found", { status: 404 });
  try {
    const url = await assignmentFileStore().signedUrl(file.path, 600, file.name);
    return NextResponse.redirect(url, { status: 303, headers: { "cache-control": "no-store" } });
  } catch (error) {
    console.error("assignment file link failed", error);
    return new NextResponse("Couldn't open that file. Please try again.", { status: 502 });
  }
}
