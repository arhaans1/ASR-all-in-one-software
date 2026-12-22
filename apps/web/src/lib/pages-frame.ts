import { resolveAppDomain } from "@asr/core";
import { resolveDomain } from "@asr/core/domains";
import { COOKIE, decodeFields, encodeFields, type TrackingValues } from "@asr/core/tracking";
import { getDatabase, withAnon } from "@asr/db";
import { isAppHost } from "./hosts";
import { appMainOrigin, configuredAppHosts, isPagesHost } from "./pages-origin";

/**
 * A custom HTML page inside its frame on the isolated pages host (docs/FUNNELS.md "The pages host"): what the page around
 * it passes along, who may frame it, and the small script that makes the page act as if it were at its own address.
 */

/** On the frame's address: the page's own address and referrer, then the visit's tracking (the app host's cookies). */
export const FRAME_PARAM = "asr_fr";
/** Addresses longer than this risk being refused on the way; then only the ids that matter most go along. */
const MAX_PARAM = 7000;

export type FrameContext = { url: string; referrer: string; fields: TrackingValues };

export function encodeFrameContext(ctx: FrameContext): string {
  const page = Buffer.from(JSON.stringify([ctx.url.slice(0, 2000), ctx.referrer.slice(0, 1000)])).toString("base64url");
  const full = `${page}.${encodeFields(ctx.fields)}`;
  if (full.length <= MAX_PARAM) return full;
  const ids = Object.fromEntries(["visitor_id", "session_id", COOKIE.fbc.slice(1), COOKIE.fbp.slice(1)].flatMap((k) => (ctx.fields[k] ? [[k, ctx.fields[k]]] : [])));
  return `${page}.${encodeFields(ids)}`;
}

/** Only what a browser could send anyway: nothing here is trusted (parents are checked by `trustedParent`). */
export function decodeFrameContext(raw: string | null): FrameContext | null {
  const [page, fields] = (raw ?? "").split(".");
  if (!page || page.length > 8000) return null;
  try {
    const v = JSON.parse(Buffer.from(page, "base64url").toString("utf8")) as unknown;
    if (!Array.isArray(v) || typeof v[0] !== "string" || !/^https?:$/.test(new URL(v[0]).protocol)) return null;
    return { url: v[0], referrer: typeof v[1] === "string" && /^https?:\/\//.test(v[1]) ? v[1] : "", fields: decodeFields(fields) };
  } catch {
    return null;
  }
}

/** The origin a visitor's request was made to, port included. */
export function visitOrigin(headers: Headers): string {
  const host = (headers.get("x-forwarded-host") ?? headers.get("host") ?? "").split(",")[0]!.trim().toLowerCase();
  const local = /^(?:[a-z0-9-]+\.)?localhost(?::|$)|^127\.0\.0\.1(?::|$)/.test(host);
  return `${headers.get("x-forwarded-proto")?.split(",")[0]!.trim() || (local ? "http" : "https")}://${host}`;
}

const parentCache = new Map<string, { value: "app" | "client" | null; expires: number }>();
/**
 * An address' origin when it may frame content on the pages host: the app's hosts, agencies' own app domains and, with
 * `clients`, clients' verified domains. Null for anything else.
 */
export async function trustedParent(address: string | null | undefined, options: { clients?: boolean } = {}): Promise<string | null> {
  let u: URL;
  try {
    u = new URL(address ?? "");
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  if (!/^https?:$/.test(u.protocol) || isPagesHost(host)) return null;
  if (isAppHost(host)) return u.origin;
  if (u.protocol !== "https:") return null;
  const hit = parentCache.get(host);
  let kind = hit && hit.expires > Date.now() ? hit.value : undefined;
  if (kind === undefined) {
    try {
      kind = await withAnon(getDatabase(), async (tx) => ((await resolveAppDomain(tx, host)) ? "app" : (await resolveDomain(tx, host)) ? "client" : null));
    } catch {
      return null; // not remembered: the next visit asks again
    }
    if (parentCache.size > 5000) parentCache.clear();
    parentCache.set(host, { value: kind, expires: Date.now() + 60_000 });
  }
  return kind === "app" || (kind === "client" && options.clients) ? u.origin : null;
}

/** The origins that may frame a response on the pages host: the app's own, and this visit's parent once checked. */
export function frameParents(parent: string | null): string[] {
  const own = [appMainOrigin(), ...configuredAppHosts().map((h) => `https://${h}`)].filter((o): o is string => !!o && /^https?:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(o));
  return [...new Set(parent ? [...own, parent] : own)];
}

/** Where a booking or checkout made from the pages host belongs (emails and return links): the page's own address. */
export async function visitorOrigin(headers: Headers, pageUrl?: string | null): Promise<string> {
  const origin = visitOrigin(headers);
  if (!isPagesHost(new URL(origin).hostname)) return origin;
  return (await trustedParent(pageUrl)) ?? appMainOrigin() ?? origin;
}

const scriptJson = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");

/**
 * localStorage and sessionStorage in memory, for this page only: every account's pages share the pages host's origin, so
 * what one keeps there (the tracker's hashed contact details, a contact link) another could read.
 */
export const PRIVATE_STORAGE =
  `['localStorage','sessionStorage'].forEach(function(n){var m=new Map(),s={getItem:function(k){k=String(k);return m.has(k)?m.get(k):null},setItem:function(k,v){m.set(String(k),String(v))},removeItem:function(k){m.delete(String(k))},` +
  `clear:function(){m.clear()},key:function(i){return Array.from(m.keys())[i]||null}};Object.defineProperty(s,'length',{get:function(){return m.size}});try{Object.defineProperty(window,n,{configurable:true,get:function(){return s}})}catch(e){}});`;

/**
 * First in a page on the pages host. `window.asrFrame`: `url` (the page's own address, for tracking), `out(href)` (where
 * a link goes outside the frame) and `go(href)` (goes there in the whole window). Links and plain forms go to the page's
 * own site in the whole window, as they do when a page isn't framed; so does a script's `location.href = …` where the
 * browser can tell (the Navigation API), else that opens inside the frame. `#anchors` stay in the page.
 */
export function pageFrameScript(ctx: { url: string; referrer: string }): string {
  return (
    `<script data-asr-frame>${PRIVATE_STORAGE}(function(w,d,c){var L=w.location,H=new URL(c.u),framed=w.parent!==w;` +
    // The page sees its address as visitors typed it, without the frame's own parameter.
    `try{if(/[?&]${FRAME_PARAM}=/.test(L.search)){var s=L.search.replace(/([?&])${FRAME_PARAM}=[^&]*(&|$)/,function(m,a,b){return b?a:''});history.replaceState(history.state,'',L.pathname+s+L.hash)}}catch(e){}` +
    `if(framed)try{Object.defineProperty(d,'referrer',{configurable:true,get:function(){return c.r}})}catch(e){}` +
    `function out(h){var u;try{u=new URL(h,d.baseURI)}catch(e){return null}if(u.protocol!=='https:'&&u.protocol!=='http:')return null;if(u.origin!==L.origin)return u.href;` +
    `return H.origin+u.pathname.replace(/^\\/site\\//,'/p/')+u.search+u.hash}` +
    `function here(h){try{var u=new URL(h,d.baseURI);return u.hash&&u.origin===L.origin&&u.pathname===L.pathname&&u.search===L.search}catch(e){return false}}` +
    `function go(h){var u=out(h);if(!u)return false;if(framed)w.parent.postMessage({type:'asr:navigate',url:u},'*');else L.href=u;return true}` +
    `w.asrFrame={url:c.u,out:out,go:go};` +
    `function base(){var b=d.querySelector('base[target]');return b?b.getAttribute('target'):''}` +
    // A target that names a frame of this page stays; new tabs stay new tabs; everything else is the whole window.
    `function aim(el,own){var t=String(own||base()||'').toLowerCase();if(!t||t==='_self'||t==='_parent')el.setAttribute('target','_top')}` +
    `function named(t){try{return !!t&&t.charAt(0)!=='_'&&!!d.querySelector('iframe[name="'+CSS.escape(t)+'"]')}catch(e){return false}}` +
    // Last (on window, after the page's own handlers), so a page that handles a click or submit itself is left alone.
    `function click(e){if(e.defaultPrevented)return;var p=e.composedPath?e.composedPath():[e.target],a=null;for(var i=0;i<p.length;i++)if(p[i]&&/^(A|AREA)$/.test(p[i].tagName||'')&&p[i].href){a=p[i];break}` +
    `if(!a||a.hasAttribute('download')||named(a.getAttribute('target'))||here(a.href))return;var u=out(a.href);if(!u)return;if(u!==a.href)a.href=u;aim(a,a.getAttribute('target'))}` +
    `w.addEventListener('click',click);w.addEventListener('auxclick',click);` +
    `w.addEventListener('submit',function(e){if(e.defaultPrevented)return;var f=e.target,b=e.submitter;if(!f||f.tagName!=='FORM')return;var bt=b&&b.getAttribute('formtarget');` +
    `if(String((b&&b.getAttribute('formmethod'))||f.getAttribute('method')||'').toLowerCase()==='dialog'||named(bt||f.getAttribute('target')))return;` +
    `if(b&&b.getAttribute('formaction')){var x=out(b.getAttribute('formaction'));if(x)b.setAttribute('formaction',x)}` +
    `var u=out(f.getAttribute('action')||L.href);if(!u)return;f.setAttribute('action',u);if(bt)aim(b,bt);else aim(f,f.getAttribute('target'))});` +
    `if(framed){w.addEventListener('message',function(e){var m=e.data;if(e.source===w.parent&&m&&m.type==='asr:hash'&&typeof m.hash==='string'&&m.hash.charAt(0)==='#')L.hash=m.hash});` +
    `try{w.navigation.addEventListener('navigate',function(e){if(e.defaultPrevented||!e.cancelable||e.hashChange||e.formData||e.downloadRequest!=null||e.destination.sameDocument||!/^(push|replace)$/.test(e.navigationType))return;` +
    `if(out(e.destination.url)){e.preventDefault();go(e.destination.url)}})}catch(e){}}` +
    `})(window,document,${scriptJson({ u: ctx.url, r: ctx.referrer })});</script>`
  );
}

/** After a plain form post inside the frame: the page around it goes on to the form's own redirect. */
export function frameRedirect(url: string): string {
  let fallback = "";
  try {
    fallback = new URL(url, appMainOrigin() ?? undefined).href;
  } catch {}
  return `<!doctype html><meta charset="utf-8"><title>One moment…</title><script>(function(u,f){if(parent!==window){parent.postMessage({type:'asr:navigate',url:u},'*');setTimeout(function(){location.replace(f)},1500)}else location.replace(f)})(${scriptJson(url)},${scriptJson(fallback || url)})</script>`;
}

/** The frame's context for a request on the pages host, once its page address is checked (else the app's own address). */
export async function requestFrame(request: Request, path: string): Promise<{ context: FrameContext; parents: string[] }> {
  const given = decodeFrameContext(new URL(request.url).searchParams.get(FRAME_PARAM));
  const parent = await trustedParent(given?.url ?? request.headers.get("referer"));
  const context = given && parent ? given : { url: `${parent ?? appMainOrigin() ?? visitOrigin(request.headers)}${path}`, referrer: "", fields: given?.fields ?? {} };
  return { context, parents: frameParents(parent) };
}
