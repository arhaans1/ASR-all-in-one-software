/**
 * The worker's HTTP API (called only by the app, with WHATSAPP_WORKER_SECRET as a bearer token):
 *   GET  /health                       no auth
 *   POST /sessions/:channelId/start    start linking: returns { status, qr, phone, error }
 *   GET  /sessions/:channelId          current status and QR
 *   POST /sessions/:channelId/logout   unlink and forget
 *   POST /sessions/:channelId/send     { to, text } → { id }
 *   POST /sessions/:channelId/send-files { to, text, files: [{ url, filename, contentType }] } → { id }
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import type { FileLink, SessionManager } from "./sessions";
import type { WorkerStore } from "./store";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function authorized(req: IncomingMessage, secret: string) {
  const header = req.headers.authorization ?? "";
  const given = Buffer.from(header.startsWith("Bearer ") ? header.slice(7) : "");
  const want = Buffer.from(secret);
  return given.length === want.length && timingSafeEqual(given, want);
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 64_000) throw new Error("Too much data");
    chunks.push(c as Buffer);
  }
  return chunks.length ? (JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>) : {};
}

const send = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
};

export function workerServer(manager: SessionManager, store: WorkerStore, secret: string) {
  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://worker");
      if (req.method === "GET" && url.pathname === "/health") return send(res, 200, { ok: true });
      if (!authorized(req, secret)) return send(res, 401, { error: "Unauthorized" });
      const m = url.pathname.match(/^\/sessions\/([^/]+)(?:\/(start|logout|send|send-files))?$/);
      if (!m || !UUID.test(m[1]!)) return send(res, 404, { error: "Not found" });
      const channelId = m[1]!.toLowerCase();
      const action = m[2];
      if (req.method === "GET" && !action) return send(res, 200, manager.snapshot(channelId));
      if (req.method !== "POST") return send(res, 405, { error: "Method not allowed" });
      if (action === "start") {
        // Only channels the app created (kind whatsapp_qr) can be started.
        if (!(await store.channels()).some((c) => c.id === channelId)) return send(res, 404, { error: "Unknown WhatsApp (QR) channel" });
        return send(res, 200, await manager.start(channelId));
      }
      if (action === "logout") {
        await manager.logout(channelId);
        return send(res, 200, { ok: true });
      }
      if (action === "send") {
        const body = await readJson(req);
        const to = String(body.to ?? "");
        const text = String(body.text ?? "");
        if (!text.trim() || text.length > 4096) return send(res, 422, { error: "Write a message (up to 4096 characters)." });
        try {
          return send(res, 200, { id: await manager.send(channelId, to, text) });
        } catch (error) {
          return send(res, 409, { error: (error as Error).message });
        }
      }
      if (action === "send-files") {
        const body = await readJson(req);
        const to = String(body.to ?? "");
        const text = String(body.text ?? "");
        const files = Array.isArray(body.files) ? (body.files as Record<string, unknown>[]) : [];
        if (text.length > 1024) return send(res, 422, { error: "A caption can be up to 1024 characters." });
        if (files.length < 1 || files.length > 5) return send(res, 422, { error: "Attach between 1 and 5 files." });
        const links: FileLink[] = files.map((f) => ({ url: String(f?.url ?? ""), filename: String(f?.filename ?? "file").slice(0, 200), contentType: String(f?.contentType ?? "") }));
        try {
          return send(res, 200, { id: await manager.sendFiles(channelId, to, text, links) });
        } catch (error) {
          return send(res, 409, { error: (error as Error).message });
        }
      }
      return send(res, 404, { error: "Not found" });
    } catch (error) {
      console.error("[wa] request failed", error);
      return send(res, 500, { error: "Something went wrong in the WhatsApp worker." });
    }
  });
}
