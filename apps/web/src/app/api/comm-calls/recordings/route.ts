import { addCallRecordingPart, CALL_RECORDINGS_BUCKET, callRecordingInput, finishCallRecording, nextRecordingPart, startCallRecording, stopCallRecording, UserFacingError } from "@asr/core";
import { after } from "next/server";
import { kickCallTranscripts } from "@/lib/call-transcripts";
import { busyAs503 } from "@/lib/database-busy";
import { asUser } from "@/lib/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/** Where the page puts a part: a one-time address made with the person's own session (the bucket's insert rule). */
async function uploadUrl(path: string): Promise<string | null> {
  const { data, error } = await (await createSupabaseServerClient()).storage.from(CALL_RECORDINGS_BUCKET).createSignedUploadUrl(path);
  if (error) console.error("recording upload address failed", error.message);
  return data?.signedUrl ?? null;
}

/**
 * A client call's recording (docs/COMM-HUB.md "Call recordings"), from the page that makes it: start, each part as it's
 * stored (with the address for the next), finish, and Stop from anyone on the agency's side. As the signed-in person:
 * app.comm_recording_* let only the agency's side of that live call in. Same-origin requests only.
 */
export const POST = busyAs503(async (request: Request) => {
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return new Response("Forbidden", { status: 403 });
  const body = callRecordingInput.safeParse(await request.json().catch(() => null));
  if (!body.success) return new Response("Bad request", { status: 400 });
  const i = body.data;
  const json = (v: unknown) => Response.json(v, { headers: { "cache-control": "private, no-store" } });
  try {
    if (i.op === "start") {
      const r = await asUser(async (tx) => {
        const id = await startCallRecording(tx, i);
        return { id, next: id ? await nextRecordingPart(tx, id, i.session, 0) : null };
      });
      return json({ id: r.id, url: r.next ? await uploadUrl(r.next.path) : null });
    }
    if (i.op === "part") {
      const r = await asUser(async (tx) => {
        const s = i.stored ? await addCallRecordingPart(tx, i.id, i.session, i.stored) : null;
        if (s && !s.on) return null;
        const next = await nextRecordingPart(tx, i.id, i.session, i.next ?? 0);
        return next && { path: i.next === null ? null : next.path, stop: next.stop };
      });
      return json({ on: !!r, stop: r?.stop ?? true, url: r?.path ? await uploadUrl(r.path) : null });
    }
    if (i.op === "finish") {
      await asUser((tx) => finishCallRecording(tx, i.id, i.session, i.manual));
      after(() => kickCallTranscripts());
      return json({ ok: true });
    }
    await asUser((tx) => stopCallRecording(tx, i.callId));
    return json({ ok: true });
  } catch (error) {
    if (error instanceof UserFacingError) return Response.json({ error: error.message }, { status: 403 });
    throw error;
  }
});
