import { messageFileStore, studentGroupPhoto } from "@asr/core";
import { NextResponse } from "next/server";
import { portalTx, portalViewer } from "@/lib/learn";

export const dynamic = "force-dynamic";

/** A group conversation's photo, for its members only (as a message's files: a 5-minute signed link). */
export async function GET(_: Request, { params }: { params: Promise<{ subAccountId: string; threadId: string }> }) {
  const { subAccountId, threadId } = await params;
  const viewer = await portalViewer(subAccountId);
  if (!viewer) return new NextResponse("Not found", { status: 404 });
  const key = await portalTx((tx) => studentGroupPhoto(tx, subAccountId, viewer.contactId, threadId)).catch(() => null);
  if (!key) return new NextResponse("Not found", { status: 404 });
  try {
    return NextResponse.redirect(await messageFileStore().signedUrl(key, 300), { status: 302, headers: { "cache-control": "private, max-age=240" } });
  } catch (error) {
    console.error("group photo link failed", error);
    return new NextResponse("Couldn't open that photo.", { status: 502 });
  }
}
