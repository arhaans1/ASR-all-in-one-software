/**
 * WhatsApp (QR, unofficial): the client links their own WhatsApp by scanning a QR code, like
 * WhatsApp Web. The always-on worker (apps/worker) holds the session; the app talks to it over
 * HTTP with a shared secret. Env: WHATSAPP_WORKER_URL, WHATSAPP_WORKER_SECRET.
 *
 * Not affiliated with WhatsApp: numbers used this way can be restricted by WhatsApp, especially
 * for bulk or unsolicited messages. The official Cloud API channel stays available.
 */
import { messagingChannels, type UserTx } from "@asr/db";
import { and, eq } from "drizzle-orm";
import { encryptSecret } from "./ai";
import { isPermissionDenied, UserFacingError } from "./errors";

type Fetch = typeof fetch;
export type QrStatus = "connecting" | "qr" | "connected" | "disconnected";
export type WorkerSession = { status: QrStatus; qr: string | null; phone: string | null; error: string | null };

export function workerConfig(env: Record<string, string | undefined> = process.env) {
  const url = env.WHATSAPP_WORKER_URL?.replace(/\/+$/, "");
  const secret = env.WHATSAPP_WORKER_SECRET;
  return url && secret && secret.length >= 24 ? { url, secret } : null;
}

export const whatsappQrConfigured = () => workerConfig() !== null;

async function worker<T>(method: string, path: string, body: unknown, f: Fetch, env?: Record<string, string | undefined>, timeoutMs = 20_000): Promise<T> {
  const cfg = workerConfig(env);
  if (!cfg) throw new UserFacingError("WhatsApp (QR) isn't set up yet: the WhatsApp worker's address and secret aren't configured.");
  let res: Response;
  try {
    res = await f(`${cfg.url}${path}`, {
      method,
      headers: { Authorization: `Bearer ${cfg.secret}`, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new UserFacingError("Couldn't reach the WhatsApp worker. Check that it's running.");
  }
  const json = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new UserFacingError(json.error ?? `WhatsApp worker error ${res.status}`);
  return json;
}

export const workerClient = (f: Fetch = fetch, env?: Record<string, string | undefined>) => ({
  start: (channelId: string) => worker<WorkerSession>("POST", `/sessions/${channelId}/start`, {}, f, env),
  status: (channelId: string) => worker<WorkerSession>("GET", `/sessions/${channelId}`, null, f, env),
  logout: (channelId: string) => worker<{ ok: true }>("POST", `/sessions/${channelId}/logout`, {}, f, env),
  send: (channelId: string, to: string, text: string) => worker<{ id: string }>("POST", `/sessions/${channelId}/send`, { to, text }, f, env),
  /** Files by short-lived signed link; the worker downloads and sends each one (text = first file's caption). */
  sendFiles: async (channelId: string, to: string, text: string, files: { url: string; filename: string; contentType: string }[]) => {
    try {
      return await worker<{ id: string }>("POST", `/sessions/${channelId}/send-files`, { to, text, files }, f, env, 90_000);
    } catch (error) {
      // A worker from before file sending answers "Not found".
      if (error instanceof UserFacingError && error.message === "Not found") throw new UserFacingError("The WhatsApp worker needs an update before it can send files (deploy/wa-worker/update.sh).");
      throw error;
    }
  },
});

/** Downloads an incoming QR file through the worker (it alone can open the sealed media reference). */
export async function workerMedia(channelId: string, media: { kind: string; raw: string }, maxBytes: number, f: Fetch = fetch, env?: Record<string, string | undefined>): Promise<Buffer | { tooBig: true } | { gone: true }> {
  const cfg = workerConfig(env);
  if (!cfg) throw new Error("WhatsApp worker not configured");
  const res = await f(`${cfg.url}/sessions/${channelId}/media`, {
    method: "POST",
    headers: { Authorization: `Bearer ${cfg.secret}`, "content-type": "application/json" },
    body: JSON.stringify({ kind: media.kind, raw: media.raw, maxBytes }),
    signal: AbortSignal.timeout(45_000),
  });
  if (res.status === 413) return { tooBig: true };
  // 404: an older worker without this route; 410: WhatsApp no longer has the file.
  if (res.status === 404 || res.status === 410) return { gone: true };
  if (!res.ok) throw new Error(`WhatsApp worker returned ${res.status}`);
  const data = Buffer.from(await res.arrayBuffer());
  return data.length > maxBytes ? { tooBig: true } : data;
}

/** Creates (or reuses) the account's WhatsApp (QR) channel; the worker then shows the QR to scan. */
export async function createWhatsAppQrChannel(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }) {
  const [existing] = await tx.select({ id: messagingChannels.id }).from(messagingChannels).where(and(eq(messagingChannels.subAccountId, scope.subAccountId), eq(messagingChannels.kind, "whatsapp_qr")));
  if (existing) return existing.id;
  try {
    const [row] = await tx
      .insert(messagingChannels)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, kind: "whatsapp_qr", address: "Not linked yet", settings: { status: "connecting" }, encryptedSecret: encryptSecret("{}"), createdBy: scope.userId })
      .returning({ id: messagingChannels.id });
    return row!.id;
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only admins can connect channels.");
    throw error;
  }
}

/** The account's WhatsApp (QR) channel id, if it has one (null when the user can't see channels). */
export async function whatsAppQrChannelId(tx: UserTx, subAccountId: string): Promise<string | null> {
  const [row] = await tx.select({ id: messagingChannels.id }).from(messagingChannels).where(and(eq(messagingChannels.subAccountId, subAccountId), eq(messagingChannels.kind, "whatsapp_qr")));
  return row?.id ?? null;
}
