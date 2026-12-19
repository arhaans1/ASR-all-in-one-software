import { agencyMembers, subAccountMembers, withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { createECDH } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addCallCandidates,
  answerCall,
  callBack,
  callClient,
  callConnected,
  callIceServers,
  callIceServersFor,
  cloudflareIceServers,
  clientChatGeneral,
  createAgency,
  createSubAccount,
  endCall,
  finishVoiceNote,
  describeCall,
  formatCallDuration,
  formatCallHours,
  formatHourLabel,
  getCall,
  getCallAvailability,
  incomingCalls,
  listCallbacks,
  listCallLog,
  listCallSettings,
  listCommMessages,
  postCommMessage,
  pushVapidKeys,
  recordVoiceNote,
  requestCallback,
  restartCall,
  saveCallSettings,
  sendCallAlert,
  setCallStatus,
  sniffVoiceNote,
  startCall,
  updateCallback,
  UserFacingError,
  voiceNoteType,
  microphoneProblem,
  voiceNoteUploadTarget,
  type ChatFileStore,
} from "../src";

const WEBM = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0x82, 0x84]), Buffer.from("webm"), Buffer.alloc(64, 0)]);
const OGG = Buffer.concat([Buffer.from("OggS"), Buffer.alloc(40, 0)]);
const M4A = Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from("ftypM4A "), Buffer.alloc(40, 0)]);
const SDP = "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\n";

describe("calls without a database", () => {
  it("describes a finished call for each person", () => {
    const am = { id: "a", name: "Asha Rao" };
    const cl = { id: "c", name: "Chris Lee" };
    expect(describeCall({ status: "ended", caller: am, callee: cl, durationS: 192 }, "a")).toEqual({ title: "You called Chris", detail: "3:12", missed: false, outgoing: true });
    expect(describeCall({ status: "missed", caller: am, callee: cl, durationS: null }, "c")).toMatchObject({ title: "Missed call from Asha", detail: "Missed", missed: true });
    expect(describeCall({ status: "cancelled", caller: am, callee: cl, durationS: null }, "a")).toMatchObject({ detail: "No answer", missed: false });
    expect(describeCall({ status: "declined", caller: cl, callee: am, durationS: null }, "x")).toMatchObject({ title: "Chris called Asha", detail: "Declined", outgoing: false });
    expect(describeCall({ status: "failed", caller: cl, callee: am, durationS: null }, "a").detail).toBe("Couldn't connect");
  });
  it("formats durations and office hours", () => {
    expect(formatCallDuration(0)).toBe("0:00");
    expect(formatCallDuration(75_000)).toBe("1:15");
    expect(formatCallDuration(3_725_000)).toBe("1:02:05");
    expect(formatHourLabel("10:00")).toBe("10 am");
    expect(formatHourLabel("19:30")).toBe("7:30 pm");
    expect(formatHourLabel("00:00")).toBe("12 am");
    expect(formatCallHours({ days: ["mon", "tue", "wed", "thu", "fri"], from: "10:00", to: "19:00", timezone: "Asia/Kolkata" })).toBe("Mon–Fri, 10 am–7 pm (Asia/Kolkata)");
    expect(formatCallHours({ days: ["sat", "mon", "tue"], from: "09:00", to: "12:00", timezone: "UTC" })).toBe("Mon, Tue, Sat, 9 am–12 pm (UTC)");
    expect(formatCallHours({ days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"], from: "00:00", to: "23:59", timezone: "UTC" })).toMatch(/^Every day/);
  });

  it("uses STUN, and TURN only when it's set up", () => {
    expect(callIceServers()).toHaveLength(1);
    expect(callIceServers({ url: "turn:turn.example.com:3478, turns:turn.example.com:5349,http://nope", username: "u", credential: "c" })[1]).toEqual({
      urls: ["turn:turn.example.com:3478", "turns:turn.example.com:5349"], username: "u", credential: "c",
    });
  });

  it("asks Cloudflare for short-lived TURN credentials, reuses them for an hour and falls back to STUN", async () => {
    const answer = {
      iceServers: [
        { urls: ["stun:stun.cloudflare.com:3478", "stun:stun.cloudflare.com:443"] },
        { urls: ["turn:turn.cloudflare.com:3478?transport=udp", "turns:turn.cloudflare.com:443?transport=tcp", "javascript:nope"], username: "u1", credential: "c1" },
        { urls: ["turn:no-credentials.example"] },
        "junk",
      ],
    };
    expect(cloudflareIceServers(answer)).toEqual([
      { urls: ["stun:stun.cloudflare.com:3478", "stun:stun.cloudflare.com:443"] },
      { urls: ["turn:turn.cloudflare.com:3478?transport=udp", "turns:turn.cloudflare.com:443?transport=tcp"], username: "u1", credential: "c1" },
    ]);
    expect(cloudflareIceServers(null)).toEqual([]);
    const calls: { url: string; init: RequestInit }[] = [];
    const ok = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify(answer), { status: 201 });
    }) as unknown as typeof fetch;
    const env = { cloudflareKeyId: "key-1", cloudflareKeySecret: "secret-1" };
    const first = await callIceServersFor(env, ok, 1_000_000);
    expect(first[1]).toMatchObject({ username: "u1", credential: "c1" });
    expect(calls[0]!.url).toBe("https://rtc.live.cloudflare.com/v1/turn/keys/key-1/credentials/generate-ice-servers");
    expect(calls[0]!.init.headers).toMatchObject({ authorization: "Bearer secret-1" });
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ ttl: 21600 });
    // Reused within the hour, fetched again after it.
    await callIceServersFor(env, ok, 1_000_000 + 30 * 60_000);
    expect(calls).toHaveLength(1);
    await callIceServersFor(env, ok, 1_000_000 + 61 * 60_000);
    expect(calls).toHaveLength(2);
    // Cloudflare refuses or is down: STUN (or the fixed TURN settings) instead.
    const down = (async () => new Response("no", { status: 401 })) as unknown as typeof fetch;
    const warn = console.warn;
    console.warn = () => {};
    try {
      expect(await callIceServersFor({ cloudflareKeyId: "key-2", cloudflareKeySecret: "s" }, down)).toEqual(callIceServers());
      expect(await callIceServersFor({ cloudflareKeyId: "key-2", cloudflareKeySecret: "s", url: "turn:t.example:3478", username: "u", credential: "c" }, down)).toHaveLength(2);
    } finally {
      console.warn = warn;
    }
    // No key: no request at all.
    expect(await callIceServersFor({}, down)).toEqual(callIceServers());
  });

  it("knows recordings by their type and their bytes", () => {
    expect(voiceNoteType("audio/webm;codecs=opus")).toEqual({ mime: "audio/webm", ext: "webm" });
    expect(voiceNoteType("audio/mp4")).toEqual({ mime: "audio/mp4", ext: "m4a" });
    expect(voiceNoteType("audio/ogg; codecs=opus")).toEqual({ mime: "audio/ogg", ext: "ogg" });
    expect(voiceNoteType("audio/wav")).toBeNull();
    expect(sniffVoiceNote(WEBM)).toBe("audio/webm");
    expect(sniffVoiceNote(OGG)).toBe("audio/ogg");
    expect(sniffVoiceNote(M4A)).toBe("audio/mp4");
    expect(sniffVoiceNote(Buffer.from("%PDF-1.7 not audio at all"))).toBeNull();
    const sub = "11111111-1111-1111-1111-111111111111";
    expect(voiceNoteUploadTarget({ kind: "client", subAccountId: sub }, "audio/webm", "22222222-2222-2222-2222-222222222222")).toEqual({
      bucket: "library", path: `${sub}/chat/22222222-2222-2222-2222-222222222222.webm`, mime: "audio/webm",
    });
    expect(() => voiceNoteUploadTarget({ kind: "internal_team", subAccountId: null }, "audio/webm")).toThrow(UserFacingError);
    expect(() => voiceNoteUploadTarget({ kind: "client", subAccountId: sub }, "audio/wav")).toThrow(UserFacingError);
  });

  it("explains why the microphone didn't start", () => {
    expect(microphoneProblem("NotAllowedError")).toMatch(/blocked/);
    expect(microphoneProblem("SecurityError")).toMatch(/blocked/);
    expect(microphoneProblem("NotFoundError")).toMatch(/No microphone was found/);
    expect(microphoneProblem("no-device")).toMatch(/No microphone was found/);
    expect(microphoneProblem("NotReadableError")).toMatch(/in use by another app/);
    expect(microphoneProblem("unsupported")).toMatch(/https/);
    expect(microphoneProblem(undefined)).toMatch(/couldn't start/);
  });
});

describe("calls, callbacks and voice notes", () => {
  let t: TestDb;
  let owner: string;
  let am: string;
  let client: string;
  let agencyId: string;
  let subAccountId: string;
  const as = <T>(u: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: u }, fn);
  const service = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);

  beforeAll(async () => {
    t = await createTestDb();
    owner = await t.createUser("calls-owner@example.com");
    am = await t.createUser("asha@example.com");
    client = await t.createUser("calls-client@example.com");
    agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr-calls" }));
    subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Dr Rao" }));
    await t.admin.insert(agencyMembers).values({ agencyId, userId: am, role: "staff" });
    await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId, userId: client, role: "user", modules: ["contacts"] });
    await t.admin.execute(sql`insert into projects (agency_id, sub_account_id, name, operator_id) values (${agencyId}, ${subAccountId}, 'Launch', ${am})`);
  });

  afterAll(async () => {
    await t?.cleanup();
  });

  it("settings: checked before they reach the database", async () => {
    await expect(as(am, (tx) => saveCallSettings(tx, { agencyId, userId: am, enabled: true, days: [], from: "10:00", to: "19:00", timezone: "Asia/Kolkata" }))).rejects.toThrow("Pick the days");
    await expect(as(am, (tx) => saveCallSettings(tx, { agencyId, userId: am, enabled: true, days: ["mon"], from: "19:00", to: "10:00", timezone: "Asia/Kolkata" }))).rejects.toThrow("end after");
    await expect(as(client, (tx) => saveCallSettings(tx, { agencyId, userId: client, enabled: true, days: ["mon"], from: "10:00", to: "19:00", timezone: "Asia/Kolkata" }))).rejects.toThrow(UserFacingError);
    expect(await as(client, (tx) => getCallAvailability(tx, subAccountId))).toMatchObject({ enabled: false, canCall: false, manager: { id: am } });
    await as(am, (tx) => saveCallSettings(tx, { agencyId, userId: am, enabled: true, days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"], from: "00:00", to: "23:59", timezone: "Asia/Kolkata" }));
    expect(await as(owner, (tx) => listCallSettings(tx, agencyId))).toEqual([expect.objectContaining({ userId: am, enabled: true, status: "online", days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] })]);
    expect(await as(client, (tx) => listCallSettings(tx, agencyId))).toEqual([]);
    expect(await as(client, (tx) => getCallAvailability(tx, subAccountId))).toMatchObject({ enabled: true, state: "online", canCall: true });
  });

  it("an unavailable manager is an answer, not an error", async () => {
    await as(am, (tx) => setCallStatus(tx, agencyId, "busy"));
    const r = await as(client, (tx) => startCall(tx, subAccountId, SDP));
    expect(r).toEqual({ ok: false, unavailable: true, message: "Your Account Manager isn't available right now." });
    await as(am, (tx) => setCallStatus(tx, agencyId, "online"));
    await expect(as(client, (tx) => startCall(tx, subAccountId, "not sdp"))).rejects.toThrow(UserFacingError);
  });

  it("a call rings, connects and ends, and pushes once to the manager", async () => {
    const keys = pushVapidKeys();
    Object.assign(process.env, { VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey, VAPID_SUBJECT: "mailto:support@example.test" });
    try {
      const ecdh = createECDH("prime256v1");
      ecdh.generateKeys();
      await t.admin.execute(sql`insert into push_subscriptions (user_id, endpoint, p256dh, auth) values (${am}, 'https://fcm.googleapis.com/fcm/send/am', ${ecdh.getPublicKey().toString("base64url")}, ${Buffer.alloc(16, 3).toString("base64url")})`);
      const r = await as(client, (tx) => startCall(tx, subAccountId, SDP));
      if (!r.ok) throw new Error("expected the call to start");
      const sent: { url: string; ttl: string | null; urgency: string | null }[] = [];
      const fakeFetch = (async (url: string, init: RequestInit) => {
        const h = new Headers(init.headers);
        sent.push({ url: String(url), ttl: h.get("ttl"), urgency: h.get("urgency") });
        return new Response(null, { status: 201 });
      }) as unknown as typeof fetch;
      const ringing = await as(am, (tx) => incomingCalls(tx));
      expect(ringing).toMatchObject([{ id: r.id, role: "callee", clientName: "Dr Rao", offer: SDP, status: "ringing" }]);
      // The ring goes out, again 2 seconds later, and once it's answered a quiet "Answered" replaces it.
      let sleeps = 0;
      const sleep = async () => {
        if (++sleeps === 2) await as(am, (tx) => answerCall(tx, r.id, SDP.replace("o=- 1", "o=- 9")));
      };
      expect(await sendCallAlert(service, "call", r.id, { fetch: fakeFetch, sleep })).toEqual({ sent: 3 });
      expect(sent).toEqual([
        { url: "https://fcm.googleapis.com/fcm/send/am", ttl: "60", urgency: "high" },
        { url: "https://fcm.googleapis.com/fcm/send/am", ttl: "30", urgency: "high" },
        { url: "https://fcm.googleapis.com/fcm/send/am", ttl: "60", urgency: "high" },
      ]);
      expect(await sendCallAlert(service, "call", r.id, { fetch: fakeFetch, sleep })).toEqual({ sent: 0 });

      expect(await as(client, (tx) => getCall(tx, r.id))).toMatchObject({ status: "accepted", role: "caller", answer: expect.stringContaining("o=- 9") });
      // Late candidates, a reconnect and the relay flag.
      await expect(as(am, (tx) => addCallCandidates(tx, r.id, []))).rejects.toThrow();
      await as(am, (tx) => addCallCandidates(tx, r.id, [{ candidate: "candidate:1 1 udp 1 203.0.113.9 4000 typ relay", sdpMid: "0", sdpMLineIndex: 0 }]));
      expect((await as(client, (tx) => getCall(tx, r.id)))!.candidates).toEqual([{ candidate: "candidate:1 1 udp 1 203.0.113.9 4000 typ relay", sdpMid: "0", sdpMLineIndex: 0 }]);
      await expect(as(client, (tx) => restartCall(tx, r.id, null, "not sdp"))).rejects.toThrow(UserFacingError);
      expect(await as(client, (tx) => restartCall(tx, r.id, null, SDP))).toBe(1);
      expect((await as(am, (tx) => getCall(tx, r.id)))!.restart).toEqual({ seq: 1, offer: SDP, answer: null });
      await expect(as(am, (tx) => restartCall(tx, r.id, 0, SDP))).rejects.toThrow("A newer reconnect is under way.");
      await as(am, (tx) => callConnected(tx, r.id, true));
      expect(await as(am, (tx) => endCall(tx, r.id, null, "dropped"))).toBe("ended");
      expect(await as(client, (tx) => getCall(tx, r.id))).toMatchObject({ endReason: "dropped", relayed: true, candidates: [], restart: null });
      // The caller gives up before an answer: "Missed call from …" replaces the ring (kept a day).
      await t.admin.execute(sql`update comm_calls set created_at = created_at - interval '1 minute'`);
      const m = await as(client, (tx) => startCall(tx, subAccountId, SDP));
      if (!m.ok) throw new Error("expected the call to start");
      sent.length = 0;
      const cancel = async () => void (await as(client, (tx) => endCall(tx, m.id)));
      expect(await sendCallAlert(service, "call", m.id, { fetch: fakeFetch, sleep: cancel })).toEqual({ sent: 2 });
      expect(sent.map((x) => x.ttl)).toEqual(["60", "86400"]);
    } finally {
      delete process.env.VAPID_PUBLIC_KEY;
      delete process.env.VAPID_PRIVATE_KEY;
      delete process.env.VAPID_SUBJECT;
    }
  });

  it("callbacks: requested by the client, shown as cards, called back by the team", async () => {
    const at = new Date(Date.now() + 3 * 3600_000).toISOString();
    await expect(as(client, (tx) => requestCallback(tx, { subAccountId, preferredAt: "tomorrow", note: "" }))).rejects.toThrow("Pick a time");
    const id = await as(client, (tx) => requestCallback(tx, { subAccountId, preferredAt: at, note: "About ads" }));
    const general = (await as(client, (tx) => clientChatGeneral(tx, subAccountId)))!;
    const cards = await as(am, (tx) => listCallbacks(tx, general.id));
    expect(cards).toMatchObject([{ id, status: "pending", note: "About ads", requestedBy: client, requesterName: "calls-client", assigneeName: "asha" }]);
    expect(cards[0]!.preferredAt).toBe(new Date(at).toISOString());
    await expect(as(am, (tx) => updateCallback(tx, id, "scheduled", null))).rejects.toThrow("Pick a time");
    await as(am, (tx) => updateCallback(tx, id, "scheduled", new Date(Date.now() + 86400_000).toISOString()));
    expect((await as(client, (tx) => listCallbacks(tx, general.id)))[0]).toMatchObject({ status: "scheduled", scheduledFor: expect.any(String) });
    // Wait out the 5-second spacing between calls from the same person.
    await t.admin.execute(sql`update comm_calls set created_at = created_at - interval '1 minute'`);
    const back = await as(am, (tx) => callBack(tx, id, SDP));
    if (!back.ok) throw new Error("expected the call back to start");
    await as(client, (tx) => answerCall(tx, back.id, SDP));
    expect((await as(am, (tx) => listCallbacks(tx, general.id)))[0]).toMatchObject({ status: "done", doneByName: "asha" });
    await as(client, (tx) => endCall(tx, back.id));
  });

  it("the team calls the client; each finished call leaves a line everyone sees, and the Calls tab lists it", async () => {
    await t.admin.execute(sql`update comm_calls set created_at = created_at - interval '1 minute'`);
    await expect(as(am, (tx) => callClient(tx, subAccountId, client, "not sdp"))).rejects.toThrow(UserFacingError);
    await expect(as(am, (tx) => callClient(tx, subAccountId, owner, SDP))).rejects.toThrow("isn't on this client account");
    const r = await as(am, (tx) => callClient(tx, subAccountId, client, SDP));
    if (!r.ok) throw new Error("expected the call to start");
    expect(await as(client, (tx) => incomingCalls(tx))).toMatchObject([{ id: r.id, direction: "to_client", callbackId: null, caller: { id: am } }]);
    // They're on it now: a second call to them is "not available", not an error.
    expect(await as(owner, (tx) => callClient(tx, subAccountId, client, SDP))).toMatchObject({ ok: false, unavailable: true });
    expect(await as(client, (tx) => endCall(tx, r.id))).toBe("declined");
    const general = (await as(client, (tx) => clientChatGeneral(tx, subAccountId)))!;
    const line = (await as(client, (tx) => listCommMessages(tx, general.topicId, { isOperator: false }))).messages.find((m) => m.systemEvent?.type === "call" && m.systemEvent.call_id === r.id);
    expect(line).toMatchObject({ kind: "system", systemEvent: { status: "declined", direction: "to_client", caller: am, callee: client } });
    const log = await as(am, (tx) => listCallLog(tx, subAccountId));
    expect(log[0]).toMatchObject({ id: r.id, status: "declined", endReason: "declined", caller: { id: am }, callee: { id: client }, durationS: null });
    expect((await as(client, (tx) => listCallLog(tx, subAccountId))).map((c) => c.id)).toContain(r.id);
  });

  it("voice notes: checked by their bytes, posted in # General and kept in the Library", async () => {
    const general = (await as(client, (tx) => clientChatGeneral(tx, subAccountId)))!;
    const target = voiceNoteUploadTarget(general, "audio/webm;codecs=opus");
    const bad = voiceNoteUploadTarget(general, "audio/ogg");
    const removed: string[] = [];
    const store = {
      read: async (_b: string, _s: string, path: string) => (path === target.path ? WEBM : Buffer.from("not audio, just text padding")),
      remove: async (_b: string, _s: string, path: string) => void removed.push(path),
    } as unknown as ChatFileStore;
    await expect(finishVoiceNote(store, general, { storage: "supabase", path: bad.path, mime: "audio/ogg", durationMs: 1000 })).rejects.toThrow(UserFacingError);
    expect(removed).toEqual([bad.path]);
    const file = await finishVoiceNote(store, general, { storage: "supabase", path: target.path, mime: "audio/webm;codecs=opus", durationMs: 4200 });
    expect(file).toMatchObject({ bucket: "library", mime: "audio/webm", size: WEBM.length });
    expect(file.name).toMatch(/^Voice note .+\.webm$/);
    const message = await as(client, (tx) => postCommMessage(tx, { topicId: general.topicId, body: "" }, [file]));
    const note = await as(client, (tx) => recordVoiceNote(tx, message, 4200));
    expect(note).toEqual(expect.any(String));
    const [asset] = await t.admin.execute<{ mime: string; folder: string }>(sql`select a.mime, f.name as folder from media_assets a join media_folders f on f.id = a.folder_id where a.path = ${target.path}`);
    expect(asset).toEqual({ mime: "audio/webm", folder: "# General" });
  });
});
