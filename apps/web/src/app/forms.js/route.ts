import { formsScript } from "@asr/core";
import { requestHost } from "@/lib/hosts";

export const dynamic = "force-dynamic";

/**
 * The forms script for custom pages, pop-ups and embeds (docs/CUSTOM-PAGES.md). Served on the app's address and on
 * clients' own domains (where its form requests stay first-party). Public, cached for 5 minutes.
 */
export function GET(request: Request) {
  const host = requestHost(request.headers);
  const local = host === "localhost" || host === "127.0.0.1";
  const origin = host ? `${local ? new URL(request.url).protocol : "https:"}//${host}${local && new URL(request.url).port ? `:${new URL(request.url).port}` : ""}` : (process.env.APP_URL ?? "").replace(/\/+$/, "");
  return new Response(formsScript(origin), {
    headers: {
      "content-type": "application/javascript; charset=utf-8",
      "cache-control": "public, max-age=300, s-maxage=300",
      "access-control-allow-origin": "*",
      "x-content-type-options": "nosniff",
    },
  });
}
