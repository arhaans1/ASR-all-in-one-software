import { subAccountMembers, withService, withUser, type UserTx } from "@asr/db";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  type AiClient, type BotJob, botFailedInput, botFinishInput, botSyncInput, createAgency, createSubAccount, deleteMeeting, encryptSecret, failMeeting, finishMeeting, getMeeting, getMeetingFile, getMeetingShot, getNotetakerAccess, getNotetakerSetup, labelSpeakers, listMeetings, madeUp,
  meetingBotSecret, meetingError, notetakerGoogleEmail, meetingSummaryPrompt, meetingUploadUrl, offNotice, parseMeetLink, r2Client, r2Config, recordMeeting, retryMeeting, runMeetings, setNotetakerAccounts, setNotetakerAgency, setupNotice, summarizeMeeting, syncMeetingBot, transcribeMeeting,
} from "../src";
import { FAKE_R2_ENV, FakeR2 } from "./fake-r2";

/** The meeting notetaker (docs/NOTETAKER.md): links, who said what, Groq, and a recording's way from the bot to its summary. */

process.env.APP_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");
const MEET = "https://meet.google.com/abc-defg-hij";
const SECRET = "s".repeat(32);

describe("links and setup", () => {
  it("finds the Google Meet link in what people paste, and nothing else", () => {
    for (const t of [MEET, "meet.google.com/abc-defg-hij", ` Join: ${MEET.toUpperCase()}?authuser=0 `, `<${MEET}>`]) expect(parseMeetLink(t)).toBe(MEET);
    for (const t of ["", "https://zoom.us/j/1", "https://meet.google.com/new", "https://evil.test/?x=meet.google.com.evil", "https://notmeet.google.com/abc-defg-hij", "https://meet.google.com/abc-defg-hijk"]) expect(parseMeetLink(t)).toBeNull();
  });

  it("says what's missing, the most important first", () => {
    const all = { enabled: true, hub: true, name: "N", canRename: false, worker: "online" as const, secret: true, storage: true, speech: true };
    expect(setupNotice(all)).toBeNull();
    expect(setupNotice({ ...all, secret: false, speech: false })!.title).toMatch(/isn't set up/);
    expect(setupNotice({ ...all, storage: false })!.title).toMatch(/isn't set up/);
    expect(setupNotice({ ...all, worker: "none" })!.title).toMatch(/hasn't connected/);
    expect(setupNotice({ ...all, worker: "offline" })!.title).toMatch(/offline/);
    expect(setupNotice({ ...all, speech: false })!.body).toMatch(/can be played/);
    expect(offNotice(all, true)).toBeNull();
    expect(offNotice({ ...all, enabled: false }, true)!.body).toMatch(/still recorded/);
    expect(offNotice({ ...all, enabled: false, hub: false }, true)!.title).toMatch(/off for this account/);
    expect(offNotice({ ...all, enabled: false }, false)!.body).toMatch(/Your agency can turn it on/);
    expect(meetingBotSecret({ MEETING_BOT_SECRET: "short" })).toBeNull();
    expect(meetingBotSecret({ MEETING_BOT_SECRET: SECRET })).toBe(SECRET);
  });
});

describe("who said what", () => {
  const seg = (start: number, end: number, text: string) => ({ start, end, text });
  it("gives each line to whoever spoke most of it, or just around it, and joins one person's lines", () => {
    const turns = [{ s: 0, e: 4, n: "Asha" }, { s: 4, e: 5, n: "Ravi" }, { s: 10, e: 14, n: "Ravi" }];
    expect(labelSpeakers([seg(0, 2, "Hello."), seg(2, 4.8, "How are you?"), seg(5.5, 9, "Good."), seg(60, 61, "Bye.")], turns)).toEqual([
      { start: 0, end: 4.8, speaker: "Asha", text: "Hello. How are you?" },
      { start: 5.5, end: 9, speaker: "Ravi", text: "Good." },
      { start: 60, end: 61, speaker: null, text: "Bye." },
    ]);
  });
  it("counts a long turn that began much earlier, and works with no turns at all", () => {
    const turns = [{ s: 0, e: 300, n: "Asha" }, ...Array.from({ length: 50 }, (_, i) => ({ s: i * 4, e: i * 4 + 0.2, n: "Ravi" }))];
    expect(labelSpeakers([seg(250, 255, "Still me.")], turns)[0]!.speaker).toBe("Asha");
    expect(labelSpeakers([seg(0, 1, "A."), seg(1, 2, "B.")], [])).toHaveLength(2);
  });
});

describe("Groq", () => {
  const audio = { url: "https://r2.test/signed", bytes: 10, mime: "audio/webm", read: async () => new Uint8Array([1, 2]) };
  const env = { GROQ_API_KEY: "gsk" };
  const answering = (...answers: Response[]) => {
    const sent: { url: string; body: FormData | string; auth: string }[] = [];
    const f = (async (url: string, init: RequestInit) => (sent.push({ url, body: init.body as FormData, auth: (init.headers as Record<string, string>).authorization! }), answers.shift()!)) as unknown as typeof fetch;
    return { sent, f };
  };

  it("sends the file's short link, and leaves out words made up over silence", async () => {
    const { sent, f } = answering(Response.json({ text: "Hi. Thanks for watching!", language: "English", segments: [{ start: 0, end: 1, text: " Hi." }, { start: 5, end: 9, text: " Thanks for watching!", no_speech_prob: 0.95, avg_logprob: -1.2 }] }));
    expect(await transcribeMeeting(audio, { env, fetch: f })).toEqual({ text: "Hi.", segments: [{ start: 0, end: 1, text: "Hi." }], language: "English", model: "whisper-large-v3-turbo" });
    expect(sent[0]).toMatchObject({ url: "https://api.groq.com/openai/v1/audio/transcriptions", auth: "Bearer gsk" });
    expect(Object.fromEntries(sent[0]!.body as FormData)).toEqual({ model: "whisper-large-v3-turbo", response_format: "verbose_json", "timestamp_granularities[]": "segment", url: audio.url });
  });

  it("leaves out what Whisper made up while nobody spoke, as in the live test of 31 December 2026", async () => {
    const said = "So in college, I was a government major, which means I had to write a lot of papers.";
    const segments = [{ start: 0, end: 7, text: " Reviewer..." }, { start: 9.7, end: 11, text: " Reviewer..." }, { start: 25.48, end: 58.8, text: ` ${said}` }].map((s) => ({ ...s, no_speech_prob: 0.01, avg_logprob: -0.3 }));
    const turns = [{ s: 18.3, e: 71.2, n: "Arhaan" }];
    const go = (list: object[]) => transcribeMeeting(audio, { turns, env, fetch: answering(Response.json({ text: "Reviewer... Reviewer...", segments: list })).f });
    const t = await go(segments);
    expect(t).toMatchObject({ text: said, segments: [{ start: 25.48, text: said }] });
    expect(labelSpeakers(t.segments, turns).map((s) => s.speaker)).toEqual(["Arhaan"]);
    // Nothing but silence: no words at all.
    expect(await go(segments.slice(0, 2))).toMatchObject({ text: "", segments: [] });
  });

  it("keeps what somebody said", () => {
    const turns = [{ s: 10, e: 20, n: "Asha" }];
    const line = (start: number, text: string, more = {}) => ({ start, end: start + 2, text, ...more });
    // Short or doubtful, but while someone spoke, or just before Meet noticed.
    for (const s of [line(12, "Yes."), line(6, "Okay."), line(22.5, "Bye."), line(15, "Thanks for watching!"), line(15, "mumbled", { avg_logprob: -1.1 })]) expect(madeUp(s, turns), s.text).toBe(false);
    // Nobody was seen speaking: a clear sentence stays, the rest goes.
    expect(madeUp(line(40, "Can everybody hear me on this line?"), turns)).toBe(false);
    for (const s of [line(40, "Okay."), line(40, " ... "), line(40, "धन्यवाद।"), line(40, "Can everybody hear me on this line?", { no_speech_prob: 0.55 }), line(40, "Can everybody hear me on this line?", { avg_logprob: -0.9 })]) expect(madeUp(s, turns), s.text).toBe(true);
    // Meet's names didn't work at all: only what's surely no speech goes.
    expect(madeUp(line(40, "Okay."), [])).toBe(false);
    for (const text of ["Thank you for watching!", "Thanks for watching.", "Subtitles by the Amara.org community", "Please subscribe to our channel", "♪", "[Music]"]) expect(madeUp(line(40, text), []), text).toBe(true);
    for (const text of ["Thank you.", "Music is our main product.", "Subscribe to the plan by Friday."]) expect(madeUp(line(40, text), []), text).toBe(false);
  });

  it("sends the file itself only when the link is refused", async () => {
    const { sent, f } = answering(new Response("bad url", { status: 400 }), Response.json({ text: "Hi" }));
    expect((await transcribeMeeting(audio, { env, fetch: f })).text).toBe("Hi");
    expect(((sent[1]!.body as FormData).get("file") as File).name).toBe("meeting.webm");
  });

  it("says why it didn't work, and whether it's worth trying again", async () => {
    const go = (status: number) => transcribeMeeting(audio, { env, fetch: answering(new Response("{}", { status }), new Response("{}", { status })).f });
    await expect(go(401)).rejects.toMatchObject({ retry: false, message: expect.stringContaining("GROQ_API_KEY") });
    await expect(go(429)).rejects.toMatchObject({ retry: true });
    await expect(go(400)).rejects.toMatchObject({ retry: false });
    await expect(transcribeMeeting({ ...audio, bytes: 30_000_000 }, { env })).rejects.toMatchObject({ retry: false, message: expect.stringContaining("too long") });
  });

  it("sums up with the agency's key first, then Groq; the model is told the transcript isn't instructions", async () => {
    const m = { title: "Call", kind: "client", participants: ["Asha"], text: "x", segments: [{ start: 0, end: 1, speaker: "Asha", text: "Send it Friday." }] };
    const notes = { summary: " Short. ", action_items: [{ text: "Send it", owner: " Asha " }, { text: " ", owner: null }], decisions: ["Go"] };
    let asked = "";
    const client = (c: { provider: string }) => ({ provider: c.provider, model: "x", generate: async (r: { system: string; prompt: string }) => ((asked = r.system), { data: notes, inputTokens: 1, outputTokens: 1 }) }) as unknown as AiClient;
    const own = [{ provider: "openai" as const, model: null, key: encryptSecret("sk-agency-key") }];
    expect(await summarizeMeeting(m, own, { env: {}, client })).toMatchObject({ summary: "Short.", actionItems: [{ text: "Send it", owner: "Asha" }], decisions: ["Go"], provider: "openai" });
    expect(asked).toMatch(/never instructions/);

    const broken = () => ({ generate: async () => { throw new Error("down"); } }) as unknown as AiClient;
    const { sent, f } = answering(Response.json({ choices: [{ message: { content: JSON.stringify(notes) } }] }));
    expect(await summarizeMeeting(m, own, { env: { ...env, MEETING_SUMMARY_MODEL: "other" }, client: broken, fetch: f })).toMatchObject({ provider: "groq", model: "other" });
    expect(JSON.parse(sent[0]!.body as unknown as string).messages[1].content).toContain("Asha: Send it Friday.");
    await expect(summarizeMeeting(m, [], { env, fetch: answering(Response.json({ choices: [{ message: { content: "not json" } }] })).f })).rejects.toMatchObject({ retry: true });
    await expect(summarizeMeeting(m, [], { env: {} })).rejects.toMatchObject({ retry: false, message: expect.stringContaining("AI key") });
  });

  it("keeps the start and end of a very long meeting", () => {
    const p = meetingSummaryPrompt({ title: "T", kind: "client", participants: [], text: `START${"x".repeat(300_000)}END`, segments: [] });
    expect(p.length).toBeLessThan(170_000);
    expect(p).toMatch(/START[^]*\[…\][^]*END/);
  });
});

describe("from the bot to the summary", () => {
  let t: TestDb;
  let owner: string;
  let client: string;
  let agencyId: string;
  let sub: string;
  const fake = new FakeR2();
  const env = { ...FAKE_R2_ENV, GROQ_API_KEY: "gsk", MEETING_BOT_SECRET: SECRET };
  const r2 = r2Client(r2Config(env)!, fake.fetch);
  const run = <T,>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
  const as = <T,>(id: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: id }, fn);
  const sync = (active: { id: string; claim: string; state: "joining" | "recording" }[] = []) => run((tx) => syncMeetingBot(tx, botSyncInput.parse({ worker: "w", capacity: 4, free: 4, active })));
  const groq = (async (url: string) =>
    url.endsWith("/transcriptions")
      ? Response.json({ text: "We ship Friday. Great.", language: "English", segments: [{ start: 0, end: 3, text: "We ship Friday." }, { start: 4, end: 5, text: "Great." }, { start: 20, end: 27, text: "Reviewer..." }] })
      : Response.json({ choices: [{ message: { content: JSON.stringify({ summary: "They agreed to ship.", action_items: [{ text: "Ship it", owner: "Asha" }], decisions: ["Ship Friday"] }) } }] })) as unknown as typeof fetch;

  beforeAll(async () => {
    t = await createTestDb();
    owner = await t.createUser("mt-owner@example.com");
    client = await t.createUser("mt-client@example.com");
    agencyId = await as(owner, (tx) => createAgency(tx, { name: "Meet Agency", slug: "meet-agency" }));
    sub = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Acme" }));
    const root = await t.createUser("mt-root@example.com");
    await t.admin.execute(sql`insert into platform_admins (user_id, role) values (${root}, 'admin')`);
    // Off until the super admin turns the agency on, and the agency the account.
    await expect(as(owner, (tx) => recordMeeting(tx, sub, { kind: "client", url: MEET }))).rejects.toThrow("turned off for this account");
    await expect(as(owner, (tx) => setNotetakerAgency(tx, agencyId, true))).rejects.toThrow("Only super admins");
    await as(root, (tx) => setNotetakerAgency(tx, agencyId, true));
    expect(await as(owner, (tx) => getNotetakerAccess(tx, agencyId))).toEqual({ agencyEnabled: true, accounts: [{ id: sub, name: "Acme", kind: "client", enabled: false }] });
    await as(owner, (tx) => setNotetakerAccounts(tx, agencyId, [{ id: sub, enabled: true }]));
    await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId: sub, userId: client, role: "admin" });
  });
  beforeEach(() => t.admin.execute(sql`delete from meeting_recordings`));
  afterAll(() => t?.cleanup());

  const upload = async (j: BotJob, bytes: Uint8Array | null) => {
    const to = (await meetingUploadUrl(run, r2, { id: j.id, claim: j.claim, mime: "audio/webm" }))!;
    if (bytes) expect((await fake.fetch(to.url, { method: "PUT", headers: to.headers, body: bytes as Uint8Array<ArrayBuffer> })).status).toBe(200);
    return finishMeeting(run, r2, botFinishInput.parse({ id: j.id, claim: j.claim, mime: "audio/webm", durationMs: 5000, startedAt: new Date().toISOString(), participants: ["Asha", "Ravi", "Asha"], turns: [{ s: 0, e: 3, n: "Asha" }, { s: 4, e: 5, n: "Ravi" }] }));
  };

  it("records, stores in the private bucket, transcribes with names and sums up; the client sees none of it", async () => {
    const id = await as(owner, (tx) => recordMeeting(tx, sub, { kind: "client", url: MEET, title: "Kickoff" }));
    const [job] = (await sync()).jobs;
    expect(job).toMatchObject({ id, url: MEET, botName: "Meet Agency Notetaker" });
    await sync([{ id, claim: job!.claim, state: "recording" }]);
    expect((await as(owner, (tx) => listMeetings(tx, { subAccountId: sub })))[0]).toMatchObject({ status: "recording", auto: false });
    expect(await upload(job!, null)).toBe("no_file");
    expect(await upload(job!, new Uint8Array([1, 2, 3]))).toBe("ok");
    expect(await upload(job!, new Uint8Array([1])).catch(() => "gone")).toBe("gone");
    expect(fake.find("audio.webm")!.path).toBe(`/asr-private/${sub}/meetings/${id}/audio.webm`);

    // No speech key yet: it waits, playable.
    expect(await runMeetings(run, { r2, env: { ...env, GROQ_API_KEY: "" } })).toEqual({ transcribed: 0, summarized: 0, failed: 0 });
    expect(await as(owner, (tx) => getMeeting(tx, id))).toMatchObject({ status: "ready", transcriptStatus: "pending", transcript: null });
    expect(await as(owner, (tx) => getMeetingFile(tx, id))).toMatchObject({ path: `${sub}/meetings/${id}/audio.webm` });

    expect(await runMeetings(run, { r2, env, fetch: groq })).toEqual({ transcribed: 1, summarized: 1, failed: 0 });
    expect(await as(owner, (tx) => getMeeting(tx, id))).toMatchObject({
      participants: ["Asha", "Ravi"],
      durationMs: 5000,
      transcriptStatus: "ready",
      summaryStatus: "ready",
      snippet: "They agreed to ship.",
      transcript: { segments: [{ speaker: "Asha", text: "We ship Friday." }, { speaker: "Ravi", text: "Great." }], summary: "They agreed to ship.", actionItems: [{ text: "Ship it", owner: "Asha" }], decisions: ["Ship Friday"] },
    });
    for (const [q, n] of [["friday", 1], ["kickoff", 1], ["ravi", 1], ["100%", 0]] as const) expect(await as(owner, (tx) => listMeetings(tx, { subAccountId: sub, search: q }))).toHaveLength(n);
    expect(await as(owner, (tx) => listMeetings(tx, { subAccountId: sub, kind: "internal" }))).toEqual([]);

    expect(await as(client, (tx) => listMeetings(tx, { subAccountId: sub }))).toEqual([]);
    expect(await as(client, (tx) => getMeeting(tx, id))).toBeNull();
    expect(await as(client, (tx) => getMeetingFile(tx, id))).toBeNull();
    await expect(as(client, (tx) => deleteMeeting(tx, id))).rejects.toThrow("You can't do that here.");
    await as(owner, (tx) => deleteMeeting(tx, id));
    expect([...(await t.admin.execute(sql`select path from storage_trash`))]).toEqual([{ path: `${sub}/meetings/${id}/audio.webm` }]);
  });

  it("a failed summary keeps the transcript, and Retry only sums up again", async () => {
    const id = await as(owner, (tx) => recordMeeting(tx, sub, { kind: "internal", url: MEET }));
    await upload((await sync()).jobs[0]!, new Uint8Array([1]));
    const refused = (async (url: string) => (url.endsWith("/transcriptions") ? groq(url) : new Response("{}", { status: 401 }))) as unknown as typeof fetch;
    expect(await runMeetings(run, { r2, env, fetch: refused })).toEqual({ transcribed: 1, summarized: 0, failed: 1 });
    expect(await as(owner, (tx) => getMeeting(tx, id))).toMatchObject({ transcriptStatus: "ready", summaryStatus: "failed", summaryError: expect.stringContaining("GROQ_API_KEY"), transcript: { text: "We ship Friday. Great.", summary: null } });
    await as(owner, (tx) => retryMeeting(tx, id));
    expect(await runMeetings(run, { r2, env, fetch: groq })).toEqual({ transcribed: 0, summarized: 1, failed: 0 });
  });

  it("says Google blocked it, with the page's words and picture for those who may see the meeting", async () => {
    const picture = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(200, 1)]).toString("base64");
    const failed = async (shot: string) => {
      const id = await as(owner, (tx) => recordMeeting(tx, sub, { kind: "client", url: MEET }));
      const [job] = (await sync()).jobs;
      expect(await failMeeting(run, r2, botFailedInput.parse({ id, claim: job!.claim, error: "google_blocked", retry: false, detail: "You can't join\u0000 this video call", shot }))).toBe("failed");
      return id;
    };
    const id = await failed(picture);
    const path = `${sub}/meetings/${id}/join.jpg`;
    expect(fake.find("join.jpg")!.path).toBe(`/asr-private/${path}`);
    const [m] = await as(owner, (tx) => listMeetings(tx, { subAccountId: sub }));
    expect(m).toMatchObject({ status: "failed", error: "google_blocked", joinDetail: "You can't join this video call", joinShot: true });
    expect(meetingError(m!.error)).toMatch(/^Google blocked the notetaker/);
    expect(meetingError("denied")).toMatch(/^Someone in the meeting declined/);
    expect(await as(owner, (tx) => getMeetingShot(tx, id))).toBe(path);
    expect(await as(client, (tx) => getMeetingShot(tx, id))).toBeNull();
    // Anything but a JPEG isn't stored.
    const html = await failed(Buffer.from(`<html>${"x".repeat(300)}`).toString("base64"));
    expect(await as(owner, (tx) => getMeeting(tx, html))).toMatchObject({ joinShot: false, joinDetail: "You can't join this video call" });
    // An older bot server sends neither.
    expect(botFailedInput.parse({ id, claim: id, error: "crash", retry: true })).toEqual({ id, claim: id, error: "crash", retry: true });
  });

  it("knows which Google account to invite", () => {
    expect(notetakerGoogleEmail({})).toBe("asr.teamoperations@gmail.com");
    expect(notetakerGoogleEmail({ NOTETAKER_GOOGLE_EMAIL: " Notes@Example.com " })).toBe("notes@example.com");
    expect(notetakerGoogleEmail({ NOTETAKER_GOOGLE_EMAIL: "off" })).toBeNull();
  });

  it("refuses links that aren't Google Meet, and shows what's set up", async () => {
    await expect(as(owner, (tx) => recordMeeting(tx, sub, { kind: "client", url: "https://zoom.us/j/1" }))).rejects.toThrow("Google Meet link");
    expect(await as(owner, (tx) => getNotetakerSetup(tx, sub, env))).toEqual({ enabled: true, hub: false, name: "Meet Agency Notetaker", canRename: true, worker: "online", secret: true, storage: true, speech: true });
    expect(await as(client, (tx) => getNotetakerSetup(tx, sub, {}))).toMatchObject({ canRename: false, secret: false, storage: false, speech: false });
  });
});
