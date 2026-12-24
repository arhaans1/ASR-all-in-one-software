import { FILES_DISALLOW } from "@asr/core/site-redirects";

export const dynamic = "force-static";

/** The app's own robots.txt (also agencies' app addresses and portal domains; clients' page domains have their own: site-files). */
export function GET() {
  return new Response(`User-agent: *\n${FILES_DISALLOW}\n`, { headers: { "content-type": "text/plain; charset=utf-8" } });
}
