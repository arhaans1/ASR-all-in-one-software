import { agencyMembers, devicePushTokens, pushSubscriptions, subAccountMembers, teamNotifications, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { createECDH, createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  ANDROID_CHANNELS,
  apnsConfig,
  apnsRequest,
  createAgency,
  createSubAccount,
  fcmConfig,
  fcmRequest,
  ensureCommClientConversation,
  getCommConversation,
  getMyNotificationSettings,
  setMyNotificationSettings,
  issueLoginCode,
  checkLoginCode,
  appReviewDemo,
  listPushDevices,
  openCommDm,
  nativePushReady,
  pickCommTopic,
  postCommMessage,
  pushEnabled,
  pushVapidKeys,
  registerNativeDevice,
  removePushDevice,
  runPushNotifications,
  saveCallSettings,
  sendCallAlert,
  sendCommMessagePush,
  sendTestPush,
  startCall,
  unregisterNativeDevice,
  markNativeCallDone,
  ringsByItself,
  voipRequest,
  fcmCallRequest,
  type ApnsTransport,
  type NativeTarget,
} from "../src";

// Push to the phone app (docs/MOBILE-APP.md): what Apple and Google are sent, dead tokens, the badge, and the same
// notifications reaching browsers and phones. Apple and Google are replaced: nothing leaves this machine.
const ec = generateKeyPairSync("ec", { namedCurve: "P-256" });
const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
const P8 = ec.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const SERVICE_ACCOUNT = JSON.stringify({ project_id: "asr-crm-test", client_email: "push@asr-crm-test.iam.gserviceaccount.com", private_key: rsa.privateKey.export({ type: "pkcs8", format: "pem" }).toString() });
const NATIVE_ENV = { APNS_KEY_ID: "KEY1234567", APNS_TEAM_ID: "TEAM123456", APNS_PRIVATE_KEY: P8, FCM_SERVICE_ACCOUNT_JSON: SERVICE_ACCOUNT };
const NAMES = [...Object.keys(NATIVE_ENV), "APNS_BUNDLE_ID", "VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT"];
const clearEnv = () => NAMES.forEach((n) => delete process.env[n]);

const iosToken = (c: string) => c.repeat(64);
const androidToken = (c: string) => `f${c.repeat(20)}:APA91b${c.repeat(100)}`;
const ios: NativeTarget = { native: true, id: "1", platform: "ios", provider: "apns", token: iosToken("a"), badge: 2 };
const android: NativeTarget = { native: true, id: "2", platform: "android", provider: "fcm", token: androidToken("b"), badge: 0 };
const call = { v: 1 as const, callId: "c1", callerName: "Dr Rao", url: "/agency/a?call=c1", expiresAt: "2026-12-24T10:01:00.000Z" };

describe("settings", () => {
  it("take the key as text, with \\n typed out, or in base64, and are off when missing or broken", () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(apnsConfig({} as never)).toBeNull();
    expect(fcmConfig({} as never)).toBeNull();
    for (const key of [P8, P8.replace(/\n/g, "\\n"), Buffer.from(P8).toString("base64")]) {
      expect(apnsConfig({ ...NATIVE_ENV, APNS_PRIVATE_KEY: key } as never)).toMatchObject({ keyId: "KEY1234567", teamId: "TEAM123456", bundleId: "com.asrmediapro.crm" });
    }
    for (const json of [SERVICE_ACCOUNT, Buffer.from(SERVICE_ACCOUNT).toString("base64")]) {
      expect(fcmConfig({ FCM_SERVICE_ACCOUNT_JSON: json } as never)).toMatchObject({ projectId: "asr-crm-test" });
    }
    expect(apnsConfig({ ...NATIVE_ENV, APNS_PRIVATE_KEY: "nonsense" } as never)).toBeNull();
    expect(apnsConfig({ ...NATIVE_ENV, APNS_TEAM_ID: "" } as never)).toBeNull();
    expect(fcmConfig({ FCM_SERVICE_ACCOUNT_JSON: "{}" } as never)).toBeNull();
    // The keys themselves are never logged.
    expect(quiet.mock.calls.flat().join(" ")).not.toContain("PRIVATE KEY-----");
    quiet.mockRestore();
  });
});

describe("what a phone is sent", () => {
  const message = { title: "Asha", body: "Hello", link: "/s/1/team-chat?topic=t1", tag: "comm-1", topic: "t1" };

  it("a message: title, body, link, badge, sound and the Messages channel", () => {
    const a = apnsRequest(ios, message, "com.asrmediapro.crm", { now: 1_000_000_000_000 });
    expect(a.headers).toEqual({ "apns-topic": "com.asrmediapro.crm", "apns-push-type": "alert", "apns-priority": "10", "apns-expiration": String(1_000_000_000 + 86_400) });
    expect(a.body).toEqual({
      aps: { alert: { title: "Asha", body: "Hello" }, badge: 3, sound: "default", "thread-id": "comm-1", "interruption-level": "active" },
      url: "/s/1/team-chat?topic=t1", kind: "message", tag: "comm-1", topic: "t1",
    });
    const f = fcmRequest(android, message).message;
    expect(f).toMatchObject({
      token: android.token,
      notification: { title: "Asha", body: "Hello" },
      data: { url: "/s/1/team-chat?topic=t1", kind: "message", topic: "t1" },
      android: { priority: "HIGH", ttl: "86400s", notification: { channel_id: "messages", tag: "comm-1", default_sound: true, notification_count: 1 } },
    });
  });

  it("announcements and calls use their own channels; a call rings, carries its payload and leaves the badge", () => {
    expect(fcmRequest(android, { ...message, category: "announcement" }).message.android.notification.channel_id).toBe(ANDROID_CHANNELS.announcements);
    const ring = { title: "Dr Rao is calling", body: "Tap to answer", link: call.url, tag: "call-c1", kind: "call" as const, call };
    const a = apnsRequest(ios, ring, "x", { ttl: 60, counts: false });
    expect(a.headers["apns-collapse-id"]).toBe("call-c1");
    expect(a.body).toMatchObject({ aps: { badge: 2, sound: "ring.wav", "interruption-level": "time-sensitive" }, kind: "call", call });
    const f = fcmRequest(android, ring, { ttl: 60, counts: false }).message;
    expect(f.android).toMatchObject({ ttl: "60s", notification: { channel_id: "calls", sound: "ring", notification_priority: "PRIORITY_MAX" } });
    expect(Object.values(f.data).every((v) => typeof v === "string")).toBe(true);
    expect(JSON.parse(f.data.call!)).toEqual(call);
    // "Answered" replaces the ring without a sound.
    expect(apnsRequest(ios, { ...ring, kind: "call-ended" }, "x").body.aps).not.toHaveProperty("sound");
    expect(fcmRequest(android, { ...ring, kind: "call-ended" }).message.android.notification.channel_id).toBe("quiet");
  });

  it("a sale plays its own sound in its own channel", () => {
    const sale = { ...message, category: "announcement" as const, sound: "sale" as const };
    expect(apnsRequest(ios, sale, "x").body.aps).toMatchObject({ sound: "sale.wav", "interruption-level": "active" });
    const n = fcmRequest(android, sale).message.android.notification;
    expect(n).toMatchObject({ channel_id: ANDROID_CHANNELS.sales, sound: "sale" });
    expect(n).not.toHaveProperty("default_sound");
  });

  it("a call to an app that rings by itself: PushKit on iPhones, a data-only message on Android", () => {
    expect(voipRequest(call, "com.asrmediapro.crm")).toEqual({
      headers: { "apns-topic": "com.asrmediapro.crm.voip", "apns-push-type": "voip", "apns-priority": "10", "apns-expiration": "0" },
      body: { call },
    });
    const f = fcmCallRequest(android, { title: "Dr Rao is calling", body: "Tap to answer", link: call.url, tag: "call-c1", kind: "call", call }, { ttl: 60 }).message;
    expect(f).not.toHaveProperty("notification");
    expect(f.android).toEqual({ priority: "HIGH", ttl: "60s" });
    expect(f.data).toMatchObject({ kind: "call", url: call.url, tag: "call-c1" });
    expect(JSON.parse(f.data.call)).toEqual(call);
    // Version 1.0 of the app, and an iPhone whose PushKit token isn't there or stopped working, get the notification.
    expect([ios, android, { ...ios, calls: 1 }, { ...ios, calls: 0, voip_token: "ab" }].map(ringsByItself)).toEqual([false, false, false, false]);
    expect([{ ...ios, calls: 1, voip_token: "ab" }, { ...android, calls: 1 }].map(ringsByItself)).toEqual([true, true]);
  });

  it("a tap can only open a page of the app", () => {
    for (const link of ["https://evil.test/", "//evil.test", "/\\evil.test", "javascript:alert(1)", null, undefined]) {
      expect(apnsRequest(ios, { ...message, link }, "x").body.url).toBe("/");
      expect(fcmRequest(android, { ...message, link }).message.data.url).toBe("/");
    }
  });
});

describe("phones in the database", () => {
  let t: TestDb;
  let owner: string, sam: string, client: string, priya: string;
  let agencyId: string, subAccountId: string;
  const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
  const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
  const row = async (token: string) => (await t.admin.select().from(devicePushTokens).where(eq(devicePushTokens.token, token)))[0];

  type Sent = { host: string; path: string; headers: Record<string, string>; body: ReturnType<typeof apnsRequest>["body"] };
  const apple: Sent[] = [];
  let appleAnswer: (host: string, path: string) => { status: number; reason: string } = () => ({ status: 200, reason: "" });
  const apns: ApnsTransport = async (host, path, headers, body) => {
    apple.push({ host, path, headers, body: JSON.parse(body) });
    return appleAnswer(host, path);
  };
  const google: ReturnType<typeof fcmRequest>["message"][] = [];
  const web: string[] = [];
  let googleAnswer: () => Response = () => Response.json({ name: "m" });
  const fetchImpl = (async (url: string, init: RequestInit) => {
    if (url === "https://oauth2.googleapis.com/token") {
      const jwt = new URLSearchParams(String(init.body)).get("assertion")!;
      const [h, c, s] = jwt.split(".") as [string, string, string];
      expect(verify("sha256", Buffer.from(`${h}.${c}`), rsa.publicKey, Buffer.from(s, "base64url"))).toBe(true);
      return Response.json({ access_token: "ya29.test" });
    }
    if (url === "https://fcm.googleapis.com/v1/projects/asr-crm-test/messages:send") {
      expect(new Headers(init.headers).get("authorization")).toBe("Bearer ya29.test");
      google.push((JSON.parse(String(init.body)) as ReturnType<typeof fcmRequest>).message);
      return googleAnswer();
    }
    web.push(url);
    return new Response(null, { status: 201 });
  }) as unknown as typeof fetch;
  const opts = { fetch: fetchImpl, apns };

  beforeAll(async () => {
    t = await createTestDb();
    owner = await t.createUser("owner@example.com");
    sam = await t.createUser("sam@example.com");
    client = await t.createUser("reviewer@example.com");
    priya = await t.createUser("priya@example.com");
    agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
    subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
    await t.admin.insert(agencyMembers).values({ agencyId, userId: priya, role: "staff" });
    await t.admin.insert(subAccountMembers).values([
      { subAccountId, agencyId, userId: sam, role: "user", modules: ["conversations", "contacts"] },
      { subAccountId, agencyId, userId: client, role: "admin" },
    ]);
  }, 120_000);
  afterAll(async () => {
    clearEnv();
    await t?.cleanup();
  });
  beforeEach(async () => {
    clearEnv();
    Object.assign(process.env, NATIVE_ENV);
    apple.length = google.length = web.length = 0;
    appleAnswer = () => ({ status: 200, reason: "" });
    googleAnswer = () => Response.json({ name: "m" });
    await t.admin.delete(devicePushTokens);
    await t.admin.delete(pushSubscriptions);
    await t.admin.execute(sql`update team_notifications set pushed_at = now()`);
    await t.admin.execute(sql`update comm_push_queue set claimed_at = now()`);
  });
  const alert = (userId: string, title = "New lead") => t.admin.insert(teamNotifications).values({ agencyId, subAccountId, userId, kind: "note_mention", title, body: "Asha asked for a call", link: `/s/${subAccountId}/conversations` });
  const iphone = (userId: string, c: string, deviceId = `iphone-${c}`) => as(userId, (tx) => registerNativeDevice(tx, { platform: "ios", token: iosToken(c).toUpperCase(), deviceId, appVersion: "1.0 (1)" }));
  const pixel = (userId: string, c: string, deviceId = `pixel-${c}`) => as(userId, (tx) => registerNativeDevice(tx, { platform: "android", token: androidToken(c), deviceId }));

  it("a phone is saved for the person signed in: listed, moved to whoever signs in next, removed at sign-out", async () => {
    await iphone(sam, "a", "phone");
    expect(await as(sam, (tx) => listPushDevices(tx))).toMatchObject([{ label: "ASR CRM app on iPhone", app: true }]);
    expect(await as(owner, (tx) => listPushDevices(tx))).toEqual([]);
    // A new token for the same phone replaces the old one.
    await iphone(sam, "b", "phone");
    expect(await as(sam, (tx) => listPushDevices(tx))).toHaveLength(1);
    // The same phone, signed in as the owner: Sam's notifications stop.
    await iphone(owner, "b", "phone");
    expect(await as(sam, (tx) => listPushDevices(tx))).toEqual([]);
    const [mine] = await as(owner, (tx) => listPushDevices(tx));
    expect(await as(sam, (tx) => removePushDevice(tx, { id: mine!.id }))).toBe(false);
    await as(sam, (tx) => unregisterNativeDevice(tx, "phone"));
    expect(await as(owner, (tx) => listPushDevices(tx))).toHaveLength(1);
    await as(owner, (tx) => unregisterNativeDevice(tx, "phone"));
    expect(await as(owner, (tx) => listPushDevices(tx))).toEqual([]);
    await expect(as(sam, (tx) => registerNativeDevice(tx, { platform: "ios", token: "nope", deviceId: "x" }))).rejects.toThrow();
  });

  it("an alert reaches the person's browser, iPhone and Android phone, signed, and counts on the badge until they open the app", async () => {
    const keys = pushVapidKeys();
    Object.assign(process.env, { VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey, VAPID_SUBJECT: "mailto:support@example.test" });
    const ecdh = createECDH("prime256v1");
    ecdh.generateKeys();
    await t.admin.insert(pushSubscriptions).values({ userId: sam, endpoint: "https://fcm.googleapis.com/fcm/send/sam", p256dh: ecdh.getPublicKey().toString("base64url"), auth: Buffer.alloc(16, 2).toString("base64url") });
    await iphone(sam, "a");
    await pixel(sam, "b");
    await alert(sam);
    await alert(sam, "Another lead");
    expect(await runPushNotifications(run, opts)).toEqual({ notifications: 2, sent: 6, removed: 0 });
    expect(web).toEqual(["https://fcm.googleapis.com/fcm/send/sam", "https://fcm.googleapis.com/fcm/send/sam"]);
    expect(apple.map((s) => [s.host, s.path, s.body.aps.badge])).toEqual([
      ["https://api.push.apple.com", `/3/device/${iosToken("a")}`, 1],
      ["https://api.push.apple.com", `/3/device/${iosToken("a")}`, 2],
    ]);
    expect(apple[0]!.body).toMatchObject({ url: `/s/${subAccountId}/conversations`, kind: "announcement" });
    expect(google.map((m) => m.android.notification.channel_id)).toEqual(["announcements", "announcements"]);
    // Apple's token: ES256 with the key id and team.
    const [h, c, s] = apple[0]!.headers.authorization!.replace("bearer ", "").split(".") as [string, string, string];
    expect(JSON.parse(Buffer.from(h, "base64url").toString())).toEqual({ alg: "ES256", kid: "KEY1234567" });
    expect(JSON.parse(Buffer.from(c, "base64url").toString())).toMatchObject({ iss: "TEAM123456" });
    expect(verify("sha256", Buffer.from(`${h}.${c}`), { key: createPublicKey(ec.privateKey), dsaEncoding: "ieee-p1363" }, Buffer.from(s, "base64url"))).toBe(true);
    // Opening the app saves its token again, which puts the count back to 0.
    expect((await row(iosToken("a")))!.badgeCount).toBe(2);
    await iphone(sam, "a");
    expect((await row(iosToken("a")))!.badgeCount).toBe(0);
  });

  it("a sale alert plays the sale sound, until the person switches it off", async () => {
    await iphone(sam, "a");
    await pixel(sam, "b");
    const sale = () => t.admin.execute(sql`insert into team_notifications (agency_id, sub_account_id, user_id, kind, title, body, link, email) select agency_id, id, ${sam}, 'sale', 'New sale: ₹1,999', 'Course', '/s/' || id || '/payments', false from sub_accounts where id = ${subAccountId}`);
    const sent = async () => {
      apple.length = google.length = 0;
      await sale();
      await runPushNotifications(run, opts);
      return [apple[0]!.body.aps.sound, google[0]!.android.notification.channel_id];
    };
    expect(await sent()).toEqual(["sale.wav", "sales"]);
    await as(sam, (tx) => setMyNotificationSettings(tx, sam, [{ type: "sale", sound: false }]));
    expect((await as(sam, (tx) => getMyNotificationSettings(tx, sam))).find((s) => s.type === "sale")).toMatchObject({ sound: false, own: true, channels: { push: true, email: false, inApp: true } });
    expect(await sent()).toEqual(["default", "announcements"]);
    await expect(as(sam, (tx) => setMyNotificationSettings(tx, sam, [{ type: "note_mention", sound: false }]))).rejects.toThrow(/no sound/);
  });

  it("a token Apple or Google says is gone is turned off, and works again once the phone sends it again", async () => {
    await iphone(sam, "a");
    await pixel(sam, "b");
    appleAnswer = () => ({ status: 410, reason: "Unregistered" });
    googleAnswer = () => Response.json({ error: { status: "NOT_FOUND", details: [{ errorCode: "UNREGISTERED" }] } }, { status: 404 });
    await alert(sam);
    expect(await runPushNotifications(run, opts)).toEqual({ notifications: 1, sent: 0, removed: 2 });
    expect(await as(sam, (tx) => listPushDevices(tx))).toEqual([]);
    await alert(sam);
    expect(await runPushNotifications(run, opts)).toEqual({ notifications: 0, sent: 0, removed: 0 });
    await iphone(sam, "a");
    expect(await as(sam, (tx) => listPushDevices(tx))).toHaveLength(1);
  });

  it("a busy or failing service leaves the phone on; a sandbox token (a build from Xcode) is tried at the sandbox", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    await iphone(sam, "a");
    await pixel(sam, "b");
    appleAnswer = () => ({ status: 503, reason: "ServiceUnavailable" });
    googleAnswer = () => Response.json({ error: { status: "INVALID_ARGUMENT", message: "Invalid value at 'message.android'" } }, { status: 400 });
    await alert(sam);
    expect(await runPushNotifications(run, opts)).toEqual({ notifications: 1, sent: 0, removed: 0 });
    expect(await as(sam, (tx) => listPushDevices(tx))).toHaveLength(2);
    apple.length = 0;
    googleAnswer = () => Response.json({ name: "m" });
    appleAnswer = (host) => (host.includes("sandbox") ? { status: 200, reason: "" } : { status: 400, reason: "BadDeviceToken" });
    expect(await as(sam, (tx) => sendTestPush(tx, opts))).toEqual({ sent: 2, devices: 2 });
    expect(apple.map((s) => s.host)).toEqual(["https://api.push.apple.com", "https://api.sandbox.push.apple.com"]);
    quiet.mockRestore();
  });

  it("Team Chat messages and DMs reach phones at once, and an Announcements topic uses that channel", async () => {
    await pixel(client, "c");
    const conv = await as(client, (tx) => ensureCommClientConversation(tx, subAccountId));
    const chat = (await as(priya, (tx) => getCommConversation(tx, conv)))!;
    const topic = pickCommTopic(chat)!.id;
    const first = await as(priya, (tx) => postCommMessage(tx, { topicId: topic, body: "Lunch?" }));
    expect(await sendCommMessagePush(run, first, opts)).toEqual({ notifications: 1, sent: 1 });
    expect(google[0]).toMatchObject({ data: { topic, kind: "message", url: expect.stringContaining(`topic=${topic}`) }, android: { notification: { channel_id: "messages" } } });
    // A 1:1 DM goes the same way.
    await pixel(owner, "e");
    const dm = await as(priya, (tx) => openCommDm(tx, agencyId, owner));
    const dmTopic = pickCommTopic((await as(priya, (tx) => getCommConversation(tx, dm)))!)!.id;
    const direct = await as(priya, (tx) => postCommMessage(tx, { topicId: dmTopic, body: "Free now?" }));
    expect(await sendCommMessagePush(run, direct, opts)).toEqual({ notifications: 1, sent: 1 });
    expect(google[1]).toMatchObject({ token: androidToken("e"), notification: { body: expect.stringContaining("Free now?") } });
    await t.admin.execute(sql`update comm_topics set name = 'Announcements' where id = ${topic}`);
    const second = await as(priya, (tx) => postCommMessage(tx, { topicId: topic, body: "Office closed Friday" }));
    await sendCommMessagePush(run, second, opts);
    expect(google.find((m) => m.token === androidToken("c") && m.notification.body.includes("Office closed"))).toMatchObject({ data: { kind: "announcement" }, android: { notification: { channel_id: "announcements" } } });
  });

  /** A client calls Priya; `step` runs before each look at whether it still rings (every 2 s in real life). */
  const ringPriya = async (step: (n: number, callId: string) => Promise<void>) => {
    if (!(await t.admin.execute(sql`select 1 from projects where operator_id = ${priya}`)).length) {
      await t.admin.execute(sql`insert into projects (agency_id, sub_account_id, name, operator_id) values (${agencyId}, ${subAccountId}, 'Launch', ${priya})`);
      await as(priya, (tx) => saveCallSettings(tx, { agencyId, userId: priya, enabled: true, days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"], from: "00:00", to: "23:59", timezone: "Asia/Kolkata" }));
    }
    // Calls can't follow each other within seconds: the ones before were a while ago.
    await t.admin.execute(sql`update comm_calls set created_at = created_at - interval '1 hour', ended_at = coalesce(ended_at, now()) - interval '1 hour'`);
    const r = await as(client, (tx) => startCall(tx, subAccountId, "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n"));
    if (!r.ok) throw new Error(r.message);
    let n = 0;
    await sendCallAlert(run, "call", r.id, { ...opts, sleep: () => step(++n, r.id) });
    return r.id;
  };
  const end = (id: string, status: string) => t.admin.execute(sql`update comm_calls set status = ${status}, ended_at = now() where id = ${id}`);
  const ringing = (userId: string, c: string, voip: string) =>
    as(userId, (tx) => registerNativeDevice(tx, { platform: "ios", token: iosToken(c), deviceId: `iphone-${c}`, appVersion: "1.1 (2)", voipToken: iosToken(voip), callVersion: 1 }));
  const kinds = () => apple.map((s) => `${s.headers["apns-push-type"]} ${s.body.kind ?? s.body.call?.state ?? "ring"}`);

  it("an incoming call rings a version 1.0 phone once with its payload, then says it was missed", async () => {
    await iphone(priya, "d");
    const id = await ringPriya(async (n, call) => void (n === 3 && (await end(call, "cancelled"))));
    expect(kinds()).toEqual(["alert call", "alert missed-call"]);
    expect(apple[0]!.body).toMatchObject({ aps: { sound: "ring.wav", badge: 0 }, call: { v: 1, callId: id, callerName: expect.any(String), url: expect.stringContaining(`call=${id}`), expiresAt: expect.any(String) } });
    expect(new Set(apple.map((s) => s.headers["apns-collapse-id"])).size).toBe(1);
  });

  it("apps that ring by themselves are told once, and told when it stops; a missed call is an ordinary notification too", async () => {
    await ringing(priya, "d", "e");
    await as(priya, (tx) => registerNativeDevice(tx, { platform: "android", token: androidToken("f"), deviceId: "pixel", appVersion: "1.1 (2)", callVersion: 1 }));
    const id = await ringPriya(async (n, call) => {
      // Half a minute in: a 1.0 phone would get the notification again.
      if (n === 1) await t.admin.execute(sql`update comm_calls set created_at = now() - interval '30 seconds' where id = ${call}`);
      if (n === 3) await end(call, "missed");
    });
    expect(kinds()).toEqual(["voip ring", "voip missed", "alert missed-call"]);
    expect(apple.map((s) => s.path)).toEqual([iosToken("e"), iosToken("e"), iosToken("d")].map((x) => `/3/device/${x}`));
    expect(apple[0]!.headers).toMatchObject({ "apns-topic": "com.asrmediapro.crm.voip", "apns-expiration": "0" });
    expect(apple[0]!.body).toEqual({ call: { v: 1, callId: id, callerName: expect.any(String), url: expect.stringContaining(`call=${id}`), expiresAt: expect.any(String) } });
    expect(google.map((m) => [m.data.kind, "notification" in m])).toEqual([["call", false], ["missed-call", false]]);
    expect(JSON.parse(google[1]!.data.call!)).toMatchObject({ callId: id, state: "missed" });
    expect(await row(iosToken("d"))).toMatchObject({ badgeCount: 1, failures: 0, voipFailures: 0 });
  });

  it("answered or declined: the person's other phones stop, the one that did it isn't told", async () => {
    await ringing(priya, "d", "e");
    await ringing(priya, "1", "2");
    await ringPriya(async (_, call) => {
      await as(priya, (tx) => markNativeCallDone(tx, "iphone-d", call));
      await end(call, "declined");
    });
    expect(apple.slice(0, 2).map((s) => s.headers["apns-push-type"])).toEqual(["voip", "voip"]);
    expect(apple.slice(2).map((s) => [s.path, s.body.call?.state])).toEqual([[`/3/device/${iosToken("2")}`, "declined"]]);
  });

  it("a PushKit token Apple calls gone is turned off by itself: the call and the phone's other notifications still arrive", async () => {
    await ringing(priya, "d", "e");
    appleAnswer = (_, path) => (path.endsWith(iosToken("e")) ? { status: 410, reason: "Unregistered" } : { status: 200, reason: "" });
    await ringPriya(async (_, call) => void (await end(call, "accepted")));
    expect(kinds()).toEqual(["voip ring", "alert call", "alert call-ended"]);
    expect(await row(iosToken("d"))).toMatchObject({ disabledAt: null, failures: 0, voipDisabledAt: expect.any(Date) });
    // The next call doesn't try it; the phone sending a token again turns it on again.
    apple.length = 0;
    await ringPriya(async (_, call) => void (await end(call, "accepted")));
    expect(kinds()).toEqual(["alert call", "alert call-ended"]);
    await ringing(priya, "d", "3");
    expect(await row(iosToken("d"))).toMatchObject({ voipToken: iosToken("3"), voipDisabledAt: null, voipFailures: 0 });
    // An answer about the old token leaves the new one alone, and a page that doesn't know the token keeps it.
    const phone = (await row(iosToken("d")))!.id;
    await run((tx) => tx.execute(sql`select app.native_voip_sent(${phone}::uuid, ${iosToken("e")}, false, true)`));
    await as(priya, (tx) => registerNativeDevice(tx, { platform: "ios", token: iosToken("d"), deviceId: "iphone-d", callVersion: 1 }));
    expect(await row(iosToken("d"))).toMatchObject({ voipToken: iosToken("3"), voipDisabledAt: null });
    // Someone else signs in on the phone, with version 1.0: nothing of the calls stays.
    await iphone(sam, "d", "iphone-d");
    expect(await row(iosToken("d"))).toMatchObject({ userId: sam, voipToken: null, callVersion: 0 });
  });

  it("without Apple's or Google's keys nothing is sent to that phone, and nothing fails", async () => {
    await iphone(sam, "a");
    await pixel(sam, "b");
    delete process.env.APNS_PRIVATE_KEY;
    expect([nativePushReady("ios"), nativePushReady("android"), nativePushReady()]).toEqual([false, true, true]);
    await alert(sam);
    expect(await runPushNotifications(run, opts)).toEqual({ notifications: 1, sent: 1, removed: 0 });
    expect(apple).toEqual([]);
    clearEnv();
    expect(pushEnabled()).toBe(false);
    await alert(sam);
    expect(await runPushNotifications(run, opts)).toEqual({ notifications: 0, sent: 0, removed: 0 });
  });

  describe("the app reviewers' fixed code", () => {
    const ENV = { APP_ENCRYPTION_KEY: "k".repeat(44), APP_REVIEW_DEMO_EMAIL: "Reviewer@Example.com", APP_REVIEW_DEMO_OTP: "482913" };
    const issue = (identifier: string, env: Record<string, string> = ENV) => run((tx) => issueLoginCode(tx, { channel: "email", purpose: "login", identifier }, { env, generate: () => "111111" }));
    const check = (identifier: string, code: string) => run((tx) => checkLoginCode(tx, { channel: "email", purpose: "login", identifier, code }, { env: ENV }));

    it("is off unless both settings are there and the code is 6 digits", () => {
      expect(appReviewDemo({})).toBeNull();
      expect(appReviewDemo({ APP_REVIEW_DEMO_EMAIL: "a@example.com" })).toBeNull();
      expect(appReviewDemo({ APP_REVIEW_DEMO_OTP: "482913" })).toBeNull();
      expect(appReviewDemo({ ...ENV, APP_REVIEW_DEMO_OTP: "12345" })).toBeNull();
      expect(appReviewDemo(ENV)).toEqual({ email: "reviewer@example.com", code: "482913" });
    });

    it("signs in the demo account with no email sent, and works for no one else", async () => {
      expect(await issue("reviewer@example.com")).toMatchObject({ status: "sent", deliver: null });
      expect(await check("reviewer@example.com", "111111")).toMatchObject({ status: "wrong" });
      expect(await check("reviewer@example.com", "482913")).toMatchObject({ status: "ok", userId: client });
      // Someone else's email: an ordinary code.
      expect((await issue("sam@example.com")).deliver).toMatchObject({ code: "111111" });
      expect(await check("sam@example.com", "482913")).toMatchObject({ status: "wrong" });
    });

    it("refuses an agency owner's email, so a wrong setting can't open an agency", async () => {
      const quiet = vi.spyOn(console, "warn").mockImplementation(() => {});
      expect((await issue("owner@example.com", { ...ENV, APP_REVIEW_DEMO_EMAIL: "owner@example.com" })).deliver).toMatchObject({ code: "111111" });
      expect(await check("owner@example.com", "482913")).toMatchObject({ status: "wrong" });
      quiet.mockRestore();
    });
  });
});
