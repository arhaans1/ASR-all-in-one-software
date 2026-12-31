import { getMeetingShot, r2Client, r2Config } from "@asr/core";
import { busyAs503 } from "@/lib/database-busy";
import { asUser } from "@/lib/session";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The picture of the page that kept the notetaker out: after the person's own read of the recording (RLS), a signed link to it (10 minutes). */
export const GET = busyAs503(async (_request: Request, { params }: { params: Promise<{ meetingId: string }> }) => {
  const { meetingId } = await params;
  const cfg = r2Config();
  const path = cfg && UUID.test(meetingId) ? await asUser((tx) => getMeetingShot(tx, meetingId)) : null;
  if (!cfg || !path) return new Response("Not found", { status: 404 });
  return new Response(null, { status: 302, headers: { location: await r2Client(cfg).presignGet("library", path, 600), "cache-control": "private, no-store" } });
});
