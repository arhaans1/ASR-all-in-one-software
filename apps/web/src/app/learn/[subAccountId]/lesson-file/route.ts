import { lessonFileLink, studentLessonFiles } from "@asr/core";
import { NextResponse, type NextRequest } from "next/server";
import { portalTx, portalViewer } from "@/lib/learn";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Nothing is cached, and the signed link isn't passed on as a referrer or indexed. */
const HEADERS = { "cache-control": "private, no-store", "referrer-policy": "no-referrer", "x-robots-tag": "noindex, nofollow" };

const text = (status: number, body: string) => new NextResponse(body, { status, headers: { ...HEADERS, "content-type": "text/plain; charset=utf-8" } });

/**
 * A lesson's Library file (docs/COURSES.md "Library files as downloads"): /learn/<account>/lesson-file?lesson=&file=.
 * Only for the signed-in member (or a team member's "Preview as member" session, read-only): app.student_lesson_files
 * checks their own read of the lesson (enrolled, the lesson open, or a free preview) and that the lesson lists this
 * file and it's still in the account's Library. Then a fresh 10-minute signed link, made with the server's storage keys
 * (CLAUDE.md "Files in Storage"): documents download under the file's current name, pictures open in place. The link in
 * the lesson never expires, because every click makes a new one; nobody without the lesson can open it.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const lessonId = req.nextUrl.searchParams.get("lesson") ?? "";
  const fileId = (req.nextUrl.searchParams.get("file") ?? "").toLowerCase();
  if (!UUID.test(subAccountId) || !UUID.test(lessonId) || !UUID.test(fileId)) return text(404, "Not found");
  const viewer = await portalViewer(subAccountId);
  if (!viewer) return text(401, "Sign in to the member portal to download this file.");
  const files = await portalTx((tx) => studentLessonFiles(tx, subAccountId, viewer.contactId, lessonId));
  if (!files) return text(403, "You don't have access to this lesson.");
  const file = files[fileId];
  if (!file) return text(404, "This file is no longer available.");
  try {
    return NextResponse.redirect(await lessonFileLink(file), { status: 303, headers: HEADERS });
  } catch (error) {
    console.error("lesson file link failed", error instanceof Error ? error.message : error);
    return text(502, "Couldn't open that file. Please try again.");
  }
}

export const HEAD = GET;
