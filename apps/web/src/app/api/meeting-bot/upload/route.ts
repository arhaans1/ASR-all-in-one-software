import { botUploadInput, meetingUploadUrl } from "@asr/core";
import { botRoute, serviceRun } from "@/lib/meetings";

export const dynamic = "force-dynamic";

/** A one-time address for one recording, straight in R2: the sound never passes through the app. 409: not its meeting any more. */
export const POST = botRoute(botUploadInput, async (input, r2) => {
  const to = await meetingUploadUrl(serviceRun, r2, input);
  return to ? Response.json(to) : Response.json({ error: "gone" }, { status: 409 });
});
