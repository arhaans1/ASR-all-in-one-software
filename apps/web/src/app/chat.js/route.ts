import { chatScript } from "@asr/core";
import { requestHost } from "@/lib/hosts";

export const dynamic = "force-dynamic";

/** The website chat loader (docs/CONVERSATIONS.md "Chat widget"). Public, cached for 5 minutes. */
export function GET(request: Request) {
  const host = requestHost(request.headers);
  const url = new URL(request.url);
  const local = host === "localhost" || host === "127.0.0.1";
  const origin = host ? `${local ? url.protocol : "https:"}//${host}${local && url.port ? `:${url.port}` : ""}` : (process.env.APP_URL ?? "").replace(/\/+$/, "");
  return new Response(chatScript(origin), {
    headers: {
      "content-type": "application/javascript; charset=utf-8",
      "cache-control": "public, max-age=300, s-maxage=300",
      "access-control-allow-origin": "*",
      "x-content-type-options": "nosniff",
    },
  });
}
