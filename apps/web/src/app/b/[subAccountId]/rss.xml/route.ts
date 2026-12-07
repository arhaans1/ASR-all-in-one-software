import { blogRss, publicBlogIndex } from "@asr/core";
import { getDatabase, withAnon } from "@asr/db";
import { blogBase } from "@/lib/blog";

export const dynamic = "force-dynamic";

/** The blog's RSS feed: its 12 latest live posts. */
export async function GET(_request: Request, { params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const blog = await withAnon(getDatabase(), (tx) => publicBlogIndex(tx, subAccountId)).catch(() => null);
  if (!blog) return new Response("Not found", { status: 404 });
  const { absolute } = await blogBase(subAccountId);
  return new Response(blogRss(blog, absolute), {
    headers: { "content-type": "application/rss+xml; charset=utf-8", "cache-control": "public, max-age=300" },
  });
}
