import { studentReplayOpen } from "@asr/core";
import { NextResponse } from "next/server";
import { portalTx, portalViewer } from "@/lib/learn";
import { portalBase } from "@/lib/portal-base";

export const dynamic = "force-dynamic";

/**
 * "Watch the replay" (docs/COMMUNITY.md "Replays"): records that the member watched the event's replay (the "Watch an
 * event replay" points, once per event), then sends them to it. Only for members who can see the event
 * (app.student_replay_open); in a preview nothing is recorded (portalTx rolls back).
 */
export async function GET(request: Request, { params }: { params: Promise<{ subAccountId: string; eventId: string }> }) {
  const { subAccountId: sub, eventId } = await params;
  const contactId = (await portalViewer(sub))?.contactId;
  const link = contactId ? await portalTx((tx) => studentReplayOpen(tx, sub, contactId, eventId)) : null;
  if (!link) return NextResponse.redirect(new URL(`${await portalBase(sub)}/calendar`, request.url), { status: 303 });
  return NextResponse.redirect(link, { status: 303, headers: { "cache-control": "private, no-store" } });
}
