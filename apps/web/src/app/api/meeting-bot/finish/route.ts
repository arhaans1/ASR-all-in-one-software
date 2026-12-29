import { botFinishInput, finishMeeting } from "@asr/core";
import { botRoute, kickMeetings, serviceRun } from "@/lib/meetings";

export const dynamic = "force-dynamic";

/** The recording is in R2: checked there, listed, and queued for its transcript. */
export const POST = botRoute(botFinishInput, async (input, r2) => {
  const result = await finishMeeting(serviceRun, r2, input);
  if (result !== "ok") return Response.json({ error: result }, { status: result === "gone" ? 409 : 422 });
  await kickMeetings();
  return Response.json({ ok: true });
});
