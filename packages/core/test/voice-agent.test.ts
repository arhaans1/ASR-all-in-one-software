import { randomUUID } from "node:crypto";
import { withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  beatVoiceCall, connectVoiceCall, createSubAccount, encryptSecret, endVoiceCall, getCallRecording, getVoiceAgentCard, listVoiceCalls, loadBrain, myVoiceCall, runCallTranscripts, runVoiceSummaries, runVoiceTool, runVoiceTurn, sentenceSplitter, turnMessages, listProviderVoices, listVoiceKeys, pickProviderVoice,
  saveBrain, saveVoiceKey, startCallRecording, startVoiceCall, voiceFirstLine, voiceTraining, voiceUsage, type AiChatRequest, type AiChatResult, type VoiceProvider, type VoiceTurnEvent,
} from "../src";

/** Calls with the voice Account Manager (docs/VOICE-AGENT.md), with the providers' APIs faked. */
let t: TestDb;
let owner: string, client: string, stranger: string, agencyId: string, sub: string;
const as = (id: string) => <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: id }, fn);
const service = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const agency = () => ({ agencyId, subAccountId: null });
const key = (provider: VoiceProvider, voice = "") => as(owner)((tx) => saveVoiceKey(tx, agency(), { provider, apiKey: `key-${provider}-0123456789abcdef`, voice })).then(() => as(owner)((tx) => tx.execute(sql`select app.ai_voice_key_use(${agencyId}::uuid, null, ${provider})`)));
const deps = (id: string, f: typeof fetch) => ({ asPerson: as(id), service, userId: id, fetch: f });
/** Starting twice within 3 seconds is refused. */
const rested = () => t.admin.execute(sql`update voice_agent_calls set created_at = created_at - interval '1 minute'`);
const openai = (sent: FormData[] = []) => (async (_u: string, init: RequestInit) => { sent.push(init.body as FormData); return new Response("v=0 answer", { status: 201, headers: { location: "/v1/realtime/calls/rtc_1" } }); }) as unknown as typeof fetch;
const clientCall = async (f: typeof fetch = openai()) => {
  await rested();
  const callId = await as(client)((tx) => startVoiceCall(tx, { agencyId: null, subAccountId: sub }));
  return { callId, ...(await connectVoiceCall(deps(client, f), { callId, sdp: "v=0 offer" })) };
};

beforeAll(async () => {
  process.env.APP_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");
  t = await createTestDb();
  [owner, client, stranger] = [await t.createUser("v-owner@example.com"), await t.createUser("v-client@example.com"), await t.createUser("v-stranger@example.com")];
  await t.admin.execute(sql`update profiles set full_name = 'Ravi Kumar' where id = ${client}`);
  agencyId = (await as(owner)((tx) => tx.execute<{ v: string }>(sql`select app.create_agency('Voice Agency', 'voice-agency') as v`)))[0]!.v;
  sub = await as(owner)((tx) => createSubAccount(tx, { agencyId, name: "Ravi Dental", timezone: "Asia/Kolkata" }));
  await t.admin.execute(sql`insert into sub_account_members (agency_id, sub_account_id, user_id, role) values (${agencyId}, ${sub}, ${client}, 'admin')`);
  await t.admin.execute(sql`insert into ai_agent_agency_access (agency_id, voice) values (${agencyId}, true)`);
  await t.admin.execute(sql`insert into ai_agent_account_access (agency_id, sub_account_id, voice) values (${agencyId}, ${sub}, true)`);
  await as(owner)((tx) => saveBrain(tx, agency(), owner, { displayName: "Asha", businessInfo: "Reviews happen every Monday.", faqs: [{ q: "Refunds?", a: "Within 7 days." }] }));
});
afterAll(() => t?.cleanup());
beforeEach(() => key("openai"));

describe("who can call", () => {
  it("shows the client its name, and nobody else; not when it's off, has no key or is out of minutes", async () => {
    expect(await as(client)((tx) => getVoiceAgentCard(tx, sub))).toEqual({ name: "Asha", avatar: "", notice: "" });
    expect(await as(owner)((tx) => getVoiceAgentCard(tx, sub))).toBeNull();
    expect(await as(stranger)((tx) => getVoiceAgentCard(tx, sub))).toBeNull();
    await expect(as(stranger)((tx) => startVoiceCall(tx, { agencyId: null, subAccountId: sub }))).rejects.toThrow();
    await expect(as(client)((tx) => startVoiceCall(tx, { agencyId, subAccountId: null }))).rejects.toThrow(/can't do that/);
    for (const [off, on] of [
      [sql`update ai_agent_account_access set voice = false`, sql`update ai_agent_account_access set voice = true`],
      [sql`update ai_agent_agency_access set voice = false`, sql`update ai_agent_agency_access set voice = true`],
      [sql`update ai_voice_keys set in_use = false`, sql`update ai_voice_keys set in_use = true where provider = 'openai'`],
      [sql`update ai_brains set monthly_minutes = 0`, sql`update ai_brains set monthly_minutes = null`],
    ] as const) {
      await t.admin.execute(off);
      expect(await as(client)((tx) => getVoiceAgentCard(tx, sub))).toBeNull();
      await t.admin.execute(on);
    }
  });

  it("lets many clients be on at once, but each person on one call", async () => {
    const a = await clientCall();
    const b = await clientCall();
    expect(await as(client)((tx) => myVoiceCall(tx, a.callId))).toBeNull();
    expect(await as(client)((tx) => myVoiceCall(tx, b.callId))).toMatchObject({ status: "active", subAccountId: sub });
    expect(await as(owner)((tx) => myVoiceCall(tx, b.callId))).toBeNull();
    await rested();
    const test = await as(owner)((tx) => startVoiceCall(tx, { agencyId, subAccountId: null }));
    await connectVoiceCall(deps(owner, openai()), { callId: test, sdp: "v=0" });
    expect(await as(client)((tx) => myVoiceCall(tx, b.callId))).not.toBeNull();
    await as(owner)((tx) => endVoiceCall(tx, test, "hung_up"));
    await as(client)((tx) => endVoiceCall(tx, b.callId, "hung_up"));
  });
});

describe("opening it", () => {
  it("OpenAI: our server makes the call; the training and only this person's own account are in it", async () => {
    await t.admin.execute(sql`insert into comm_meetings (conversation_id, topic_id, agency_id, sub_account_id, title, starts_at, ends_at, time_zone)
      select t.conversation_id, t.id, ${agencyId}, ${sub}, 'Campaign review', now() + interval '1 day', now() + interval '25 hours', 'Asia/Kolkata' from comm_topics t where t.conversation_id = app.comm_client_conversation(${sub}) and t.is_default`);
    const sent: FormData[] = [];
    const { connect, callId } = await clientCall(openai(sent));
    expect(connect).toMatchObject({ kind: "webrtc", sdp: "v=0 answer" });
    const session = JSON.parse(await (sent[0]!.get("session") as Blob).text()) as { instructions: string; audio: { output: { voice: string } }; tools: { name: string }[] };
    expect(session.instructions).toContain("Reviews happen every Monday.");
    expect(session.instructions).toContain("Ravi Kumar from Ravi Dental");
    expect(session.instructions).toContain("Campaign review");
    expect(session.instructions).toContain("don't claim to be human");
    expect(session.audio.output.voice).toBe("marin");
    expect(session.tools.map((x) => x.name)).toContain("end_call");
    expect(JSON.stringify(connect)).not.toContain("key-openai");
    await as(client)((tx) => endVoiceCall(tx, callId, "hung_up"));
  });

  it("xAI: a one-time token, never the key", async () => {
    await key("xai");
    const f = (async () => Response.json({ value: "tok" })) as unknown as typeof fetch;
    const { connect, callId } = await clientCall(f);
    expect(connect).toMatchObject({ kind: "xai", protocols: ["xai-client-secret.tok"], url: "wss://api.x.ai/v1/realtime?model=grok-voice-latest" });
    expect(JSON.stringify(connect)).not.toContain("key-xai");
    await as(client)((tx) => endVoiceCall(tx, callId, "hung_up"));
  });

  it("ElevenLabs: one agent, changed only when the training is, with the caller's own part filled in per call", async () => {
    await key("elevenlabs", "voice1");
    const asked: string[] = [];
    const f = (async (url: string, init: RequestInit = {}) => {
      asked.push(`${init.method ?? "GET"} ${new URL(url).pathname}`);
      if (init.method === "POST") expect(String(init.body)).not.toContain("Ravi");
      return url.includes("signed-url") ? Response.json({ signed_url: "wss://api.elevenlabs.io/v1/convai/conversation?agent_id=ag1&conversation_id=conv_1" }) : Response.json({ agent_id: "ag1" });
    }) as unknown as typeof fetch;
    const one = await clientCall(f);
    expect(one.connect).toMatchObject({ kind: "elevenlabs", protocols: ["convai"], init: { dynamic_variables: { call_context: expect.stringContaining("Ravi Dental") } } });
    await clientCall(f);
    await as(owner)((tx) => saveBrain(tx, agency(), owner, { dos: "Confirm dates" }));
    const last = await clientCall(f);
    const signed = "GET /v1/convai/conversation/get-signed-url";
    expect(asked).toEqual(["POST /v1/convai/agents/create", signed, signed, "PATCH /v1/convai/agents/ag1", signed]);
    await as(client)((tx) => endVoiceCall(tx, last.callId, "hung_up"));
  });

  it("Gemini Live: everything it was told is locked in a one-time token", async () => {
    await key("gemini");
    const asked: { url: string; body: { uses: number; bidiGenerateContentSetup: { model: string; systemInstruction: { parts: { text: string }[] }; tools: { functionDeclarations: { name: string; parameters?: { type: string } }[] }[] } } }[] = [];
    const f = (async (url: string, init: RequestInit) => { asked.push({ url, body: JSON.parse(String(init.body)) }); return Response.json({ name: "auth_tokens/one" }); }) as unknown as typeof fetch;
    const { connect, callId } = await clientCall(f);
    expect(connect).toMatchObject({ kind: "gemini", url: expect.stringContaining("access_token=auth_tokens%2Fone"), setup: { model: "models/gemini-live-1" } });
    expect(asked[0]!.body).toMatchObject({ uses: 1, bidiGenerateContentSetup: { model: "models/gemini-live-1" } });
    expect(asked[0]!.body.bidiGenerateContentSetup.systemInstruction.parts[0]!.text).toContain("Ravi Dental");
    expect(asked[0]!.body.bidiGenerateContentSetup.tools[0]!.functionDeclarations[0]).toMatchObject({ name: "search_knowledge", parameters: { type: "OBJECT" } });
    expect(JSON.stringify(connect)).not.toMatch(/key-gemini|Ravi Dental|Reviews happen/);
    await as(client)((tx) => endVoiceCall(tx, callId, "hung_up"));
  });

  it("a refused key: the agency's test says so, the client only that it didn't connect, and no call line is left", async () => {
    const no = (async () => new Response("bad key", { status: 401 })) as unknown as typeof fetch;
    await rested();
    const test = await as(owner)((tx) => startVoiceCall(tx, { agencyId, subAccountId: null }));
    await expect(connectVoiceCall(deps(owner, no), { callId: test, sdp: "v=0" })).rejects.toThrow(/OpenAI refused the key/);
    const lines = () => t.admin.execute<{ n: number }>(sql`select count(*)::int as n from comm_messages where sub_account_id = ${sub} and system_event ->> 'type' = 'call'`).then((r) => r[0]!.n);
    const before = await lines();
    await expect(clientCall(no)).rejects.toThrow(/didn't connect/);
    expect(await lines()).toBe(before);
  });
});

describe("during and after", () => {
  it("keeps the words, runs tools only on a live call, and stops at the time limit", async () => {
    const { callId } = await clientCall();
    expect(await as(client)((tx) => beatVoiceCall(tx, callId, [{ seq: 2, who: "person", text: "Refund milega?", at: 4 }, { seq: 1, who: "agent", text: "Namaste", at: 1 }]))).toBe(true);
    expect(await as(stranger)((tx) => beatVoiceCall(tx, callId, []))).toBe(false);
    const tool = (name: string, args = {}, who = client) => runVoiceTool({ asPerson: as(who), service, userId: who }, { callId, name, args });
    expect(await tool("search_knowledge", { query: "refunds" })).toMatchObject({ ok: true, text: expect.stringContaining("Within 7 days") });
    expect(await tool("drop_tables")).toMatchObject({ ok: false });
    expect(await tool("search_knowledge", { query: "refunds" }, stranger)).toMatchObject({ ok: false, end: true });
    expect(await tool("end_call")).toMatchObject({ end: true });
    await t.admin.execute(sql`update voice_agent_calls set answered_at = now() - interval '3 hours' where id = ${callId}`);
    expect(await as(client)((tx) => beatVoiceCall(tx, callId, []))).toBe(false);
    const [c] = await as(owner)((tx) => listVoiceCalls(tx, { agencyId, subAccountId: sub }));
    expect(c).toMatchObject({ id: callId, status: "ended", person: "Ravi Kumar", durationS: 20 * 60 + 60, summaryStatus: "pending" });
    expect(await as(client)((tx) => listVoiceCalls(tx, { agencyId }))).toEqual([]);
  });

  it("is recorded by the client's page, its transcript is what was said, and it's summed up for the next call", async () => {
    await t.admin.execute(sql`update voice_agent_calls set summary_status = 'none'`);
    const { callId } = await clientCall();
    await as(client)((tx) => beatVoiceCall(tx, callId, [{ seq: 1, who: "agent", text: "Namaste", at: 1 }, { seq: 2, who: "person", text: "Leads are slow", at: 5 }]));
    const session = randomUUID();
    const rec = (await as(client)((tx) => startCallRecording(tx, { callId, session, mime: "audio/webm", auto: true, voice: true })))!;
    expect(rec).toBeTruthy();
    await expect(as(stranger)((tx) => startCallRecording(tx, { callId, session, mime: "audio/webm", auto: true, voice: true }))).rejects.toThrow();
    await as(client)((tx) => tx.execute(sql`select app.comm_recording_part(${rec}::uuid, ${session}::uuid, 0, 3, 9000)`));
    await as(client)((tx) => endVoiceCall(tx, callId, "hung_up"));
    await as(client)((tx) => tx.execute(sql`select app.comm_recording_finish(${rec}::uuid, ${session}::uuid, false)`));
    const store = { read: async () => new Uint8Array([1, 2, 3]), write: async () => undefined, remove: async () => undefined };
    expect(await runCallTranscripts(service, { store, env: {}, fetch: (() => { throw new Error("no speech to text needed"); }) as unknown as typeof fetch })).toEqual({ done: 1, failed: 0 });
    expect(await as(owner)((tx) => getCallRecording(tx, rec))).toMatchObject({ status: "ready", transcript: { segments: [{ speaker: "Asha", text: "Namaste" }, { speaker: "Ravi Kumar", text: "Leads are slow", start: 5 }] } });
    expect(await as(client)((tx) => getCallRecording(tx, rec))).toBeNull();

    await t.admin.execute(sql`insert into agency_ai_keys (agency_id, provider, encrypted_key, key_hint) values (${agencyId}, 'openai', ${encryptSecret("sk-x")}, 'x')`);
    await t.admin.execute(sql`update voice_agent_calls set next_run_at = now()`);
    const fake = { provider: "openai" as const, model: "m", generate: async () => ({ data: { summary: "Ravi is worried about leads.", action_items: [{ text: "Check the campaign", owner: null }], decisions: [] }, inputTokens: 1, outputTokens: 1 }) };
    expect(await runVoiceSummaries(service, { client: () => fake as never })).toEqual({ summarized: 1, failed: 0 });
    const [c] = await as(owner)((tx) => listVoiceCalls(tx, { agencyId, subAccountId: sub }));
    expect(c).toMatchObject({ summary: "Ravi is worried about leads.", actionItems: [{ text: "Check the campaign", owner: null }], recordingId: rec });
    const sent: FormData[] = [];
    const next = await clientCall(openai(sent));
    expect(await (sent[0]!.get("session") as Blob).text()).toContain("Ravi is worried about leads.");
    // A page that went away: ended at its last sign of life.
    await t.admin.execute(sql`update voice_agent_calls set answered_at = now() - interval '5 minutes', last_beat_at = now() - interval '3 minutes' where id = ${next.callId}`);
    await runVoiceSummaries(service, { client: () => fake as never });
    const usage = await as(owner)((tx) => voiceUsage(tx, agencyId));
    expect(usage.find((u) => u.id === sub)!.seconds).toBeGreaterThanOrEqual(120);
    expect((await as(owner)((tx) => listVoiceCalls(tx, { agencyId, subAccountId: sub })))[0]).toMatchObject({ status: "ended", durationS: 120 });
  });

  it("greets in the chosen language, notice first", async () => {
    const b = await service((tx) => loadBrain(tx, agency()));
    expect(voiceFirstLine(b, "ASR", "Ravi Kumar")).toMatch(/^Namaste Ravi ji! Asha here from ASR/);
    b.settings.greeting = "Hello {name}!";
    b.settings.callNotice = "This call is recorded.";
    expect(voiceFirstLine(b, "ASR", "")).toBe("This call is recorded. Hello!");
    expect(voiceTraining(b, "ASR")).toContain("Asha, the account manager at ASR");
  });
});

describe("mixed mode", () => {
  const PCM = new Uint8Array(3200);
  /** Sarvam's side: hears `heard`, and speaks with three bytes, so samples are split between chunks. */
  const sarvam = (heard: string, spoken: string[] = []) => (async (url: string, init: RequestInit) => {
    if (url.endsWith("/speech-to-text")) return Response.json({ transcript: heard });
    const text = url.endsWith("/clone/stream") ? `clone ${String((init.body as FormData).get("voice_id"))}` : (JSON.parse(String(init.body)) as { text: string }).text;
    spoken.push(text);
    return new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array([1, 2, 3])); c.enqueue(new Uint8Array([4])); c.close(); } }));
  }) as unknown as typeof fetch;
  const thinks = (answers: ((r: AiChatRequest) => { text?: string; tool?: [string, Record<string, unknown>] })[]) => () => ({
    provider: "openai" as const, model: "m",
    async chat(r: AiChatRequest): Promise<AiChatResult> {
      const a = answers.shift()!(r);
      for (const piece of (a.text ?? "").match(/.{1,7}/gsu) ?? []) r.onText?.(piece);
      return { message: { role: "assistant", text: a.text ?? "", toolCalls: a.tool ? [{ id: "t1", name: a.tool[0], args: a.tool[1] }] : [] }, stop: a.tool ? "tool_use" : "end", inputTokens: 1, outputTokens: 1 };
    },
  });
  const turn = async (who: string, callId: string, f: typeof fetch, client?: ReturnType<typeof thinks>, input: { audio?: Uint8Array | null; cut?: boolean; lines?: { who: "agent" | "person"; text: string }[] } = {}) => {
    const got: VoiceTurnEvent[] = [];
    await runVoiceTurn({ ...deps(who, f), client }, { callId, audio: PCM, lines: [], hint: "", cut: false, ...input }, (e) => got.push(e), new AbortController().signal);
    return got;
  };

  it("Sarvam alone: greets, hears, looks something up and answers sentence by sentence; nothing it was told is left after", async () => {
    await key("sarvam");
    const { connect, callId } = await clientCall(sarvam(""));
    expect(connect).toEqual({ kind: "turns" });
    const spoken: string[] = [];
    expect(await turn(client, callId, sarvam("", spoken), undefined, { audio: null })).toEqual([{ t: "say", text: expect.stringContaining("नमस्ते Ravi जी! Asha here") }, { t: "audio", d: "AQI=" }, { t: "audio", d: "AwQ=" }]);
    const asked: AiChatRequest[] = [];
    const events = await turn(client, callId, sarvam("Refund मिलेगा?", spoken), thinks([
      (r) => (asked.push({ ...r, messages: [...r.messages] }), { text: "एक second. ", tool: ["search_knowledge", { query: "refunds" }] }),
      (r) => (asked.push({ ...r, messages: [...r.messages] }), { text: "हाँ जी, 7 दिन में। **और कुछ?**" }),
    ]), { lines: [{ who: "agent", text: "Namaste" }] });
    expect(events.filter((e) => e.t !== "audio")).toEqual([{ t: "heard", text: "Refund मिलेगा?" }, { t: "say", text: "एक second." }, { t: "say", text: "हाँ जी, 7 दिन में।" }, { t: "say", text: "और कुछ?" }]);
    expect(asked[0]!.system).toContain("Ravi Kumar from Ravi Dental");
    expect(asked[0]!.messages.at(-1)).toEqual({ role: "user", text: "Refund मिलेगा?" });
    expect(JSON.stringify(asked[1]!.messages.at(-1))).toContain("Within 7 days");
    expect((await turn(client, callId, sarvam("Bye"), thinks([() => ({ text: "Bye!", tool: ["end_call", {}] })]))).at(-1)).toEqual({ t: "bye" });
    // A cough isn't a turn; nobody else can use the call, and no person can read what it was told.
    expect(await turn(client, callId, sarvam("..."))).toEqual([{ t: "heard", text: "..." }]);
    expect(await turn(stranger, callId, sarvam("Hi"))).toEqual([{ t: "error", message: expect.any(String) }]);
    await expect(as(client)((tx) => tx.execute(sql`select app.voice_turn_load(${callId}::uuid, ${client}::uuid)`))).rejects.toThrow();
    await expect(as(owner)((tx) => tx.execute(sql`select session from voice_agent_calls`))).rejects.toThrow();
    await as(client)((tx) => endVoiceCall(tx, callId, "hung_up"));
    expect((await t.admin.execute<{ session: unknown }>(sql`select session from voice_agent_calls where id = ${callId}`))[0]!.session).toBeNull();
    expect(await turn(client, callId, sarvam("Hi"))).toEqual([{ t: "error", message: expect.any(String) }]);
  });

  it("another AI thinks: needs its key, and the agency's test hears what's wrong", async () => {
    await as(owner)((tx) => saveVoiceKey(tx, agency(), { provider: "elevenlabs", apiKey: "key-elevenlabs-0123456789", voice: "v1", mind: "anthropic:claude-haiku-5-5" }));
    await as(owner)((tx) => tx.execute(sql`select app.ai_voice_key_use(${agencyId}::uuid, null, 'elevenlabs')`));
    const test = async () => { await rested(); return as(owner)((tx) => startVoiceCall(tx, { agencyId, subAccountId: null })); };
    await expect(connectVoiceCall(deps(owner, sarvam("")), { callId: await test(), sdp: null })).rejects.toThrow(/Claude.*key under AI settings/);
    await t.admin.execute(sql`insert into agency_ai_keys (agency_id, provider, encrypted_key, key_hint) values (${agencyId}, 'anthropic', ${encryptSecret("sk-ant")}, 'x')`);
    const callId = await test();
    expect((await connectVoiceCall(deps(owner, sarvam("")), { callId, sdp: null })).connect).toEqual({ kind: "turns" });
    const no = (async () => new Response("no", { status: 401 })) as unknown as typeof fetch;
    expect(await turn(owner, callId, no)).toEqual([{ t: "error", message: expect.stringContaining("ElevenLabs refused the key") }]);
    await as(owner)((tx) => endVoiceCall(tx, callId, "hung_up"));
    // Changing only the voice keeps who thinks; the provider itself again clears it. Others can't change it.
    await as(owner)((tx) => saveVoiceKey(tx, agency(), { provider: "elevenlabs", voice: "v2" }));
    const saved = async () => (await as(owner)((tx) => listVoiceKeys(tx, agency()))).find((k) => k.provider === "elevenlabs");
    expect(await saved()).toMatchObject({ voice: "v2", mind: "anthropic", mindModel: "claude-haiku-5-5" });
    await as(owner)((tx) => saveVoiceKey(tx, agency(), { provider: "elevenlabs", mind: "" }));
    expect(await saved()).toMatchObject({ voice: "v2", mind: "", mindModel: "" });
    await expect(as(client)((tx) => tx.execute(sql`select app.ai_voice_key_mind(${agencyId}::uuid, null, 'elevenlabs', 'openai', '')`))).rejects.toThrow();
  });

  it("lists their voices, cloned first, and adds a library one before using it", async () => {
    await key("elevenlabs");
    const posted: string[] = [];
    const f = (async (url: string, init: RequestInit = {}) => {
      if (init.method === "POST") { posted.push(new URL(url).pathname); return Response.json({ voice_id: "mine1" }); }
      return Response.json({ voices: url.includes("shared") ? [{ voice_id: "lib1", public_owner_id: "own1", name: "Anika", accent: "indian" }] : [{ voice_id: "a", name: "Basic", category: "premade" }, { voice_id: "b", name: "Me", category: "cloned" }] });
    }) as unknown as typeof fetch;
    const d = { asPerson: as(owner), service, fetch: f };
    expect((await listProviderVoices(d, agency(), "elevenlabs")).map((v) => [v.id, v.cloned, v.from])).toEqual([["b", true, null], ["a", false, null], ["lib1", false, "own1"]]);
    await pickProviderVoice(d, agency(), "elevenlabs", { id: "lib1", name: "Anika", from: "own1" });
    expect(posted).toEqual(["/v1/voices/add/own1/lib1"]);
    expect((await as(owner)((tx) => listVoiceKeys(tx, agency()))).find((k) => k.provider === "elevenlabs")).toMatchObject({ voice: "mine1" });
    await expect(listProviderVoices({ ...d, asPerson: as(client) }, agency(), "elevenlabs")).rejects.toThrow(/can't change/);
  });

  it("cuts sentences as they're written, and keeps the chat in turns", () => {
    const out: string[] = [];
    const s = sentenceSplitter((x) => out.push(x));
    for (const c of "Dr. Ravi, spend Rs. 2.5 lakh tha. ठीक है? हाँ।चलिए\n- next step") s.add(c);
    expect(out).toEqual(["Dr. Ravi, spend Rs. 2.5 lakh tha.", "ठीक है?", "हाँ।", "चलिए"]);
    s.end();
    expect(out.at(-1)).toBe("- next step");
    expect(turnMessages([{ who: "agent", text: "Hi." }, { who: "agent", text: "Hello?" }, { who: "person", text: "Yes" }], "Who is it?")).toEqual([
      { role: "user", text: "(The call just connected.)" }, { role: "assistant", text: "Hi. Hello?", toolCalls: [] }, { role: "user", text: "Yes\nWho is it?" },
    ]);
  });
});
