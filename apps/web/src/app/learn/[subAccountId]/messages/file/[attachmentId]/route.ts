import { messageFileStore, studentMessageFile } from "@asr/core";
import { NextResponse, type NextRequest } from "next/server";
import { portalTx, portalViewer } from "@/lib/learn";

export const dynamic = "force-dynamic";

/**
 * A file sent in Messages (docs/COMMUNITY.md "Messages"): only for a member of its conversation (signed session, then
 * app.student_message_file checks they're in the thread and haven't left it), through a 5-minute signed link made with
 * the server key (CLAUDE.md exception; the bucket is private and members have no Supabase session). Photos, audio and
 * voice notes open in the page; other files download under their own name. `?download=1` always downloads.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ subAccountId: string; attachmentId: string }> }) {
  const { subAccountId, attachmentId } = await params;
  const viewer = await portalViewer(subAccountId);
  if (!viewer) return new NextResponse("Not found", { status: 404 });
  const file = await portalTx((tx) => studentMessageFile(tx, subAccountId, viewer.contactId, attachmentId)).catch(() => null);
  if (!file) return new NextResponse("Not found", { status: 404 });
  const download = req.nextUrl.searchParams.get("download") === "1" || file.kind === "file";
  try {
    const url = await messageFileStore().signedUrl(file.key, 300, download ? file.name : undefined);
    // Kept a little under the link's 5 minutes, so a thread's photos aren't signed again on every redraw.
    return NextResponse.redirect(url, { status: 302, headers: { "cache-control": "private, max-age=240" } });
  } catch (error) {
    console.error("message file link failed", error);
    return new NextResponse("Couldn't open that file. Please try again.", { status: 502 });
  }
}
