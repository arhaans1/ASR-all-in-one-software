import { botSyncInput, syncMeetingBot } from "@asr/core";
import { botRoute, kickMeetings, serviceRun } from "@/lib/meetings";

export const dynamic = "force-dynamic";

/** The bot says it's alive and what it's in; it gets the meetings to join now and the ones to leave. */
export const POST = botRoute(botSyncInput, async (input) => {
  const { waiting, ...answer } = await serviceRun((tx) => syncMeetingBot(tx, input));
  if (waiting) await kickMeetings();
  return Response.json(answer);
});
