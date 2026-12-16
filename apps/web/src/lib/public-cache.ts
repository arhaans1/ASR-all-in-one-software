import { firstScreenAssets, publicWarmUrls } from "@asr/core";
import { domainCacheTag, siteCacheTag } from "@asr/core/public-cache";
import { getDatabase, withService } from "@asr/db";
import { revalidateTag, unstable_cache } from "next/cache";
import { after } from "next/server";

/**
 * Gives the cached page or answer being rendered its cache tags (and how often it refreshes at the latest), so purging a
 * tag (a change in the database, or publishing) refreshes it. The cached value itself is nothing: only the tags count.
 * docs/FUNNELS.md "Speed".
 */
export async function tagPublicRender(tags: string[], revalidate: number) {
  const unique = [...new Set(tags)];
  await unstable_cache(async () => 1, ["public-render-tags", String(revalidate), ...unique], { tags: unique, revalidate })();
}

/** Purges cached pages and answers now (the next visit renders them fresh). Never throws. */
export function purgePublicCache(tags: string[]) {
  for (const tag of new Set(tags)) {
    try {
      revalidateTag(tag, { expire: 0 });
    } catch (error) {
      console.error("public cache purge failed", tag, error instanceof Error ? error.message : "error");
    }
  }
}

/** After publishing, unpublishing or editing what a client account's live pages show: purged now, then warmed. */
export function purgeAccountPages(subAccountId: string) {
  purgePublicCache([siteCacheTag(subAccountId)]);
  warmAccountPages([subAccountId]);
}

/** Waits this long after a purge before asking for the pages again, so the purge has reached the edge first. */
const WARM_DELAY_MS = 2000;
const WARM_TIMEOUT_MS = 10_000;
const WARM_PARALLEL = 4;

/**
 * After the response (Next's `after`): asks each live page of these client accounts once, through its own domain, so the
 * edge makes a fresh cached copy and the first real visitor gets a HIT instead of paying for the render
 * (docs/FUNNELS.md "Speed"). The request runs no page scripts, so it records no visit. Never throws.
 */
export function warmAccountPages(subAccountIds: string[]) {
  const ids = [...new Set(subAccountIds)];
  if (!ids.length || process.env.NODE_ENV === "test" || process.env.PUBLIC_CACHE_WARM === "off") return;
  try {
    after(async () => {
      await new Promise((r) => setTimeout(r, WARM_DELAY_MS));
      const urls = await withService(getDatabase(), (tx) => publicWarmUrls(tx, ids, 40, process.env.APP_URL)).catch(() => [] as string[]);
      await warmUrls(urls);
    });
  } catch {
    // Outside a request (a script or a test): nothing to warm after.
  }
}

/**
 * Fetches each address once, a few at a time, within the time budget; answers how many pages it asked for. After a
 * page, also the resized images and fonts its first screen shows (from the same domain, so the edge there keeps them),
 * unless `assets` is false (the warm after a deploy, below).
 */
export async function warmUrls(urls: string[], fetcher: typeof fetch = fetch, options: { parallel?: number; budgetMs?: number; assets?: boolean } = {}) {
  const queue = [...urls];
  const until = Date.now() + (options.budgetMs ?? 50_000);
  let done = 0;
  const get = (url: string, accept: string) => fetcher(url, { headers: { "user-agent": "ASR-cache-warm/1.0", accept }, redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(WARM_TIMEOUT_MS) });
  const worker = async () => {
    for (let url = queue.shift(); url && Date.now() < until; url = queue.shift()) {
      try {
        const res = await get(url, "text/html");
        const html = res.ok && (res.headers.get("content-type") ?? "").includes("text/html") ? await res.text() : (await res.body?.cancel(), "");
        for (const asset of options.assets === false ? [] : firstScreenAssets(html)) {
          if (Date.now() >= until) break;
          const a = await get(new URL(asset, url).toString(), "*/*").catch(() => null);
          await a?.body?.cancel().catch(() => undefined);
        }
      } catch {
        // A slow or failing page: the next visitor renders it, as without warming.
      }
      done += 1;
    }
  };
  await Promise.all(Array.from({ length: Math.min(options.parallel ?? WARM_PARALLEL, queue.length) }, worker));
  return done;
}

/** Starts warming every live page (a new deployment's cache is empty); the warm route runs on its own. */
export async function kickDeployWarm(origin: string) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return;
  await fetch(`${origin}/api/jobs/warm`, { method: "POST", headers: { Authorization: `Bearer ${secret}` }, signal: AbortSignal.timeout(1500) }).catch(() => undefined);
}

/** This deployment's id (a new one on every deploy), or "" outside Vercel. */
export const deploymentId = () => process.env.VERCEL_DEPLOYMENT_ID || process.env.VERCEL_URL || "";

export { domainCacheTag, siteCacheTag };
