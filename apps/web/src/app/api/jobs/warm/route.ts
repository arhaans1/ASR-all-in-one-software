import { publicWarmAllUrls } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { timingSafeEqual } from "node:crypto";
import { warmUrls } from "@/lib/public-cache";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

function authorized(request: Request) {
  const secret = process.env.CRON_SECRET;
  const got = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  return !!secret && got.length === secret.length && timingSafeEqual(Buffer.from(got), Buffer.from(secret));
}

/**
 * Warms every client account's live pages once (docs/FUNNELS.md "Speed"): started by the first tick after a deploy,
 * because a new deployment's edge cache starts empty. Called with `Authorization: Bearer $CRON_SECRET`.
 *
 * Pages only: their cached copies (ISR) serve every edge location, so one request here saves every first visitor the
 * render. Image and font copies are kept by each edge location on its own, so asking for them from here only filled
 * the one near this function; with many deploys a day those requests were most of /cdn/img's traffic, all misses,
 * and each also ran a function (and /api/thumb a resize). Visitors' own first requests fill their location instead.
 */
export async function POST(request: Request) {
  if (!authorized(request)) return new Response("Unauthorized", { status: 401 });
  const started = Date.now();
  const urls = await withService(getDatabase(), (tx) => publicWarmAllUrls(tx, 500, process.env.APP_URL)).catch(() => [] as string[]);
  const done = await warmUrls(urls, fetch, { parallel: 6, budgetMs: 270_000, assets: false });
  return Response.json({ urls: urls.length, warmed: done, ms: Date.now() - started });
}
