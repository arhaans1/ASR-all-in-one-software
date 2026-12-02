import { runAiJobs, sendPlatformEmail } from "@asr/core";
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
 * Runs AI generator jobs (docs/AI-GENERATORS.md): one model call per step, progress saved after
 * each, for up to about 4 minutes. Kicked by the minute tick and right after a job is started.
 */
export async function POST(request: Request) {
  if (!authorized(request)) return new Response("Unauthorized", { status: 401 });
  const run = <T,>(fn: (tx: UserTx) => Promise<T>) => withService(getDatabase(), fn);
  const result = await runAiJobs(run, {
    deadline: Date.now() + 240_000,
    onBudgetWarning: async ({ recipients, spend, cap }) => {
      for (const to of recipients) {
        await sendPlatformEmail({
          to,
          subject: "AI budget at 80%",
          text: `A client account has used $${spend.toFixed(2)} of its $${cap.toFixed(2)} monthly AI budget. New jobs stop at 100%. Review caps in Agency → AI settings.`,
        });
      }
    },
  });
  return Response.json(result);
}
