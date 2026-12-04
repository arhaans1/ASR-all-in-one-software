/**
 * The social planner's publisher (docs/SOCIAL.md): every 30 seconds, publish the Facebook and Instagram posts that are
 * due. The work is in @asr/core (runSocialPublishing); claims are locked in the database, so a second runner (or the
 * app's "Post now") never publishes the same post twice. SOCIAL_PUBLISHER=off turns it off.
 */
import { runSocialInsights, runSocialOutbox, runSocialPublishing } from "@asr/core";
import { getDatabase, withService, type Database } from "@asr/db";

export function startSocialPublisher(
  opts: { db?: Database; everyMs?: number; publish?: typeof runSocialPublishing; outbox?: typeof runSocialOutbox; insights?: typeof runSocialInsights; insightsEveryMs?: number } = {},
) {
  if (process.env.SOCIAL_PUBLISHER === "off") {
    console.log("[social] publisher is off");
    return () => {};
  }
  const run = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(opts.db ?? getDatabase(), fn);
  const publish = opts.publish ?? runSocialPublishing;
  const outbox = opts.outbox ?? runSocialOutbox;
  const insights = opts.insights ?? runSocialInsights;
  const insightsEvery = opts.insightsEveryMs ?? 5 * 60_000;
  let lastInsights = 0;
  let busy = false;
  let stopped = false;
  const tick = async () => {
    if (busy || stopped) return;
    busy = true;
    try {
      // Keep going while there's a full batch, so a burst of posts doesn't wait a cycle per 10.
      for (let i = 0; i < 5 && !stopped; i++) {
        const r = await publish(run, { limit: 10 });
        if (r.claimed) console.log(`[social] claimed ${r.claimed}: ${r.posted} posted, ${r.waiting} waiting, ${r.retrying} to retry, ${r.failed} failed`);
        if (r.claimed < 10) break;
      }
    } catch (error) {
      console.error("[social] publishing pass failed:", error instanceof Error ? error.message : "error");
    }
    // Stage 2: replies and DMs Meta was too busy for, and insights (the app's every-minute tick does this too).
    try {
      const o = await outbox(run);
      if (o.claimed) console.log(`[social] outbox: ${o.sent} sent, ${o.queued} to retry, ${o.failed} failed`);
      if (!stopped && Date.now() - lastInsights >= insightsEvery) {
        lastInsights = Date.now();
        const r = await insights(run, { limit: 20 });
        if (r.posts || r.accounts) console.log(`[social] insights: ${r.posts} posts, ${r.accounts} accounts${r.rateLimited ? " (rate limited)" : ""}`);
      }
    } catch (error) {
      console.error("[social] outbox / insights pass failed:", error instanceof Error ? error.message : "error");
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(() => void tick(), opts.everyMs ?? 30_000);
  void tick();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
