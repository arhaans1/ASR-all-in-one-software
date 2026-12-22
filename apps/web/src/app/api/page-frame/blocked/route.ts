/** Addresses the isolated pages host never serves (next.config.ts pagesHostRewrites). */
export function GET() {
  return new Response("Not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" } });
}
