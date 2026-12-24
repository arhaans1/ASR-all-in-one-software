import { findPublicFile, PUBLIC_FILE_HEADERS, publicFileResponse } from "@asr/core";
import { getDatabase, withAnon } from "@asr/db";

export const dynamic = "force-dynamic";
/** A slow phone gets this long to read a PDF. */
export const maxDuration = 300;

/**
 * A Library document's public link, /files/<token>, and a short link, /f/<code> (proxy.ts rewrites both here;
 * docs/ONBOARDING-REVAMP.md §4 "Public links"). Signed out: app.library_public_file finds the live file, only while its
 * link is on, on every visit (nothing is cached, so turning the link off works at once). Then the PDF or recording
 * itself; types that only download, and big files, go on to a fresh signed link, and images and videos to their public
 * address (packages/core/src/library-public-links.ts). Anything else gets a short "no longer available" page with a 404.
 */
export async function GET(request: Request, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const file = await withAnon(getDatabase(), (tx) => findPublicFile(tx, code));
  if (file) {
    try {
      const response = await publicFileResponse(file, request);
      if (response) return response;
      console.error("public file: missing in storage");
    } catch (error) {
      if (request.signal.aborted) return new Response(null, { status: 499 });
      console.error("public file: couldn't open it", error instanceof Error ? error.message : error);
      return page(503, "This file can't be opened right now", "Please try the link again in a minute.");
    }
  }
  return page(404, "This file is no longer available", "The link may have been turned off by the person who shared it. Please ask them for a new one.");
}

export const HEAD = GET;

function page(status: number, heading: string, text: string) {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${heading}</title><style>
:root{color-scheme:light dark;--bg:#f8fafc;--card:#fff;--ink:#0f172a;--muted:#64748b;--line:#e2e8f0}
@media (prefers-color-scheme:dark){:root{--bg:#0b1120;--card:#111827;--ink:#f1f5f9;--muted:#94a3b8;--line:#1f2937}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:16px;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:420px;width:100%;background:var(--card);border:1px solid var(--line);border-radius:16px;padding:32px 24px;text-align:center}
h1{font-size:20px;margin:12px 0 8px}p{margin:0;color:var(--muted)}svg{color:var(--muted)}
</style></head><body><main><svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="m9.5 12.5 5 5m0-5-5 5"/></svg><h1>${heading}</h1><p>${text}</p></main></body></html>`;
  return new Response(html, { status, headers: { ...PUBLIC_FILE_HEADERS, "content-type": "text/html; charset=utf-8" } });
}
