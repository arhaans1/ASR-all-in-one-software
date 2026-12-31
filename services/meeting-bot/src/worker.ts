import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ApiError, type Active, type AppApi, type Finished, type Job, type Mime } from "./api";
import { lengthOf, mend } from "./audio";
import { attend, type Call, type Known, type Outcome, type Rules, type Seen } from "./meeting";
import type { Settings } from "./settings";

export const VERSION = "1.1.0";
const MEET = /^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}$/;
const ID = /^[0-9a-f-]{36}$/;
/** Shorter than this isn't a meeting. */
const MIN_MS = 3_000;
const KEEP_DAYS = 7;

/** The meeting's page didn't open; `seen` is what came instead. */
export class OpenError extends Error {
  constructor(message: string, readonly seen: Seen) {
    super(message);
  }
}
export type OpenCall = (job: Job, file: string, save: Call["save"]) => Promise<Call & { close: () => Promise<void> }>;
type Running = { job: Job; state: Active["state"]; stop: boolean; done: Promise<void> };
type Kept = { job: Pick<Job, "id" | "claim">; known: Known };

/**
 * The bot (docs/NOTETAKER.md): asks the app for meetings every few seconds, attends up to `capacity` at once and hands their
 * recordings in. A recording stays on disk until the app has it, so a crash or a lost connection only delays it.
 */
export function startWorker(s: Settings, api: AppApi, open: OpenCall, o: { log?: (m: string) => void; rules?: Partial<Rules>; pollMs?: number } = {}) {
  const log = o.log ?? ((m: string) => console.log(`[bot] ${m}`));
  const rules: Rules = { waitMinutes: s.waitMinutes, maxMinutes: s.maxMinutes, aloneSeconds: 120, lookEveryMs: 500, ...o.rules };
  const mime: Mime = s.format === "mp3" ? "audio/mpeg" : "audio/webm";
  const running = new Map<string, Running>();
  let closing = false;
  let trouble = "";

  const folder = (id: string) => join(s.dataDir, id);
  const audioFile = (id: string) => join(folder(id), `audio.${s.format}`);
  const save = async (job: Job, known: Known) => {
    const file = join(folder(job.id), "job.json");
    await writeFile(`${file}.new`, JSON.stringify({ job: { id: job.id, claim: job.claim }, known } satisfies Kept));
    await rename(`${file}.new`, file);
  };

  /** Gives a recording to the app and clears it from disk. True once there's nothing left to do about it. */
  async function handIn(kept: Kept, file: string, type: Mime): Promise<boolean> {
    const { id } = kept.job;
    const durationMs = await lengthOf(file);
    if (durationMs < MIN_MS) {
      await api.failed(kept.job, "no_audio", false).catch(() => undefined);
    } else {
      const done: Finished = { mime: type, durationMs, startedAt: kept.known.startedAt, participants: kept.known.participants, turns: kept.known.turns };
      try {
        await api.handIn(kept.job, file, done);
        log(`${id}: handed in, ${Math.round(durationMs / 60_000)} min`);
      } catch (error) {
        const gone = error instanceof ApiError && error.status === 409;
        log(`${id}: ${gone ? "the app doesn't want it any more" : `couldn't hand it in, kept for later (${message(error)})`}`);
        if (!gone) return false;
      }
    }
    await rm(folder(id), { recursive: true, force: true });
    return true;
  }

  async function run(r: Running): Promise<void> {
    const { job } = r;
    const file = audioFile(job.id);
    let outcome: Outcome;
    let call: Awaited<ReturnType<OpenCall>> | null = null;
    let last: Known | null = null;
    let seen: Seen | null = null;
    try {
      if (!MEET.test(job.url) || !ID.test(job.id)) throw new Error("not a Google Meet link");
      await mkdir(folder(job.id), { recursive: true });
      call = await open(job, file, async (known) => {
        last = known;
        await save(job, known);
      });
      outcome = await attend(job, call, rules, {
        stopping: () => r.stop || closing,
        onRecording: () => {
          r.state = "recording";
          log(`${job.id}: recording`);
        },
      });
    } catch (error) {
      log(`${job.id}: ${message(error)}`);
      if (error instanceof OpenError) seen = error.seen;
      outcome = last ? { kind: "recorded", known: last, why: "error" } : { kind: "failed", error: "crash", retry: true };
    }
    // Looked at before the browser closes: the only way to tell afterwards why it didn't get in.
    if (outcome.kind === "failed" && call && !r.stop && !closing) seen = await call.see().catch(() => null);
    await call?.close().catch(() => undefined);
    if (outcome.kind === "recorded") {
      log(`${job.id}: left (${outcome.why})`);
      await save(job, outcome.known).catch(() => undefined);
      await handIn({ job, known: outcome.known }, file, mime);
      return;
    }
    log(`${job.id}: not recorded (${outcome.error})${seen ? `. The page: ${seen.text.replace(/\s*\n\s*/g, " | ").slice(0, 600)}` : ""}`);
    await api.failed(job, outcome.error, outcome.retry, seen ? { detail: seen.text, shot: seen.shot } : undefined).catch((error) => log(`${job.id}: ${message(error)}`));
    await rm(folder(job.id), { recursive: true, force: true }).catch(() => undefined);
  }

  /** Recordings left on disk by a crash, or that couldn't be handed in: mended and tried again. */
  let recovering: Promise<void> | null = null;
  const recover = () => (recovering ??= recoverAll().catch((error) => log(message(error))).finally(() => (recovering = null)));
  async function recoverAll(): Promise<void> {
    for (const id of await readdir(s.dataDir).catch(() => [] as string[])) {
      if (closing || !ID.test(id) || running.has(id)) continue;
      const dir = folder(id);
      const kept = await readFile(join(dir, "job.json"), "utf8").then((t) => JSON.parse(t) as Kept, () => null);
      const found = (await readdir(dir).catch(() => [] as string[])).find((f) => f === "audio.webm" || f === "audio.mp3");
      const age = Date.now() - (await stat(dir).then((x) => x.mtimeMs, () => 0));
      if (!kept || !found || age > KEEP_DAYS * 86_400_000) {
        await rm(dir, { recursive: true, force: true });
        continue;
      }
      await mend(join(dir, found));
      await handIn(kept, join(dir, found), found.endsWith("mp3") ? "audio/mpeg" : "audio/webm");
    }
  }

  async function tick(): Promise<void> {
    const active = [...running.values()].map((r) => ({ id: r.job.id, claim: r.job.claim, state: r.state }));
    try {
      const { jobs, stop } = await api.sync({ worker: s.worker, version: VERSION, capacity: s.capacity, free: closing ? 0 : Math.max(0, s.capacity - running.size), active });
      if (trouble) log("connected again");
      trouble = "";
      for (const id of stop) {
        const r = running.get(id);
        if (r) r.stop = true;
      }
      for (const job of jobs) {
        if (running.has(job.id)) continue;
        const r: Running = { job, state: "joining", stop: false, done: Promise.resolve() };
        running.set(job.id, r);
        log(`${job.id}: joining`);
        r.done = run(r).catch((error) => log(`${job.id}: ${message(error)}`)).finally(() => running.delete(job.id));
      }
    } catch (error) {
      // Said once, not every few seconds. Calls being recorded go on without the app.
      const now = error instanceof ApiError && error.status === 503 ? "the app isn't set up yet (MEETING_BOT_SECRET and R2 in Vercel)" : error instanceof ApiError && error.status === 401 ? "the app refused MEETING_BOT_SECRET: it must be the same as in Vercel" : message(error);
      if (now !== trouble) log(now);
      trouble = now;
    }
  }

  const loop = (async () => {
    await mkdir(s.dataDir, { recursive: true });
    void recover();
    let looked = Date.now();
    while (!closing || running.size) {
      await tick();
      if (!closing && Date.now() - looked > 10 * 60_000) {
        looked = Date.now();
        void recover();
      }
      await nap(o.pollMs ?? 15_000, () => closing && !running.size);
    }
  })();

  return {
    running: () => running.size,
    /** Leaves its meetings and hands in what it recorded. */
    stop: async () => {
      closing = true;
      await Promise.all([...running.values()].map((r) => r.done));
      await loop;
      // One being handed in from before is finished too, so it isn't sent twice.
      await recovering;
    },
  };
}

async function nap(ms: number, over: () => boolean) {
  for (let left = ms; left > 0 && !over(); left -= 250) await new Promise((r) => setTimeout(r, Math.min(250, left)));
}
const message = (e: unknown) => (e instanceof Error ? e.message.split("\n")[0]!.slice(0, 200) : "error");
