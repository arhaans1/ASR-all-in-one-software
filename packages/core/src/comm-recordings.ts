import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { decryptSecret } from "./ai";
import {
  CALL_RECORDINGS_BUCKET,
  type CallRecordingEntry,
  type CallRecordingPerson,
  type CallTranscript,
  type CallTranscriptSegment,
  type CallTranscriptStatus,
} from "./comm-calls-client";
import { call } from "./comm-rpc";
import { UserFacingError } from "./errors";

/**
 * Recordings of client calls and their transcripts (docs/COMM-HUB.md "Call recordings"). The page of one of the agency's
 * people on the call records it and sends a part every few seconds; a background run joins the parts into one file and
 * has it transcribed with the agency's own AI key. Everything a person does runs as them: only the agency's team on that
 * client (app.comm_team_on) can record, read, play or retry.
 */

export { CALL_RECORDINGS_BUCKET };

// ── On the call (as the person) ──────────────────────────────────────────────────────────────────────────────────

const RECORDING_MIMES = ["audio/webm", "audio/mp4", "audio/ogg"] as const;
export const callRecordingInput = z.discriminatedUnion("op", [
  z.object({ op: z.literal("start"), callId: z.uuid(), session: z.uuid(), mime: z.enum(RECORDING_MIMES), auto: z.boolean(), /** A call with the voice Account Manager, recorded by the client's own page. */ voice: z.boolean().optional() }),
  /** The part just stored (null: none yet), and the number of the one to send next (null: none left). */
  z.object({
    op: z.literal("part"),
    id: z.uuid(),
    session: z.uuid(),
    stored: z.object({ part: z.number().int().min(0).max(4999), bytes: z.number().int().min(1).max(4_000_000), durationMs: z.number().int().min(0).max(24 * 3600_000) }).nullable(),
    next: z.number().int().min(0).max(4999).nullable(),
  }),
  z.object({ op: z.literal("finish"), id: z.uuid(), session: z.uuid(), manual: z.boolean() }),
  z.object({ op: z.literal("stop"), callId: z.uuid() }),
]);

export const recordingFolder = (subAccountId: string, id: string) => `${subAccountId}/${id}`;
/** "<account>/<recording>/p00000": the parts, in order. */
export const recordingPartPath = (subAccountId: string, id: string, part: number) => `${recordingFolder(subAccountId, id)}/p${String(part).padStart(5, "0")}`;
const EXT: Record<string, string> = { "audio/webm": "webm", "audio/mp4": "m4a", "audio/ogg": "ogg" };
export const recordingExt = (mime: string) => EXT[mime] ?? "webm";

/** This page records the call. Null when another page already does (or, for `auto`, when it shouldn't start on its own). */
export const startCallRecording = (tx: UserTx, i: { callId: string; session: string; mime: string; auto: boolean; voice?: boolean }) =>
  i.voice
    ? call<string | null>(tx, sql`select app.voice_recording_start(${i.callId}::uuid, ${i.session}::uuid, ${i.mime}) as v`)
    : call<string | null>(tx, sql`select app.comm_recording_start(${i.callId}::uuid, ${i.session}::uuid, ${i.mime}, ${i.auto}) as v`);

/** A part is stored (in order; a repeat changes nothing). `stop`: someone pressed Stop, or it's over. */
export const addCallRecordingPart = (tx: UserTx, id: string, session: string, p: { part: number; bytes: number; durationMs: number }) =>
  call<{ on: boolean; stop: boolean }>(tx, sql`select app.comm_recording_part(${id}::uuid, ${session}::uuid, ${p.part}::int, ${p.bytes}::int, ${p.durationMs}::int) as v`);

/** Where this page's next part goes, or null when the recording is over or isn't this page's. */
export async function nextRecordingPart(tx: UserTx, id: string, session: string, part: number): Promise<{ path: string; stop: boolean } | null> {
  const r = await call<{ sub: string; parts: number; stop: boolean } | null>(tx, sql`select app.comm_recording_open(${id}::uuid, ${session}::uuid) as v`);
  return r && part <= r.parts ? { path: recordingPartPath(r.sub, id, part), stop: r.stop } : null;
}

export async function finishCallRecording(tx: UserTx, id: string, session: string, manual: boolean): Promise<void> {
  await call(tx, sql`select app.comm_recording_finish(${id}::uuid, ${session}::uuid, ${manual}) as v`);
}

/** Stop, pressed by anyone on the call's agency side: whichever page records stops. */
export async function stopCallRecording(tx: UserTx, callId: string): Promise<void> {
  await call(tx, sql`select app.comm_recording_stop(${callId}::uuid) as v`);
}

// ── The agency's setting ─────────────────────────────────────────────────────────────────────────────────────────

/** Whether the agency's client calls are recorded on their own (they are until someone turns it off). Null: not on its team. */
export async function getCallRecordingSettings(tx: UserTx, agencyId: string): Promise<{ auto: boolean; canChange: boolean } | null> {
  const r = await call<{ auto: boolean; can_change: boolean } | null>(tx, sql`select app.comm_recording_settings(${agencyId}::uuid) as v`);
  return r ? { auto: r.auto, canChange: r.can_change } : null;
}
export async function setCallRecordingAuto(tx: UserTx, agencyId: string, on: boolean): Promise<void> {
  await call(tx, sql`select app.comm_recording_set_auto(${agencyId}::uuid, ${on}) as v`);
}

// ── Reading (as the person; RLS shows the agency's team on that client its recordings, and nobody else any) ───────

type Row = {
  id: string; sub_account_id: string; call_id: string | null; started_at: string | Date; duration_ms: number; status: CallRecordingEntry["status"];
  participants: CallRecordingPerson[]; transcript_status: CallTranscriptStatus; transcript_error: string | null; snippet: string | null;
};
const iso = (v: string | Date) => new Date(v).toISOString();
const toEntry = (r: Row): CallRecordingEntry => ({
  id: r.id,
  subAccountId: r.sub_account_id,
  callId: r.call_id,
  startedAt: iso(r.started_at),
  durationMs: Number(r.duration_ms),
  status: r.status,
  participants: r.participants,
  transcriptStatus: r.transcript_status,
  transcriptError: r.transcript_error,
  snippet: r.snippet,
});
const COLUMNS = sql`r.id, r.sub_account_id, r.call_id, r.started_at, r.duration_ms, r.status, r.participants, r.transcript_status, r.transcript_error, left(t.text, 240) as snippet`;

export type CallRecordingFilter = {
  agencyId?: string | null;
  subAccountId?: string | null;
  /** Only these calls'. */
  callIds?: string[] | null;
  /** Only these recordings. */
  ids?: string[] | null;
  /** Started at or after / before these times. */
  from?: Date | null;
  before?: Date | null;
  /** Words in the transcript, or a participant's name. */
  search?: string | null;
  limit?: number;
};

/** Recorded client calls, newest first. */
export async function listCallRecordings(tx: UserTx, f: CallRecordingFilter): Promise<CallRecordingEntry[]> {
  const where = [sql`true`];
  if (f.agencyId) where.push(sql`r.agency_id = ${f.agencyId}::uuid`);
  if (f.subAccountId) where.push(sql`r.sub_account_id = ${f.subAccountId}::uuid`);
  if (f.callIds) where.push(sql`r.call_id = any(${`{${f.callIds.join(",")}}`}::uuid[])`);
  if (f.ids) where.push(sql`r.id = any(${`{${f.ids.join(",")}}`}::uuid[])`);
  if (f.from) where.push(sql`r.started_at >= ${f.from.toISOString()}::timestamptz`);
  if (f.before) where.push(sql`r.started_at < ${f.before.toISOString()}::timestamptz`);
  const words = f.search?.trim().slice(0, 200);
  if (words) {
    const like = `%${words.replace(/[\\%_]/g, "\\$&")}%`;
    where.push(sql`(t.text ilike ${like} or exists (select 1 from jsonb_array_elements(r.participants) p where p ->> 'name' ilike ${like}))`);
  }
  const rows = await tx.execute<Row>(sql`
    select ${COLUMNS} from public.comm_call_recordings r left join public.comm_call_transcripts t on t.recording_id = r.id
    where ${sql.join(where, sql` and `)} order by r.started_at desc, r.id limit ${Math.min(Math.max(f.limit ?? 50, 1), 500)}::int`);
  return [...rows].map(toEntry);
}

/** One recording with its transcript (null until it's ready), or null when the person can't see it. */
export async function getCallRecording(tx: UserTx, id: string): Promise<(CallRecordingEntry & { agencyId: string; transcript: CallTranscript | null }) | null> {
  const [r] = await tx.execute<Row & { agency_id: string; text: string | null; segments: CallTranscriptSegment[] | null; language: string | null }>(sql`
    select ${COLUMNS}, r.agency_id, t.text, t.segments, t.language from public.comm_call_recordings r left join public.comm_call_transcripts t on t.recording_id = r.id
    where r.id = ${id}::uuid`);
  return r ? { ...toEntry(r), agencyId: r.agency_id, transcript: r.text === null ? null : { text: r.text, segments: r.segments ?? [], language: r.language } } : null;
}

/** The recording's file, for a link made with the person's own session. Null until it's put together. */
export async function getCallRecordingFile(tx: UserTx, id: string): Promise<{ path: string; mime: string } | null> {
  const [r] = await tx.execute<{ path: string | null; mime: string }>(sql`select path, mime from public.comm_call_recordings where id = ${id}::uuid and status = 'ready'`);
  return r?.path ? { path: r.path, mime: r.mime } : null;
}

/** Transcribes a failed one again. */
export async function retryCallTranscript(tx: UserTx, id: string): Promise<void> {
  await call(tx, sql`select app.comm_recording_retry(${id}::uuid) as v`);
}

// ── Speech to text ───────────────────────────────────────────────────────────────────────────────────────────────

export type SpeechProvider = "xai" | "openai";
export const SPEECH_MODELS: Record<SpeechProvider, string> = { xai: "grok-voice-transcribe-2.0", openai: "whisper-1" };
const OPENAI_MAX_BYTES = 25_000_000;
const ENV_KEY: Record<SpeechProvider, string> = { xai: "XAI_API_KEY", openai: "OPENAI_API_KEY" };

/** Didn't work; `retry`: it may work in a while. The message is shown to the agency's team. */
export class TranscribeError extends Error {
  constructor(message: string, readonly retry: boolean) {
    super(message);
  }
}

/**
 * Which keys can transcribe an agency's calls, best first: the agency's saved Grok (xAI) key, then its OpenAI key
 * (Agency → AI settings; sealed with APP_ENCRYPTION_KEY). Only for the agency in AI_ENV_FALLBACK_AGENCY_ID also the
 * server's XAI_API_KEY and OPENAI_API_KEY. Never a client's own key: recordings are the agency's.
 */
export function speechKeys(agencyId: string, sealed: Partial<Record<string, string>>, env: Record<string, string | undefined> = process.env): { provider: SpeechProvider; key: string }[] {
  const out: { provider: SpeechProvider; key: string }[] = [];
  for (const provider of ["xai", "openai"] as const) {
    const saved = sealed[provider];
    const key = saved ? decryptSecret(saved) : env.AI_ENV_FALLBACK_AGENCY_ID === agencyId ? env[ENV_KEY[provider]]?.trim() : undefined;
    if (key) out.push({ provider, key });
  }
  return out;
}

type Word = { text: string; start: number; end: number; speaker?: number | string | null };
/** Words into lines: a new one when the speaker changes, after a pause, or at the end of a sentence once it's long. */
export function wordsToSegments(words: Word[]): CallTranscriptSegment[] {
  const out: CallTranscriptSegment[] = [];
  let last: Word | null = null;
  for (const w of words) {
    const text = w.text.trim();
    if (!text) continue;
    const speaker = w.speaker === undefined || w.speaker === null ? null : typeof w.speaker === "number" ? `Speaker ${w.speaker + 1}` : String(w.speaker);
    const cur = out.at(-1);
    const long = cur && w.start - cur.start > 20 && /[.?!।]$/.test(cur.text);
    if (!cur || !last || cur.speaker !== speaker || w.start - last.end > 2 || long) out.push({ start: w.start, end: w.end, speaker, text });
    else {
      cur.text += ` ${text}`;
      cur.end = w.end;
    }
    last = w;
  }
  return out;
}

export type SpeechResult = CallTranscript & { provider: SpeechProvider; model: string };

/** One recording to text. xAI also says who spoke (Speaker 1, 2…) and when; OpenAI when. */
export async function transcribeAudio(
  who: { provider: SpeechProvider; key: string },
  audio: { data: Uint8Array; mime: string },
  opts: { fetch?: typeof fetch; timeoutMs?: number } = {},
): Promise<SpeechResult> {
  const { provider } = who;
  const label = provider === "xai" ? "Grok (xAI)" : "OpenAI";
  const model = SPEECH_MODELS[provider];
  if (provider === "openai" && audio.data.length > OPENAI_MAX_BYTES) throw new TranscribeError("This recording is too long for OpenAI (25 MB). Add a Grok (xAI) key in Agency → AI settings, then press Retry.", false);
  const form = new FormData();
  form.append("model", model);
  if (provider === "xai") form.append("diarize", "true");
  else {
    form.append("response_format", "verbose_json");
    form.append("timestamp_granularities[]", "segment");
  }
  // The file goes last: xAI reads the settings before it.
  form.append("file", new Blob([audio.data as Uint8Array<ArrayBuffer>], { type: audio.mime }), `call.${recordingExt(audio.mime)}`);
  let res: Response;
  try {
    res = await (opts.fetch ?? fetch)(provider === "xai" ? "https://api.x.ai/v1/stt" : "https://api.openai.com/v1/audio/transcriptions", {
      method: "POST",
      headers: { authorization: `Bearer ${who.key}` },
      body: form,
      signal: AbortSignal.timeout(opts.timeoutMs ?? 240_000),
    });
  } catch {
    throw new TranscribeError(`${label} didn't answer in time.`, true);
  }
  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).slice(0, 300);
    console.error("call transcription refused", provider, res.status, detail);
    if (res.status === 401 || res.status === 403) throw new TranscribeError(`${label} refused the agency's key. Check it in Agency → AI settings, then press Retry.`, false);
    if (res.status === 402) throw new TranscribeError(`The agency's ${label} account is out of credit. Top it up, then press Retry.`, false);
    if (res.status === 408 || res.status === 429 || res.status >= 500) throw new TranscribeError(`${label} is busy.`, true);
    throw new TranscribeError(`${label} couldn't read this recording.`, false);
  }
  const body = (await res.json().catch(() => null)) as { text?: unknown; language?: unknown; words?: Word[]; segments?: { start: number; end: number; text: string }[] } | null;
  if (typeof body?.text !== "string") throw new TranscribeError(`${label} sent an answer we couldn't read.`, true);
  const segments = Array.isArray(body.words) && body.words.length
    ? wordsToSegments(body.words)
    : (Array.isArray(body.segments) ? body.segments : []).map((x) => ({ start: x.start, end: x.end, speaker: null, text: String(x.text).trim() })).filter((x) => x.text);
  return { text: body.text.trim(), segments, language: typeof body.language === "string" && body.language ? body.language : null, provider, model };
}

// ── The transcriber (withService) ────────────────────────────────────────────────────────────────────────────────

/** The recordings' bucket with the server's key: only for the background run, which has no signed-in person. */
export type RecordingStore = {
  read: (path: string) => Promise<Uint8Array>;
  write: (path: string, data: Uint8Array, mime: string) => Promise<void>;
  remove: (paths: string[]) => Promise<void>;
};
export function recordingStore(env: Record<string, string | undefined> = process.env, fetchImpl: typeof fetch = fetch): RecordingStore | null {
  const base = env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/$/, "");
  const key = env.SUPABASE_SECRET_KEY || env.E2E_FORM_FILES_KEY;
  if (!base || !key) return null;
  const auth = { apikey: key, authorization: `Bearer ${key}` };
  const url = `${base}/storage/v1/object`;
  return {
    async read(path) {
      const res = await fetchImpl(`${url}/authenticated/${CALL_RECORDINGS_BUCKET}/${path}`, { headers: auth, signal: AbortSignal.timeout(60_000) });
      if (!res.ok) throw new Error(`recording read failed: ${res.status}`);
      return new Uint8Array(await res.arrayBuffer());
    },
    async write(path, data, mime) {
      const res = await fetchImpl(`${url}/${CALL_RECORDINGS_BUCKET}/${path}`, { method: "POST", headers: { ...auth, "content-type": mime, "x-upsert": "true" }, body: data as Uint8Array<ArrayBuffer>, signal: AbortSignal.timeout(120_000) });
      if (!res.ok) throw new Error(`recording write failed: ${res.status}`);
    },
    async remove(paths) {
      for (let i = 0; i < paths.length; i += 500) {
        await fetchImpl(`${url}/${CALL_RECORDINGS_BUCKET}`, { method: "DELETE", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ prefixes: paths.slice(i, i + 500) }), signal: AbortSignal.timeout(30_000) });
      }
    },
  };
}

type Claimed = { id: string; agency_id: string; sub_account_id: string; mime: string; parts: number; path: string | null; keys: Record<string, string>;
  /** A call with the voice Account Manager: its words, written down as they were said. */
  live: Record<string, { who: "agent" | "person"; text: string; at: number }> | null; person: string | null; agent: string | null;
};
type Run = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;

async function joinParts(store: RecordingStore, r: Claimed): Promise<Uint8Array> {
  const parts: Uint8Array[] = new Array(r.parts);
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < r.parts; i = next++) parts[i] = await store.read(recordingPartPath(r.sub_account_id, r.id, i));
  };
  await Promise.all(Array.from({ length: Math.min(8, r.parts) }, worker));
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  return all;
}

/** Ends recordings whose page went away. Returns how many wait to be transcribed. */
export const settleCallRecordings = (run: Run) => run((tx) => call<number>(tx, sql`select app.comm_recordings_settle() as v`));

/**
 * Joins and transcribes finished recordings, one after the other, starting no new one after `startBefore`. A recording
 * can be played as soon as it's joined, whatever happens to its transcript.
 */
export async function runCallTranscripts(
  run: Run,
  deps: { store?: RecordingStore | null; fetch?: typeof fetch; env?: Record<string, string | undefined>; startBefore?: number; deadline?: number } = {},
): Promise<{ done: number; failed: number }> {
  const store = deps.store === undefined ? recordingStore() : deps.store;
  const result = { done: 0, failed: 0 };
  if (!store) return result;
  await settleCallRecordings(run);
  const deadline = deps.deadline ?? Date.now() + 280_000;
  const startBefore = deps.startBefore ?? Date.now() + 60_000;
  while (Date.now() < startBefore) {
    const claim = crypto.randomUUID();
    const r = await run((tx) => call<Claimed | null>(tx, sql`select app.comm_recording_claim(${claim}::uuid) as v`));
    if (!r) break;
    try {
      let data: Uint8Array;
      if (r.path) data = await store.read(r.path);
      else {
        data = await joinParts(store, r);
        const path = `${recordingFolder(r.sub_account_id, r.id)}/call.${recordingExt(r.mime)}`;
        await store.write(path, data, r.mime);
        if (await run((tx) => call<boolean>(tx, sql`select app.comm_recording_stored(${r.id}::uuid, ${claim}::uuid, ${path}, ${data.length}::bigint) as v`))) {
          // Leftovers are swept by the tick after a day.
          await store.remove(Array.from({ length: r.parts }, (_, i) => recordingPartPath(r.sub_account_id, r.id, i))).catch(() => undefined);
        }
      }
      if (r.live) {
        const segments = Object.keys(r.live).sort().map((k) => r.live![k]!).filter((l) => l.text).map((l) => ({ start: l.at, end: l.at, speaker: l.who === "agent" ? r.agent : r.person, text: l.text }));
        const text = segments.map((l) => `${l.speaker ?? "Someone"}: ${l.text}`).join("\n");
        await run((tx) => call(tx, sql`select app.comm_recording_transcribed(${r.id}::uuid, ${claim}::uuid, ${text}, ${JSON.stringify(segments)}::jsonb, null, 'live', 'live') as v`));
        result.done++;
        continue;
      }
      const keys = speechKeys(r.agency_id, r.keys, deps.env);
      if (!keys.length) throw new TranscribeError("Add a Grok (xAI) or OpenAI key in Agency → AI settings to get transcripts, then press Retry.", false);
      let out: SpeechResult | null = null;
      let first: unknown = null;
      for (const who of keys) {
        try {
          out = await transcribeAudio(who, { data, mime: r.mime }, { fetch: deps.fetch, timeoutMs: Math.max(10_000, deadline - Date.now()) });
          break;
        } catch (error) {
          // Another provider's key may still do it. One that's only busy decides: it's tried again later.
          if (!first || (error instanceof TranscribeError && error.retry)) first = error;
        }
      }
      if (!out) throw first;
      const t = out;
      await run((tx) => call(tx, sql`select app.comm_recording_transcribed(${r.id}::uuid, ${claim}::uuid, ${t.text}, ${JSON.stringify(t.segments)}::jsonb, ${t.language}, ${t.provider}, ${t.model}) as v`));
      result.done++;
    } catch (error) {
      result.failed++;
      const known = error instanceof TranscribeError;
      if (!known) console.error("call transcription failed", r.id, error instanceof Error ? error.message : "error");
      const message = known ? error.message : "The recording couldn't be put together.";
      await run((tx) => call(tx, sql`select app.comm_recording_failed(${r.id}::uuid, ${claim}::uuid, ${message}, ${known ? error.retry : true}) as v`));
    }
  }
  return result;
}

/** For places that need the recording or nothing (the MCP tools). */
export function assertRecording<T>(r: T | null): T {
  if (!r) throw new UserFacingError("Recording not found. Call list_call_recordings to see the ones you can open.");
  return r;
}
