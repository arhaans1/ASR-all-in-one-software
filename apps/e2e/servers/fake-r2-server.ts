/** Cloudflare R2 for the end-to-end tests: packages/core/test/fake-r2.ts over HTTP, for the app, the Drive worker and the browser (CORS as docs/R2.md sets it). */
import { createServer } from "node:http";
import { FakeR2 } from "../../../packages/core/test/fake-r2";

export function startR2(port: number) {
  const r2 = new FakeR2();
  // Tests can hold parts back to look at an upload on its way: /__hold?after=3 lets three parts of new uploads in.
  let after = Infinity;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://localhost:${port}`);
    const cors = { "access-control-allow-origin": String(req.headers.origin ?? "*"), "access-control-allow-methods": "GET, PUT, HEAD", "access-control-allow-headers": "*", "access-control-expose-headers": "ETag" };
    try {
      if (url.pathname === "/__hold") {
        after = Number(url.searchParams.get("after") ?? Infinity) || Infinity;
        return void res.end("ok");
      }
      if (url.pathname === "/__calls") return void res.end(JSON.stringify(r2.calls));
      if (req.method === "OPTIONS") return void res.writeHead(204, cors).end();
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      // A public file at its public address (no signature), as Cloudflare's CDN serves it.
      const open = req.method === "GET" && url.pathname.startsWith("/asr-public/") && !url.search;
      const headers = new Headers(Object.entries(req.headers).map(([k, v]) => [k, String(v)] as [string, string]));
      if (open) headers.set("authorization", "AWS4-HMAC-SHA256 public");
      if (req.method === "PUT" && Number(url.searchParams.get("partNumber") ?? 0) > after && url.searchParams.has("X-Amz-Signature")) return; // Never answers.
      const a = await r2.handle(req.method ?? "GET", url.toString(), headers, Buffer.concat(chunks));
      res.writeHead(a.status, { ...cors, ...a.headers });
      res.end(a.body && req.method !== "HEAD" ? a.body : undefined);
    } catch (error) {
      console.error("[e2e] fake R2", error);
      res.writeHead(500, cors).end();
    }
  });
  server.listen(port);
  return {
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
