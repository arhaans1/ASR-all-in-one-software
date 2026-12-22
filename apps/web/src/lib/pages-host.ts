import { NextResponse, type NextRequest } from "next/server";
import { appMainOrigin } from "./pages-origin";
import { SITE_SANDBOX } from "./site-html";
import { pageVisit } from "./tracker";

const ID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const APP_PAGE = new RegExp(`^/p/${ID}/[a-z0-9-]{1,64}/?$`);
const SITE_PAGE = new RegExp(`^/site/${ID}/[a-z0-9-]{1,64}$`);
const PREVIEW = new RegExp(`^/preview/${ID}/${ID}/html$`, "i");

/** Everything the pages host answers besides pages and previews: what custom HTML calls or embeds, and static files. */
const PUBLIC = [
  /^\/(?:f|book|pay|chat)\/[^/]/,
  /^\/api\/(?:forms|book|pay|track|chat)\/[^/]/,
  /^\/api\/(?:geo|thumb|font|font\/css|page-frame)$/,
  /^\/(?:forms|booking|chat)\.js$/,
  /^\/(?:_next|_asr|_img|_font|brand)\//,
  /^\/[a-z0-9-]+\.(?:svg|png|ico|webp)$/,
];

const blocked = () => new NextResponse("Not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" } });

/**
 * A request on the isolated pages host (docs/FUNNELS.md "The pages host"). An allowlist: anything else is a 404, so the
 * app, its sign-in and its APIs are never served there, and nothing here reads or sets a session. Null: a public form,
 * booking or checkout page the proxy goes on to serve as on any address (it answers those before its session check),
 * then passed through `pagesHostEmbed`.
 */
export function pagesHostResponse(request: NextRequest, host: string): NextResponse | null {
  const p = request.nextUrl.pathname;
  // A page's script that went to another page's app address inside the frame: that page, on the app.
  if (APP_PAGE.test(p)) {
    const app = appMainOrigin();
    return app ? NextResponse.redirect(`${app}${p}${request.nextUrl.search}`, 307) : blocked();
  }
  // The visit's tracking comes with the frame's address; without it (a page reached inside the frame) it's a new visit.
  if (SITE_PAGE.test(p)) return NextResponse.next({ request: { headers: pageVisit(request, host).headers } });
  if (PREVIEW.test(p)) return request.nextUrl.searchParams.has("pt") ? NextResponse.next() : blocked();
  if (!PUBLIC.some((re) => re.test(p))) return blocked();
  return /^\/(?:f|book|pay|chat)\//.test(p) ? null : NextResponse.next();
}

/**
 * A form, booking or chat inside a custom page: no cookies, and the opaque sandbox it had before there was a pages host.
 * All accounts' pages share this origin, so what these keep in storage (a chat's token) or have typed into them stays out
 * of another page's reach. Checkouts keep a real origin: payment windows need one, and they store nothing.
 */
export function pagesHostEmbed(request: NextRequest, response: NextResponse): NextResponse {
  response.headers.delete("set-cookie");
  if (!request.nextUrl.pathname.startsWith("/pay/")) response.headers.set("content-security-policy", SITE_SANDBOX);
  return response;
}
