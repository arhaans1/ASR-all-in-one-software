import { randomBytes } from "node:crypto";
import { encodeFrameContext, FRAME_PARAM, type FrameContext } from "./pages-frame";
import { PAGES_IFRAME_ALLOW, PAGES_IFRAME_SANDBOX } from "./site-html";

/** `&` stays: the values come from the page's own source, where they're already escaped. */
const attr = (s: string) => s.replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const ATTR = /([a-z][\w:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi;
const TAG = /<(meta|link)\b((?:"[^"]*"|'[^']*'|[^>"'])*)>/gi;
/** What link previews, search engines and the browser's tab read. Never http-equiv, scripts or styles. */
const META = /^(?:description|keywords|author|robots|googlebot|theme-color|color-scheme|application-name|(?:og|twitter|fb|article|product|video|music|profile|book|al):[\w:.-]+|facebook-domain-verification|google-site-verification)$/i;
const LINK = /^(?:canonical|alternate|icon|shortcut icon|apple-touch-icon|apple-touch-icon-precomposed|mask-icon|image_src)$/i;

/**
 * The page's own title, description, link preview and icon tags, written again from their values: the shell runs on the
 * app's address, so nothing else of the page's HTML may reach it.
 */
export function shellHead(html: string, title: string): string {
  const end = /<\/head\s*>|<body\b/i.exec(html)?.index ?? Math.min(html.length, 100_000);
  const head = html.slice(0, end).replace(/<!--[\s\S]*?-->|<(script|style|noscript|template|svg)\b[\s\S]*?<\/\1\s*>/gi, "");
  const own = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(head)?.[1]?.trim();
  const out = [`<title>${own ? attr(own) : attr(title.replace(/&/g, "&amp;"))}</title>`];
  for (const m of head.matchAll(TAG)) {
    const a: Record<string, string> = {};
    for (const x of m[2]!.matchAll(ATTR)) a[x[1]!.toLowerCase()] ??= x[2] ?? x[3] ?? x[4] ?? "";
    if (m[1]!.toLowerCase() === "meta") {
      const key = a.property !== undefined ? "property" : "name";
      if (a.content !== undefined && META.test(a[key] ?? "")) out.push(`<meta ${key}="${attr(a[key]!)}" content="${attr(a.content)}">`);
    } else if (LINK.test(a.rel ?? "") && /^(?:https?:\/\/|\/|data:image\/|[\w.-]+(?:[/?#]|$))/i.test(a.href ?? "")) {
      out.push(`<link ${["rel", "href", "type", "sizes", "media", "hreflang", "color"].flatMap((k) => (a[k] !== undefined ? [`${k}="${attr(a[k]!)}"`] : [])).join(" ")}>`);
    }
  }
  return out.join("\n");
}

/**
 * Whether this visit gets the shell. Not when another website frames the page: the pages host may only be framed by the
 * app, so there the page is served as before, in the opaque sandbox.
 */
export function shellAllowed(headers: Headers): boolean {
  return !/^(?:iframe|frame|embed|object)$/.test(headers.get("sec-fetch-dest") ?? "") || headers.get("sec-fetch-site") === "same-origin";
}

/**
 * The page at an app address, with the custom HTML in a full-window frame on the isolated pages host (docs/FUNNELS.md
 * "The pages host"). `path` is the page's path there; the visitor's own query string goes along.
 */
export function pageShell(input: { html: string; title: string; origin: string; path: string; search: string; context: FrameContext; noindex?: boolean; headers?: Record<string, string> }): Response {
  const nonce = randomBytes(16).toString("base64");
  const own = new RegExp(`([?&])${FRAME_PARAM}=[^&]*(&|$)`, "g"); // only ever set here, never by a link
  const search = input.search.replace(own, (_m, a: string, b: string) => (b ? a : ""));
  const src = `${input.origin}${input.path}${search ? `${search}&` : "?"}${FRAME_PARAM}=${encodeFrameContext(input.context)}`;
  // The page asks to go somewhere in the whole window (as it could when it was the window): only its own frame, only http(s).
  const script =
    `(function(){var f=document.getElementById('asr-page'),O=${JSON.stringify(input.origin)};if(location.hash)f.src=f.src+location.hash;` +
    `addEventListener('hashchange',function(){f.contentWindow.postMessage({type:'asr:hash',hash:location.hash||'#'},O)});` +
    `addEventListener('message',function(e){var m=e.data,u;if(e.source!==f.contentWindow||e.origin!==O||!m||m.type!=='asr:navigate'||typeof m.url!=='string')return;` +
    `try{u=new URL(m.url,location.href)}catch(x){return}if(u.protocol==='https:'||u.protocol==='http:')location.href=u.href})})();`;
  const body = `<!doctype html>
<html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
${shellHead(input.html, input.title)}${input.noindex ? '\n<meta name="robots" content="noindex">' : ""}
<style nonce="${nonce}">html,body{margin:0;height:100%;overflow:hidden}iframe{position:fixed;inset:0;width:100%;height:100%;border:0}</style></head>
<body><iframe id="asr-page" title="${attr(input.title.replace(/&/g, "&amp;"))}" src="${attr(src.replace(/&/g, "&amp;"))}" sandbox="${PAGES_IFRAME_SANDBOX}" allow="${PAGES_IFRAME_ALLOW}" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>
<script nonce="${nonce}">${script}</script></body></html>`;
  return new Response(body, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      // Its own script and style only. Frames: the page, and where the page's own scripts take it.
      "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; img-src * data:; frame-src https: ${input.origin}; base-uri 'none'; form-action 'none'`,
      "x-content-type-options": "nosniff",
      "referrer-policy": "strict-origin-when-cross-origin",
      "cache-control": "no-store",
      ...(input.noindex ? { "x-robots-tag": "noindex" } : {}),
      ...input.headers,
    },
  });
}
