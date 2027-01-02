import { runVoiceSummaries } from "@asr/core";
import { bearerOk, serviceRun } from "@/lib/meetings";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Ends voice calls whose page went away and writes their summaries (docs/VOICE-AGENT.md). Kicked when one ends, and by the minute tick. */
export async function POST(request: Request) {
  if (!bearerOk(request, process.env.CRON_SECRET)) return new Response("Unauthorized", { status: 401 });
  return Response.json(await runVoiceSummaries(serviceRun, { startBefore: Date.now() + 60_000 }));
}
