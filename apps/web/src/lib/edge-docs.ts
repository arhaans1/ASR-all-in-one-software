import { AB_COOKIE } from "./edge-routes";

// Small documents served from the edge cache for a client domain's page visits (app/cdn/site).

const attr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
const js = (s: string) => JSON.stringify(s).replace(/</g, "\\u003c");

/** Sends the browser on to `to`, keeping the visit's query string and # when `to` has none. */
export function movedDocument(to: string, permanent: boolean) {
  return (
    `<!doctype html><html><head><meta charset="utf-8"><meta name="robots" content="noindex"><link rel="canonical" href="${attr(to)}">` +
    `<script>(function(){var t=${js(to)};try{var u=new URL(t,location.href);if(!u.search&&location.search)u.search=location.search;if(!u.hash&&location.hash)u.hash=location.hash;location.replace(u.href)}catch(e){location.replace(t)}})()</script>` +
    `<meta http-equiv="refresh" content="1;url=${attr(to)}"><title>${permanent ? "Moved" : "Redirecting"}</title></head><body></body></html>`
  );
}

/** A split test's page: the first view sets the cookie for this address and loads it again, through the proxy. */
export function abScript(path: string) {
  return (
    `<script>(function(){var c=${js(AB_COOKIE)};if(new RegExp('(?:^|; *)'+c+'=').test(document.cookie))return;` +
    `document.cookie=c+'=1; Path='+${js(path)}+'; Max-Age=2592000; SameSite=Lax'+(location.protocol==='https:'?'; Secure':'');` +
    // Only when the browser kept it (cookies off: stay on this version rather than reloading forever).
    `if(new RegExp('(?:^|; *)'+c+'=').test(document.cookie))location.replace(location.href)})()</script>`
  );
}
