import { getMeetingFile, r2Client, r2Config } from "@asr/core";
import { busyAs503 } from "@/lib/database-busy";
import { asUser } from "@/lib/session";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A meeting's sound: after the person's own read of the recording (RLS; anyone else gets 404), on to a signed link to the
 * file in R2's private bucket. 4 hours, so a long meeting can be paused and skipped through.
 */
export const GET = busyAs503(async (_request: Request, { params }: { params: Promise<{ meetingId: string }> }) => {
  const { meetingId } = await params;
  const cfg = r2Config();
  const file = cfg && UUID.test(meetingId) ? await asUser((tx) => getMeetingFile(tx, meetingId)) : null;
  if (!cfg || !file) return new Response("Not found", { status: 404 });
  return new Response(null, { status: 302, headers: { location: await r2Client(cfg).presignGet("library", file.path, 4 * 3600), "cache-control": "private, no-store" } });
});
