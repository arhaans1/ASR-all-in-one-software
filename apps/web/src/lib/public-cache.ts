import { domainCacheTag, siteCacheTag } from "@asr/core/public-cache";
import { revalidateTag, unstable_cache } from "next/cache";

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

/** After publishing, unpublishing or editing what a client account's live pages show. */
export const purgeAccountPages = (subAccountId: string) => purgePublicCache([siteCacheTag(subAccountId)]);

export { domainCacheTag, siteCacheTag };
