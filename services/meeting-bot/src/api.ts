import { openAsBlob } from "node:fs";
import type { SpeakerTurn } from "./turns";

export type Job = { id: string; claim: string; url: string; botName: string; startsAt: string; endsAt: string };
export type Active = { id: string; claim: string; state: "joining" | "recording" };
export type Mime = "audio/webm" | "audio/mpeg";
export type Finished = { mime: Mime; durationMs: number; startedAt: string | null; participants: string[]; turns: SpeakerTurn[] };

/** The app said no: 409 means this meeting isn't the bot's any more, 503 that the app isn't set up yet. */
export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The app's side of the notetaker (apps/web/src/app/api/meeting-bot). */
export function appApi(o: { api: string; secret: string; fetch?: typeof fetch; pause?: (ms: number) => Promise<unknown> }) {
  const f = o.fetch ?? fetch;
  const pause = o.pause ?? wait;
  async function post<T>(path: string, body: unknown): Promise<T> {
    const res = await f(`${o.api}/api/meeting-bot/${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${o.secret}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
      redirect: "error",
    });
    if (!res.ok) throw new ApiError(res.status, `${path}: ${res.status} ${(await res.text().catch(() => "")).slice(0, 200)}`);
    return (await res.json()) as T;
  }
  /** Again after a network problem or a busy server, not after a plain no. */
  async function keepTrying<T>(fn: () => Promise<T>, tries = 5): Promise<T> {
    for (let i = 1; ; i++) {
      try {
        return await fn();
      } catch (error) {
        if (i >= tries || (error instanceof ApiError && error.status < 500 && error.status !== 429)) throw error;
        await pause(Math.min(60_000, 2_000 * 2 ** i));
      }
    }
  }
  return {
    sync: (body: { worker: string; version: string; capacity: number; free: number; active: Active[] }) => post<{ jobs: Job[]; stop: string[] }>("sync", body),
    /** `seen`: what the page showed. Should the app not take it, the failure is told without. */
    failed: async (job: Pick<Job, "id" | "claim">, error: string, retry: boolean, seen?: { detail: string; shot: string | null }) => {
      const plain = { id: job.id, claim: job.claim, error, retry };
      const tell = (body: object) => keepTrying(() => post<{ status: string }>("failed", body));
      if (!seen) return tell(plain);
      return tell({ ...plain, detail: seen.detail, ...(seen.shot ? { shot: seen.shot } : {}) }).catch((e: unknown) => {
        if (e instanceof ApiError && (e.status === 400 || e.status === 413)) return tell(plain);
        throw e;
      });
    },
    /** Puts the file straight in R2 at a one-time address, then tells the app it's there. */
    handIn: (job: Pick<Job, "id" | "claim">, file: string, done: Finished) =>
      keepTrying(async () => {
        const held = { id: job.id, claim: job.claim };
        const to = await post<{ url: string; headers: Record<string, string> }>("upload", { ...held, mime: done.mime });
        const res = await f(to.url, { method: "PUT", headers: to.headers, body: await openAsBlob(file, { type: done.mime }), signal: AbortSignal.timeout(10 * 60_000) });
        // The address is a key to that one file: it never goes in an error or a log.
        if (!res.ok) throw new ApiError(res.status === 403 ? 503 : res.status, `storage: ${res.status}`);
        await post("finish", { ...held, ...done });
      }),
  };
}
export type AppApi = ReturnType<typeof appApi>;
