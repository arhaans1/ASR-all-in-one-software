import { botFailedInput, failMeeting } from "@asr/core";
import { botRoute, serviceRun } from "@/lib/meetings";

export const dynamic = "force-dynamic";

/** The bot couldn't record: the reason people see, and whether it's worth another try. */
export const POST = botRoute(botFailedInput, async (input) => {
  const status = await serviceRun((tx) => failMeeting(tx, input));
  return status ? Response.json({ status }) : Response.json({ error: "gone" }, { status: 409 });
});
