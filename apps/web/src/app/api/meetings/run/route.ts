import { runMeetings } from "@asr/core";
import { bearerOk, serviceRun } from "@/lib/meetings";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Transcribes and sums up finished meetings (docs/NOTETAKER.md). Kicked when one ends, on Retry, and by the minute tick. */
export async function POST(request: Request) {
  if (!bearerOk(request, process.env.CRON_SECRET)) return new Response("Unauthorized", { status: 401 });
  return Response.json(await runMeetings(serviceRun, { startBefore: Date.now() + 60_000, deadline: Date.now() + 280_000 }));
}
