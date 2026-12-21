import { agencies, conversations, messages, subAccountMembers, teamNotifications, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { createDecipheriv, createECDH, createHmac, createPublicKey, verify } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  appIconPath,
  createAgency,
  createContact,
  createSubAccount,
  encryptPushPayload,
  listPushDevices,
  openConversation,
  pushEndpointOk,
  pushIcons,
  pushVapidKeys,
  removePushDevice,
  runPushNotifications,
  savePushDevice,
  sendTestPush,
  vapidAuthorization,
} from "../src";

const b64u = (b: Buffer) => b.toString("base64url");
const hmac = (key: Buffer, data: Buffer) => createHmac("sha256", key).update(data).digest();

/** A browser's push subscription: its keys, so the test can read what was sent to it (RFC 8291, the receiving side). */
function browser(host = "fcm.googleapis.com") {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = Buffer.from(Array.from({ length: 16 }, (_, i) => i * 7));
  const endpoint = `https://${host}/fcm/send/${b64u(ecdh.getPublicKey()).slice(0, 24)}`;
  return {
    endpoint,
    p256dh: b64u(ecdh.getPublicKey()),
    auth: b64u(auth),
    decrypt(body: Buffer) {
      const salt = body.subarray(0, 16);
      const idLen = body[20]!;
      const asPublic = body.subarray(21, 21 + idLen);
      const shared = ecdh.computeSecret(asPublic);
      const ikm = hmac(hmac(auth, shared), Buffer.concat([Buffer.from("WebPush: info\0"), ecdh.getPublicKey(), asPublic, Buffer.from([1])]));
      const prk = hmac(salt, ikm);
      const cek = hmac(prk, Buffer.from("Content-Encoding: aes128gcm\0\x01")).subarray(0, 16);
      const nonce = hmac(prk, Buffer.from("Content-Encoding: nonce\0\x01")).subarray(0, 12);
      const data = body.subarray(21 + idLen);
      const d = createDecipheriv("aes-128-gcm", cek, nonce);
      d.setAuthTag(data.subarray(data.length - 16));
      const plain = Buffer.concat([d.update(data.subarray(0, data.length - 16)), d.final()]);
      return JSON.parse(plain.subarray(0, plain.lastIndexOf(2)).toString()) as { title: string; body: string; link: string | null; tag: string | null; icon?: string };
    },
  };
}

describe("Web Push building blocks", () => {
  it("encrypts exactly like RFC 8291's worked example", () => {
    const out = encryptPushPayload(
      { p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg" },
      Buffer.from("When I grow up, I want to be a watermelon"),
      { salt: Buffer.from("DGv6ra1nlYgDCS1FRnbzlw", "base64url"), serverPrivateKey: Buffer.from("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw", "base64url") },
    );
    expect(b64u(out)).toBe(
      "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
    );
  });

  it("signs a VAPID token (RFC 8292) the push service can check with the public key", () => {
    const keys = pushVapidKeys();
    const now = Date.UTC(2026, 11, 7);
    const header = vapidAuthorization("https://fcm.googleapis.com/fcm/send/abc", { ...keys, subject: "https://crm.example.test" }, now);
    const m = header.match(/^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/)!;
    expect(m[4]).toBe(keys.publicKey);
    expect(JSON.parse(Buffer.from(m[2]!, "base64url").toString())).toEqual({ aud: "https://fcm.googleapis.com", exp: now / 1000 + 12 * 3600, sub: "https://crm.example.test" });
    const pub = Buffer.from(keys.publicKey, "base64url");
    const key = createPublicKey({ key: { kty: "EC", crv: "P-256", x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33)) }, format: "jwk" });
    expect(verify("sha256", Buffer.from(`${m[1]}.${m[2]}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(m[3]!, "base64url"))).toBe(true);
  });

  it("only posts to the browsers' push services", () => {
    for (const ok of ["https://fcm.googleapis.com/fcm/send/x", "https://updates.push.services.mozilla.com/wpush/v2/x", "https://web.push.apple.com/x", "https://wns2-par02p.notify.windows.com/w/?token=x"]) expect(pushEndpointOk(ok)).toBe(true);
    for (const bad of ["http://fcm.googleapis.com/x", "https://fcm.googleapis.com.evil.test/x", "https://169.254.169.254/latest", "https://evil.test/fcm.googleapis.com/", "https://notify.windows.com.evil.test/x"]) expect(pushEndpointOk(bad)).toBe(false);
  });
});

describe("push notifications (database)", () => {
  let t: TestDb;
  let owner: string;
  let sam: string;
  let priya: string;
  let agencyId: string;
  let subAccountId: string;
  const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
  const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
  const scope = () => ({ agencyId, subAccountId, userId: owner });

  // The push service: records what each device got; endpoints in `gone` answer 410.
  const got: { endpoint: string; body: Buffer; headers: Headers }[] = [];
  const gone = new Set<string>();
  const service = (async (url: string, init?: RequestInit) => {
    got.push({ endpoint: url, body: Buffer.from(init!.body as Uint8Array), headers: new Headers(init!.headers) });
    return new Response(null, { status: gone.has(url) ? 410 : 201 });
  }) as unknown as typeof fetch;

  async function thread(first: string, assignee: string | null) {
    const c = (await as(owner, (tx) => createContact(tx, scope(), { firstName: first, phone: `+9198${Math.floor(Math.random() * 1e8).toString().padStart(8, "0")}` }))).id;
    const conv = await as(owner, (tx) => openConversation(tx, scope(), c));
    await t.admin.update(conversations).set({ assignedUserId: assignee }).where(eq(conversations.id, conv));
    return conv;
  }
  const inbound = (conv: string, body: string, secondsAgo = 5) =>
    t.admin.insert(messages).values({ agencyId, subAccountId, conversationId: conv, direction: "inbound", channel: "whatsapp", body, createdAt: new Date(Date.now() - secondsAgo * 1000) });
  // Start reading messages from a minute ago (as if the last run stopped there).
  const rewind = () => t.admin.execute(sql`update public.push_state set messages_until = now() - interval '1 minute'`);

  beforeAll(async () => {
    t = await createTestDb();
    owner = await t.createUser("owner@example.com");
    sam = await t.createUser("sam@example.com");
    priya = await t.createUser("priya@example.com");
    agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
    subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
    await t.admin.insert(subAccountMembers).values([
      { subAccountId, agencyId, userId: sam, role: "user", modules: ["conversations", "contacts"] },
      { subAccountId, agencyId, userId: priya, role: "user", modules: ["contacts"] },
    ]);
    const keys = pushVapidKeys();
    Object.assign(process.env, { VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey });
    process.env.VAPID_SUBJECT = "mailto:support@example.test";
  });

  afterAll(async () => {
    delete process.env.VAPID_PUBLIC_KEY;
    delete process.env.VAPID_PRIVATE_KEY;
    delete process.env.VAPID_SUBJECT;
    await t?.cleanup();
  });

  beforeEach(() => {
    got.length = 0;
    gone.clear();
  });

  it("each person saves, sees and removes only their own devices", async () => {
    const phone = browser();
    const id = await as(sam, (tx) => savePushDevice(tx, { ...phone, label: "Chrome on Android" }));
    expect((await as(sam, (tx) => listPushDevices(tx))).map((d) => [d.id, d.label])).toEqual([[id, "Chrome on Android"]]);
    expect(await as(priya, (tx) => listPushDevices(tx))).toEqual([]);
    expect(await as(priya, (tx) => removePushDevice(tx, { id }))).toBe(false);
    // The same browser signed in as someone else moves to them.
    await as(priya, (tx) => savePushDevice(tx, { ...phone, label: "Shared laptop" }));
    expect(await as(sam, (tx) => listPushDevices(tx))).toEqual([]);
    expect(await as(priya, (tx) => removePushDevice(tx, { endpoint: phone.endpoint }))).toBe(true);
    // Only real push services, and only sound keys.
    await expect(as(sam, (tx) => savePushDevice(tx, { ...browser("evil.test") }))).rejects.toThrow("isn't supported");
    await expect(as(sam, (tx) => savePushDevice(tx, { ...browser(), p256dh: "short" }))).rejects.toThrow();
    // Ten devices each: the oldest goes.
    for (let i = 0; i < 11; i++) await as(sam, (tx) => savePushDevice(tx, { ...browser(), label: `Device ${i}` }));
    const mine = await as(sam, (tx) => listPushDevices(tx));
    expect(mine).toHaveLength(10);
    expect(mine.map((d) => d.label)).not.toContain("Device 0");
    for (const d of mine) await as(sam, (tx) => removePushDevice(tx, { id: d.id }));
  });

  it("sends a test to the person's own devices and drops the ones the service says are gone", async () => {
    const a = browser();
    const b = browser();
    await as(sam, (tx) => savePushDevice(tx, a));
    await as(sam, (tx) => savePushDevice(tx, b));
    gone.add(b.endpoint);
    expect(await as(sam, (tx) => sendTestPush(tx, { fetch: service }))).toEqual({ sent: 1, devices: 2 });
    const sentToA = got.find((g) => g.endpoint === a.endpoint)!;
    expect(a.decrypt(sentToA.body)).toMatchObject({ title: "Notifications are on", link: "/account/notifications" });
    expect(sentToA.headers.get("content-encoding")).toBe("aes128gcm");
    expect(sentToA.headers.get("authorization")).toMatch(/^vapid t=.+, k=/);
    expect((await as(sam, (tx) => listPushDevices(tx))).length).toBe(1);
    await as(sam, (tx) => removePushDevice(tx, { endpoint: a.endpoint }));
  });

  it("pushes team alerts and new messages in conversations assigned to the person, once", async () => {
    const samPhone = browser();
    const priyaPhone = browser();
    await as(sam, (tx) => savePushDevice(tx, samPhone));
    await as(priya, (tx) => savePushDevice(tx, priyaPhone));
    await runPushNotifications(run, { fetch: service }); // clears anything older
    got.length = 0;

    await t.admin.insert(teamNotifications).values({ agencyId, subAccountId, userId: sam, kind: "note_mention", title: "Owner mentioned you", body: "Can you call back?", link: `/s/${subAccountId}/conversations` });
    const mineConv = await thread("Asha", sam);
    const priyaConv = await thread("Ravi", priya); // Priya can't open conversations: no push
    const unassigned = await thread("Meena", null);
    await rewind();
    await inbound(mineConv, "Hi, are you open today?", 20);
    await inbound(mineConv, "I'd like to book a cleaning", 10);
    await inbound(priyaConv, "Hello", 10);
    await inbound(unassigned, "Hello?", 10);

    const r = await runPushNotifications(run, { fetch: service });
    expect(r).toEqual({ notifications: 2, sent: 2, removed: 0 });
    expect(got.every((g) => g.endpoint === samPhone.endpoint)).toBe(true);
    const shown = got.map((g) => samPhone.decrypt(g.body));
    expect(shown).toEqual(
      expect.arrayContaining([
        { title: "Owner mentioned you", body: "Can you call back?", link: `/s/${subAccountId}/conversations`, tag: expect.stringMatching(/^alert-/) },
        { title: "Asha · WhatsApp", body: "2 new messages. Latest: I'd like to book a cleaning", link: `/s/${subAccountId}/conversations?c=${mineConv}`, tag: `conv-${mineConv}` },
      ]),
    );
    expect((await as(sam, (tx) => listPushDevices(tx)))[0]!.lastSentAt).not.toBeNull();

    // Nothing again on the next run.
    got.length = 0;
    expect(await runPushNotifications(run, { fetch: service })).toEqual({ notifications: 0, sent: 0, removed: 0 });

    // A device the service says is gone is removed.
    await rewind();
    await inbound(mineConv, "Still there?", 8);
    gone.add(samPhone.endpoint);
    expect(await runPushNotifications(run, { fetch: service })).toEqual({ notifications: 1, sent: 0, removed: 1 });
    expect(await as(sam, (tx) => listPushDevices(tx))).toEqual([]);
  });

  it("a white-label agency's pushes carry its own app icon; everyone else's get ASR Media Pro's (none sent)", async () => {
    const supabase = process.env.NEXT_PUBLIC_SUPABASE_URL;
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://proj.supabase.test";
    try {
      const glow = await as(owner, (tx) => createAgency(tx, { name: "Glow Studio", slug: "glow-studio" }));
      const glowClient = await as(owner, (tx) => createSubAccount(tx, { agencyId: glow, name: "Glow client" }));
      const logo = `branding/${glow}/logo-1.png`;
      await t.admin.update(agencies).set({ branding: { logoUrl: `https://proj.supabase.test/storage/v1/object/public/${logo}`, primaryColor: "#0F766E" } }).where(eq(agencies.id, glow));
      const icon = appIconPath({ name: "Glow Studio", logoPath: logo, color: "#0f766e" }, "192");
      expect(icon).toMatch(/^\/api\/app-icon\?p=branding%2F/);

      const iconOf = await run((tx) => pushIcons(tx, [`/agency/${glow}/chat?team=internal`, `/s/${glowClient}/team-chat`, `/s/${subAccountId}/conversations`, `/agency/${agencyId}/chat`, "/account/notifications", null]));
      expect(iconOf(`/agency/${glow}/chat?team=dm:${owner}`)).toBe(icon);
      expect(iconOf(`/agency/${glow}`)).toBe(icon);
      expect(iconOf(`/s/${glowClient}/team-chat?view=messages`)).toBe(icon);
      // An agency without its own logo, links outside any agency, and anything not looked up: ASR Media Pro's.
      expect(iconOf(`/s/${subAccountId}/conversations`)).toBeNull();
      expect(iconOf(`/agency/${agencyId}/chat`)).toBeNull();
      expect(iconOf("/account/notifications")).toBeNull();
      expect(iconOf(`/agency/${glow}x/chat`)).toBeNull();
      expect(iconOf(null)).toBeNull();

      // Through the tick: the alert about the white-label client account shows that agency's icon.
      const phone = browser();
      await as(owner, (tx) => savePushDevice(tx, phone));
      await runPushNotifications(run, { fetch: service });
      got.length = 0;
      await t.admin.insert(teamNotifications).values([
        { agencyId: glow, subAccountId: glowClient, userId: owner, kind: "note_mention", title: "Glow alert", body: "Hi", link: `/s/${glowClient}/conversations` },
        { agencyId, subAccountId, userId: owner, kind: "note_mention", title: "ASR alert", body: "Hi", link: `/s/${subAccountId}/conversations` },
      ]);
      await runPushNotifications(run, { fetch: service });
      const shown = got.filter((g) => g.endpoint === phone.endpoint).map((g) => phone.decrypt(g.body));
      expect(shown.find((m) => m.title === "Glow alert")?.icon).toBe(icon);
      expect(shown.find((m) => m.title === "ASR alert")).toBeDefined();
      expect(shown.find((m) => m.title === "ASR alert")).not.toHaveProperty("icon");
      await as(owner, (tx) => removePushDevice(tx, { endpoint: phone.endpoint }));
    } finally {
      if (supabase === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
      else process.env.NEXT_PUBLIC_SUPABASE_URL = supabase;
    }
  });

  it("does nothing while push isn't set up", async () => {
    const key = process.env.VAPID_PRIVATE_KEY;
    delete process.env.VAPID_PRIVATE_KEY;
    try {
      expect(await runPushNotifications(run, { fetch: service })).toEqual({ notifications: 0, sent: 0, removed: 0 });
      expect(got).toEqual([]);
    } finally {
      process.env.VAPID_PRIVATE_KEY = key;
    }
  });

  it("the tick's functions are for the service role only", async () => {
    await expect(as(sam, (tx) => tx.execute(sql`select * from app.push_due(10)`))).rejects.toThrow();
    await expect(as(sam, (tx) => tx.execute(sql`select app.push_sent('https://fcm.googleapis.com/x', true, false)`))).rejects.toThrow();
    await expect(as(sam, (tx) => tx.execute(sql`select * from public.push_state`))).rejects.toThrow();
    await expect(as(sam, (tx) => tx.execute(sql`insert into public.push_subscriptions (user_id, endpoint, p256dh, auth) values (${sam}, 'https://fcm.googleapis.com/y', 'x', 'y')`))).rejects.toThrow();
  });
});
