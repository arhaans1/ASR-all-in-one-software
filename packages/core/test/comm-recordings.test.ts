import { randomUUID } from "node:crypto";
import { subAccountMembers, withService, withUser, type UserTx } from "@asr/db";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  addCallRecordingPart, createAgency, createSubAccount, encryptSecret, finishCallRecording, formatCue, getCallRecording, getCallRecordingFile, listCallRecordings, nextRecordingPart, recordingStore, retryCallTranscript,
  runCallTranscripts, speechKeys, startCallRecording, transcribeAudio, wordsToSegments, type RecordingStore,
} from "../src";

/** Call recordings (docs/COMM-HUB.md "Call recordings"): what the transcriber asks for and keeps, from parts to text. */

process.env.APP_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");

describe("speech to text", () => {
  it("lines: a new one when the speaker changes, or after a pause", () => {
    const w = (text: string, start: number, speaker?: number) => ({ text, start, end: start + 0.4, speaker });
    expect(wordsToSegments([w("Hello", 0, 0), w("Priya.", 0.5, 0), w("Hi!", 1, 1), w("So", 9, 1)])).toEqual([
      { start: 0, end: 0.9, speaker: "Speaker 1", text: "Hello Priya." },
      { start: 1, end: 1.4, speaker: "Speaker 2", text: "Hi!" },
      { start: 9, end: 9.4, speaker: "Speaker 2", text: "So" },
    ]);
    expect(wordsToSegments([w("Hi", 0)])[0]!.speaker).toBeNull();
    expect([formatCue(5), formatCue(3729)]).toEqual(["0:05", "1:02:09"]);
  });

  it("uses the agency's own keys, Grok first; the server's only for the agency named in the environment", () => {
    const sealed = { openai: encryptSecret("sk-openai"), xai: encryptSecret("xai-key") };
    expect(speechKeys("a", sealed, {})).toEqual([{ provider: "xai", key: "xai-key" }, { provider: "openai", key: "sk-openai" }]);
    const env = { AI_ENV_FALLBACK_AGENCY_ID: "a", XAI_API_KEY: "env-xai", OPENAI_API_KEY: "" };
    expect(speechKeys("a", {}, env)).toEqual([{ provider: "xai", key: "env-xai" }]);
    expect(speechKeys("b", {}, env)).toEqual([]);
  });

  it("asks xAI with the file last, and reads its words", async () => {
    let sent: [string, FormData, string] | null = null;
    const fake = (async (url: string, init: RequestInit) => {
      sent = [url, init.body as FormData, (init.headers as Record<string, string>).authorization!];
      return Response.json({ text: "Hello", language: "en", words: [{ text: "Hello", start: 0, end: 1, speaker: 0 }] });
    }) as unknown as typeof fetch;
    const r = await transcribeAudio({ provider: "xai", key: "k" }, { data: new Uint8Array([1, 2]), mime: "audio/webm" }, { fetch: fake });
    expect(sent![0]).toBe("https://api.x.ai/v1/stt");
    expect(sent![2]).toBe("Bearer k");
    expect([...sent![1].keys()]).toEqual(["model", "diarize", "file"]);
    expect((sent![1].get("file") as File).name).toBe("call.webm");
    expect(r).toMatchObject({ text: "Hello", provider: "xai", segments: [{ speaker: "Speaker 1", text: "Hello" }] });
  });

  it("says why it didn't work, and whether it's worth trying again", async () => {
    const answer = (status: number) => (async () => new Response("{}", { status })) as unknown as typeof fetch;
    const go = (status: number) => transcribeAudio({ provider: "xai", key: "k" }, { data: new Uint8Array([1]), mime: "audio/webm" }, { fetch: answer(status) });
    await expect(go(401)).rejects.toMatchObject({ retry: false, message: expect.stringContaining("refused the agency's key") });
    await expect(go(503)).rejects.toMatchObject({ retry: true });
    await expect(go(400)).rejects.toMatchObject({ retry: false });
    await expect(transcribeAudio({ provider: "openai", key: "k" }, { data: new Uint8Array(25_000_001), mime: "audio/webm" })).rejects.toMatchObject({ retry: false, message: expect.stringContaining("too long") });
  });

  it("has no store without the server's key", () => {
    expect(recordingStore({ NEXT_PUBLIC_SUPABASE_URL: "https://x.test" })).toBeNull();
  });
});

describe("from a call to its transcript", () => {
  let t: TestDb;
  let owner: string, client: string, agency: string, sub: string;
  const as = <T>(user: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: user }, fn);
  const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
  const files = new Map<string, Uint8Array>();
  const store: RecordingStore = {
    read: async (p) => files.get(p) ?? Promise.reject(new Error("missing")),
    write: async (p, d) => void files.set(p, d),
    remove: async (ps) => ps.forEach((p) => files.delete(p)),
  };

  beforeAll(async () => {
    t = await createTestDb();
    owner = await t.createUser("rec-core-owner@example.com");
    client = await t.createUser("rec-core-client@example.com");
    agency = await as(owner, (tx) => createAgency(tx, { name: "Rec Core", slug: "rec-core" }));
    sub = await as(owner, (tx) => createSubAccount(tx, { agencyId: agency, name: "Acme" }));
    await t.admin.insert(subAccountMembers).values({ agencyId: agency, subAccountId: sub, userId: client, role: "admin" });
    await as(owner, (tx) => tx.execute(sql`select app.comm_call_save_settings(${agency}::uuid, ${owner}::uuid, true, '{mon,tue,wed,thu,fri,sat,sun}', '00:00', '23:59', 'Asia/Kolkata')`));
  });
  afterAll(async () => void (await t?.cleanup()));

  it("joins the parts, keeps the sound even when transcribing fails, and transcribes on Retry", async () => {
    const [c] = await as(client, (tx) => tx.execute<{ v: string }>(sql`select app.comm_call_start(${sub}::uuid, 'v=0 offer', ${owner}::uuid) as v`));
    await as(owner, (tx) => tx.execute(sql`select app.comm_call_answer(${c!.v}::uuid, 'v=0 answer')`));
    const session = randomUUID();
    const id = (await as(owner, (tx) => startCallRecording(tx, { callId: c!.v, session, mime: "audio/webm", auto: true })))!;
    for (let part = 0; part < 3; part++) {
      const next = (await as(owner, (tx) => nextRecordingPart(tx, id, session, part)))!;
      expect(next.path).toBe(`${sub}/${id}/p0000${part}`);
      files.set(next.path, new Uint8Array([part, part]));
      await as(owner, (tx) => addCallRecordingPart(tx, id, session, { part, bytes: 2, durationMs: (part + 1) * 1000 }));
    }
    await as(owner, (tx) => finishCallRecording(tx, id, session, false));

    // No key yet: it can be played, and says what to do.
    expect(await runCallTranscripts(run, { store, env: {} })).toEqual({ done: 0, failed: 1 });
    expect([...files.keys()]).toEqual([`${sub}/${id}/call.webm`]);
    expect([...files.values()][0]).toEqual(new Uint8Array([0, 0, 1, 1, 2, 2]));
    expect(await as(owner, (tx) => getCallRecordingFile(tx, id))).toEqual({ path: `${sub}/${id}/call.webm`, mime: "audio/webm" });
    expect(await as(owner, (tx) => getCallRecording(tx, id))).toMatchObject({ status: "ready", durationMs: 3000, transcriptStatus: "failed", transcriptError: expect.stringContaining("Agency → AI settings"), transcript: null });

    await t.admin.execute(sql`insert into agency_ai_keys (agency_id, provider, encrypted_key, key_hint) values (${agency}, 'xai', ${encryptSecret("xai-test")}, '…test')`);
    await as(owner, (tx) => retryCallTranscript(tx, id));
    const fake = (async () => Response.json({ text: "We grow 100% this month", words: [{ text: "We", start: 0, end: 1, speaker: 1 }] })) as unknown as typeof fetch;
    expect(await runCallTranscripts(run, { store, env: {}, fetch: fake })).toEqual({ done: 1, failed: 0 });
    expect((await as(owner, (tx) => getCallRecording(tx, id)))!.transcript).toMatchObject({ text: "We grow 100% this month", segments: [{ speaker: "Speaker 2" }] });

    const list = (user: string, f: Parameters<typeof listCallRecordings>[1]) => as(user, (tx) => listCallRecordings(tx, f)).then((r) => r.map((x) => x.id));
    expect(await list(owner, { subAccountId: sub, search: "100%" })).toEqual([id]);
    expect(await list(owner, { subAccountId: sub, search: "100x" })).toEqual([]);
    expect(await list(owner, { agencyId: agency, from: new Date(Date.now() + 60_000) })).toEqual([]);
    expect(await list(owner, { agencyId: agency, before: new Date(Date.now() + 60_000) })).toEqual([id]);
    expect(await list(owner, { subAccountId: sub, callIds: [c!.v] })).toEqual([id]);
    expect(await list(owner, { subAccountId: sub, callIds: [] })).toEqual([]);
    // The client's own admin: nothing at all.
    expect(await list(client, { subAccountId: sub, callIds: [c!.v] })).toEqual([]);
    expect(await list(client, { subAccountId: sub })).toEqual([]);
    expect(await as(client, (tx) => getCallRecording(tx, id))).toBeNull();
    expect(await as(client, (tx) => getCallRecordingFile(tx, id))).toBeNull();
  });
});
