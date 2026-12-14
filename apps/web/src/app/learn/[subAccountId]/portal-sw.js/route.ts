import { portalBase, portalHome } from "@/lib/portal-base";

/**
 * The member portal's own service worker (docs/COURSES.md "Install the portal as an app"), registered by the portal's
 * "Install app" with the portal as its scope: "/learn/<account>" (or "/learn/<address name>") on the app's address, "/"
 * on the account's portal domain, where the proxy brings "/portal-sw.js" here. Service-Worker-Allowed lets that scope
 * be the portal's home itself (no trailing slash), so it never takes over the team app or anything else on the host.
 * It stores nothing: every page comes from the network, with a plain offline notice when there's no connection.
 */
const SCRIPT = `// The member portal's service worker: nothing is stored, pages always come from the network.
const OFFLINE = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>You\\'re offline</title><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font-family:system-ui,sans-serif;background:#f6f6f8;color:#0b0b10;text-align:center;padding:24px}button{margin-top:16px;border:0;border-radius:999px;padding:10px 18px;font:inherit;background:#0b0b10;color:#fff}</style></head><body><main><h1 style="font-size:20px">You\\'re offline</h1><p style="color:#0b0b1099">Check your connection and try again.</p><button onclick="location.reload()">Try again</button></main></body></html>';
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET" || req.mode !== "navigate") return;
  event.respondWith(fetch(req).catch(() => new Response(OFFLINE, { status: 503, headers: { "content-type": "text/html; charset=utf-8" } })));
});
`;

export async function GET(_req: Request, { params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(subAccountId)) return new Response("Not found", { status: 404 });
  return new Response(SCRIPT, {
    headers: {
      "content-type": "text/javascript; charset=utf-8",
      // Browsers check for a new version on every visit; never cached by the CDN (the allowed scope depends on the address).
      "cache-control": "no-cache, private",
      "service-worker-allowed": portalHome(await portalBase(subAccountId)),
    },
  });
}
