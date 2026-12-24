import { runCallTranscripts } from "@asr/core";
import { getDatabase, withService, type UserTx } from "@asr/db";
import { timingSafeEqual } from "node:crypto";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

function authorized(request: Request) {
  const secret = process.env.CRON_SECRET;
  const got = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  return !!secret && got.length === secret.length && timingSafeEqual(Buffer.from(got), Buffer.from(secret));
}

/**
 * Puts finished call recordings together and transcribes them (docs/COMM-HUB.md "Call recordings"). Kicked when a
 * recording ends, on Retry, and by the minute tick when any wait.
 */
export async function POST(request: Request) {
  if (!authorized(request)) return new Response("Unauthorized", { status: 401 });
  const run = <T,>(fn: (tx: UserTx) => Promise<T>) => withService(getDatabase(), fn);
  return Response.json(await runCallTranscripts(run, { startBefore: Date.now() + 60_000, deadline: Date.now() + 280_000 }));
}
