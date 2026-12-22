import { requestHost } from "@/lib/hosts";
import { frameParents, PRIVATE_STORAGE, trustedParent } from "@/lib/pages-frame";
import { isPagesHost } from "@/lib/pages-origin";
import { siteHeaders } from "@/lib/site-html";

export const dynamic = "force-dynamic";

const LOADER =
  `<!doctype html><meta charset="utf-8"><title>Preview</title><script>${PRIVATE_STORAGE}addEventListener('message',function h(e){var m=e.data;if(e.source!==parent||!m||m.type!=='asr:frame:doc'||typeof m.html!=='string')return;` +
  `removeEventListener('message',h);document.open();document.write(m.html);document.close()});if(parent!==window)parent.postMessage({type:'asr:frame:ready'},'*')</script>`;

/**
 * An empty frame on the isolated pages host, filled by the page around it (components/embed-frame.tsx): custom code
 * sections and HTML previews with a video player, which needs a real origin that is never the app's. Only the app, agencies'
 * app domains and clients' verified domains may frame it.
 */
export async function GET(request: Request) {
  if (!isPagesHost(requestHost(request.headers))) return new Response("Not found", { status: 404 });
  const parents = frameParents(await trustedParent(request.headers.get("referer"), { clients: true }));
  return new Response(LOADER, { headers: siteHeaders({ "cache-control": "private, max-age=300", vary: "Referer" }, { pagesHost: true, parents }) });
}
