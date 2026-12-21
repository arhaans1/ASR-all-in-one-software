/**
 * The worker's HTTP API (called only by the app, with WHATSAPP_WORKER_SECRET as a bearer token):
 *   GET  /health                       no auth
 *   POST /sessions/:channelId/start    start linking: returns { status, qr, phone, error }
 *   GET  /sessions/:channelId          current status and QR
 *   POST /sessions/:channelId/logout   unlink and forget
 *   GET  /sessions/:channelId/groups   the groups the number is in → { groups: [{ jid, name, size }] }
 *   GET  /sessions/:channelId/retries  what happened to recipients' retry receipts (newest first; ids, no numbers)
 *                                      → { baileysRetryPatched, events: [{ at, step, id, detail }] } (retry-log.ts)
 *   POST /sessions/:channelId/send     { to, text } → { id }   (to: a phone with country code, or a group id …@g.us)
 *   POST /sessions/:channelId/send-files { to, text, files: [{ url, filename, contentType }] } → { id }
 *   POST /sessions/:channelId/media    { kind, raw, maxBytes } → the incoming file's bytes (413 too big, 410 gone)
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { baileysRetryPatched } from "./retry-log";
import { baileysDownload, openMediaRef, type FileLink, type MediaDownloader, type MediaKind, type SessionManager } from "./sessions";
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

// A failed send is logged with WhatsApp's own code (e.g. "bad-request" 400, 463 for a missing privacy token) so the
// cause shows in the server's logs. Never the number or the message.
function logSendError(channelId: string, error: unknown) {
  const e = error as { message?: string; output?: { statusCode?: number }; data?: unknown };
  const code = e.output?.statusCode ?? (e.data as { attrs?: { code?: string } } | undefined)?.attrs?.code;
  console.error("[wa] send failed", channelId, e.message ?? String(error), code ?? "");
}

export function workerServer(manager: SessionManager, store: WorkerStore, secret: string, download: MediaDownloader = baileysDownload) {
  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://worker");
      if (req.method === "GET" && url.pathname === "/health") return send(res, 200, { ok: true });
      if (!authorized(req, secret)) return send(res, 401, { error: "Unauthorized" });
      const m = url.pathname.match(/^\/sessions\/([^/]+)(?:\/(start|logout|send|send-files|media|groups|retries))?$/);
      if (!m || !UUID.test(m[1]!)) return send(res, 404, { error: "Not found" });
      const channelId = m[1]!.toLowerCase();
      const action = m[2];
      if (req.method === "GET" && !action) return send(res, 200, manager.snapshot(channelId));
      if (req.method === "GET" && action === "retries") return send(res, 200, { baileysRetryPatched: baileysRetryPatched(), events: manager.retries.list(channelId) });
      if (req.method === "GET" && action === "groups") {
        try {
          return send(res, 200, { groups: await manager.groups(channelId) });
        } catch (error) {
          return send(res, 409, { error: (error as Error).message });
        }
      }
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
          logSendError(channelId, error);
          return send(res, 409, { error: (error as Error).message });
        }
      }
      if (action === "media") {
        const body = await readJson(req);
        const kind = String(body.kind ?? "") as MediaKind;
        if (!["image", "video", "audio", "document", "sticker"].includes(kind)) return send(res, 422, { error: "Unknown kind of file" });
        const message = openMediaRef(String(body.raw ?? ""));
        if (!message) return send(res, 410, { error: "That file reference can't be opened." });
        const maxBytes = Math.min(Math.max(Number(body.maxBytes) || 0, 1), 16 * 1024 * 1024);
        let data: Buffer | "tooBig";
        try {
          data = await download(message, kind, maxBytes);
        } catch (error) {
          // WhatsApp keeps media for a limited time; an expired file answers 404/410.
          const status = (error as { output?: { statusCode?: number }; status?: number }).output?.statusCode ?? (error as { status?: number }).status;
          if (status === 404 || status === 410) return send(res, 410, { error: "WhatsApp no longer has that file." });
          console.error("[wa] media download failed", (error as Error).message);
          return send(res, 502, { error: "Couldn't download the file from WhatsApp." });
        }
        if (data === "tooBig") return send(res, 413, { error: "The file is too big." });
        res.writeHead(200, { "content-type": "application/octet-stream", "content-length": String(data.length), "cache-control": "no-store" });
        return res.end(data);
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
          logSendError(channelId, error);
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
