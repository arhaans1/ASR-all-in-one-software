import { CALL_RECORDINGS_BUCKET, getCallRecordingFile } from "@asr/core";
import { busyAs503 } from "@/lib/database-busy";
import { asUser } from "@/lib/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A recorded client call's sound (docs/COMM-HUB.md "Call recordings"): after the person's own read of the recording
 * (RLS: the agency's team on that client; anyone else gets 404), a link for an hour made with their own session
 * (storage RLS), so a long call can be listened to and skipped through.
 */
export const GET = busyAs503(async (_request: Request, { params }: { params: Promise<{ recordingId: string }> }) => {
  const { recordingId } = await params;
  const file = UUID.test(recordingId) ? await asUser((tx) => getCallRecordingFile(tx, recordingId)) : null;
  if (!file) return new Response("Not found", { status: 404 });
  const { data } = await (await createSupabaseServerClient()).storage.from(CALL_RECORDINGS_BUCKET).createSignedUrl(file.path, 3600);
  if (!data?.signedUrl) return new Response("Not found", { status: 404 });
  return new Response(null, { status: 302, headers: { location: data.signedUrl, "cache-control": "private, no-store" } });
});
