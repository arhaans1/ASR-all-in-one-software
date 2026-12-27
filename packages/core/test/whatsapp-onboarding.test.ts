import { subAccountMembers, withService, withUser, type UserTx } from "@asr/db";
import { createHmac, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  completeEmbeddedSignup,
  connectWhatsAppChannel,
  createAgency,
  createSubAccount,
  decryptSecret,
  disconnectChannel,
  embeddedSignupConfig,
  handleWhatsAppAppWebhook,
  listChannels,
  listConversations,
  releaseEmbeddedChannel,
  whatsappAppChallenge,
  whatsappSetupChecks,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

// Fake values only: nothing here talks to Meta.
const env = { WHATSAPP_EMBEDDED_SIGNUP_ENABLED: "true", META_APP_ID: "111222333444", META_APP_SECRET: "asr_app_secret_test", META_ES_CONFIG_ID: "555666777888", META_WEBHOOK_VERIFY_TOKEN: "verify-token-test" };
const BIZ_TOKEN = "EAAB".padEnd(60, "z");

let t: TestDb;
let owner: string;
let staff: string;
let agencyId: string;
let subA: string;
let subB: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);

const calls: { method: string; url: string; body: unknown; auth: string | null }[] = [];
let oauthFails = false;
const fakeMeta = (async (url: string, init?: RequestInit) => {
  const method = init?.method ?? "GET";
  const auth = new Headers(init?.headers).get("authorization");
  calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : null, auth });
  const u = new URL(url);
  if (u.pathname.endsWith("/oauth/access_token")) {
    if (oauthFails) return Response.json({ error: { message: "This authorization code has been used." } }, { status: 400 });
    return Response.json({ access_token: BIZ_TOKEN, token_type: "bearer" });
  }
  if (u.pathname.endsWith("/subscribed_apps") && method === "POST") return Response.json({ success: true });
  if (u.pathname.endsWith("/subscribed_apps") && method === "DELETE") return Response.json({ success: true });
  if (u.pathname.endsWith("/subscribed_apps")) return Response.json({ data: [{ whatsapp_business_api_data: { id: "111222333444", name: "ASR" } }] });
  if (u.pathname.endsWith("/register")) return Response.json({ success: true });
  if (u.searchParams.get("fields")?.includes("display_phone_number")) {
    return Response.json({ display_phone_number: "+91 90000 33333", verified_name: "Smile Dental", code_verification_status: "VERIFIED", name_status: "APPROVED" });
  }
  // Like Meta for a Tech Provider: BSP-only fields and debug_token refuse the business token.
  const bizToken = auth === `Bearer ${BIZ_TOKEN}`;
  if (u.searchParams.get("fields")?.includes("owner_business_info")) {
    if (bizToken) return Response.json({ error: { message: "This action requires that the Business that owns this App is a Business Solution Provider for WhatsApp" } }, { status: 400 });
    return Response.json({ name: "Smile WABA", owner_business_info: { name: "Smile Dental Pvt Ltd", id: "42" } });
  }
  if (u.pathname.endsWith("/178164081134500") && u.searchParams.get("fields") === "name") return Response.json({ name: "Smile Dental Pvt Ltd", id: "178164081134500" });
  if (u.pathname.endsWith("/700800900") && u.searchParams.get("fields") === "name") return Response.json({ name: "Smile WABA", id: "700800900" });
  if (u.pathname.endsWith("/debug_token") && bizToken) return Response.json({ error: { message: "(#100) You must provide an app access token, or a user access token that is an owner or developer of the app" } }, { status: 400 });
  if (u.pathname.endsWith("/debug_token") && auth === `Bearer ${env.META_APP_ID}|${env.META_APP_SECRET}`) {
    return Response.json({ data: { app_id: env.META_APP_ID, application: "ASR", is_valid: true, expires_at: 0, scopes: ["whatsapp_business_messaging", "whatsapp_business_management"] } });
  }
  if (u.pathname.endsWith("/debug_token")) {
    return Response.json({ data: { app_id: "999000111", application: "Smile app", is_valid: true, expires_at: 0, scopes: ["whatsapp_business_messaging", "whatsapp_business_management"] } });
  }
  if (u.pathname.endsWith("/me")) {
    const good = createHmac("sha256", "manual_app_secret_1").update("EAAG".padEnd(40, "x")).digest("hex");
    return u.searchParams.get("appsecret_proof") === good ? Response.json({ id: "1" }) : Response.json({ error: { message: "Invalid appsecret_proof provided in the API argument" } }, { status: 400 });
  }
  return Response.json({ error: { message: "unexpected " + url } }, { status: 400 });
}) as unknown as typeof fetch;

const sign = (body: string, secret = env.META_APP_SECRET) => `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  staff = await t.createUser("staff@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subA = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  subB = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Other Clinic" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId: subA, agencyId, userId: staff, role: "user", modules: ["contacts", "conversations"] });
});
afterAll(async () => {
  await t?.cleanup();
});

describe("WhatsApp onboarding", () => {
  it("shows Embedded Signup only with the flag and ASR's Meta app set; checks the app webhook's verify token", () => {
    expect(embeddedSignupConfig({})).toBeNull();
    expect(embeddedSignupConfig({ ...env, WHATSAPP_EMBEDDED_SIGNUP_ENABLED: "false" })).toBeNull();
    expect(embeddedSignupConfig({ ...env, META_ES_CONFIG_ID: "" })).toBeNull();
    expect(embeddedSignupConfig({ ...env, META_APP_SECRET: "" })).toBeNull();
    expect(embeddedSignupConfig(env)).toEqual({ appId: "111222333444", configId: "555666777888", graphVersion: "v27.0" });
    expect(JSON.stringify(embeddedSignupConfig(env))).not.toContain(env.META_APP_SECRET);

    expect(whatsappAppChallenge("subscribe", "verify-token-test", env)).toBe(true);
    expect(whatsappAppChallenge("subscribe", "verify-token-tesx", env)).toBe(false);
    expect(whatsappAppChallenge("unsubscribe", "verify-token-test", env)).toBe(false);
    expect(whatsappAppChallenge("subscribe", "", {})).toBe(false);
  });

  it("before connecting, every step is to do", async () => {
    const checks = await server((tx) => whatsappSetupChecks(tx, subA, fakeMeta));
    expect(checks).toHaveLength(9);
    expect(checks.every((c) => c.status === "todo")).toBe(true);
  });

  it("connects a number with Embedded Signup: code swap, subscribe, register with a PIN, saved encrypted", async () => {
    const scope = { agencyId, subAccountId: subA, userId: owner };
    const input = { code: "fb-one-time-code-1", wabaId: "700800900", phoneNumberId: "300400500", session: { event: "FINISH", business_id: "178164081134500" } };
    const db = (user: string) => ({ asUser: <T,>(fn: (tx: UserTx) => Promise<T>) => as(user, fn), service: server });

    // Switched off: nothing is called.
    await expect(completeEmbeddedSignup(db(owner), scope, input, { fetch: fakeMeta, env: {} })).rejects.toThrow("isn't switched on");
    expect(calls).toHaveLength(0);

    oauthFails = true;
    await expect(completeEmbeddedSignup(db(owner), scope, input, { fetch: fakeMeta, env })).rejects.toThrow("Meta didn't accept the sign-in: This authorization code has been used.");
    oauthFails = false;
    calls.length = 0;

    expect(await completeEmbeddedSignup(db(owner), scope, input, { fetch: fakeMeta, env })).toEqual({ address: "+91 90000 33333", registered: true, pendingReason: null });
    const [exchange, subscribe, , register] = calls;
    expect(new URL(exchange!.url).searchParams.get("client_id")).toBe("111222333444");
    expect(new URL(exchange!.url).searchParams.get("code")).toBe("fb-one-time-code-1");
    expect(subscribe).toMatchObject({ method: "POST", auth: `Bearer ${BIZ_TOKEN}` });
    expect(subscribe!.url).toContain("/700800900/subscribed_apps");
    expect(register!.url).toContain("/300400500/register");
    expect(register!.body).toMatchObject({ messaging_product: "whatsapp", pin: expect.stringMatching(/^\d{6}$/) });

    const [wa] = (await as(owner, (tx) => listChannels(tx, subA))).filter((c) => c.kind === "whatsapp");
    expect(wa).toMatchObject({ address: "+91 90000 33333", verifyToken: null, settings: { phoneNumberId: "300400500", wabaId: "700800900", mode: "embedded", coexistence: false } });
    // Staff can't see secrets, and the token is stored encrypted with the PIN that was set.
    const [row] = await t.admin.execute<{ encrypted_secret: string }>(`select encrypted_secret from messaging_channels where id = '${wa!.id}'` as never);
    expect(row!.encrypted_secret).not.toContain(BIZ_TOKEN);
    expect(JSON.parse(decryptSecret(row!.encrypted_secret))).toEqual({ accessToken: BIZ_TOKEN, pin: (register!.body as { pin: string }).pin });

    // Staff can't connect channels (RLS), and the same number can't go into a second account.
    await expect(completeEmbeddedSignup(db(staff), { ...scope, userId: staff }, input, { fetch: fakeMeta, env })).rejects.toThrow("Only admins");
    await expect(
      completeEmbeddedSignup(db(owner), { ...scope, subAccountId: subB }, input, { fetch: fakeMeta, env }),
    ).rejects.toThrow("already connected to another account");
  });

  it("routes the app-level webhook by phone number id (template reviews by business account) and checks ASR's signature", async () => {
    const msg = JSON.stringify({
      object: "whatsapp_business_account",
      entry: [
        {
          id: "700800900",
          changes: [
            { field: "messages", value: { metadata: { phone_number_id: "300400500" }, contacts: [{ wa_id: "919811122233", profile: { name: "Asha" } }], messages: [{ from: "919811122233", id: "wamid.es1", type: "text", text: { body: "Hello from Embedded Signup" } }] } },
            { field: "messages", value: { metadata: { phone_number_id: "1" }, messages: [{ from: "919800000000", id: "wamid.es2", type: "text", text: { body: "Not ours" } }] } },
          ],
        },
      ],
    });
    expect(await server((tx) => handleWhatsAppAppWebhook(tx, msg, sign(msg, "wrong"), env))).toBe(false);
    expect(await server((tx) => handleWhatsAppAppWebhook(tx, msg, sign(msg), {}))).toBe(false);
    expect(await server((tx) => handleWhatsAppAppWebhook(tx, msg, sign(msg), env))).toBe(true);
    const inbox = await as(owner, (tx) => listConversations(tx, subA));
    expect(inbox).toHaveLength(1);
    expect(inbox[0]).toMatchObject({ name: "Asha", lastMessagePreview: "Hello from Embedded Signup" });
    expect(await as(owner, (tx) => listConversations(tx, subB))).toEqual([]);

    // The guide sees the webhook (and the real incoming message).
    const [wa] = (await as(owner, (tx) => listChannels(tx, subA))).filter((c) => c.kind === "whatsapp");
    expect(wa!.settings).toMatchObject({ lastWebhookAt: expect.any(String), lastInboundAt: expect.any(String) });

    // Users can't call the routing helpers.
    await expect(as(owner, (tx) => tx.execute(`select * from app.whatsapp_embedded_channels('300400500', null)` as never))).rejects.toThrow();
  });

  it("live checks for an Embedded Signup number: no BSP-only calls, debug_token with ASR's app token", async () => {
    calls.length = 0;
    const checks = await server((tx) => whatsappSetupChecks(tx, subA, fakeMeta, env));
    const by = Object.fromEntries(checks.map((c) => [c.step, c]));
    expect(by.business).toMatchObject({ status: "done", detail: "Business: Smile Dental Pvt Ltd" });
    expect(by.app!.status).toBe("done");
    expect(by.number).toMatchObject({ status: "done" });
    expect(by.payment).toMatchObject({ status: "unknown", detail: expect.stringContaining("WhatsApp Manager") });
    expect(by.token).toMatchObject({ status: "done", detail: "Business token from Embedded Signup." });
    expect(calls.some((c) => c.url.includes("owner_business_info") || c.url.includes("primary_funding_id"))).toBe(false);
    expect(calls.find((c) => c.url.includes("/debug_token"))!.auth).toBe(`Bearer ${env.META_APP_ID}|${env.META_APP_SECRET}`);
    // Without ASR's app secret in the environment, the token check falls back to "it reads the number".
    const fallback = Object.fromEntries((await server((tx) => whatsappSetupChecks(tx, subA, fakeMeta, {}))).map((c) => [c.step, c]));
    expect(fallback.token).toMatchObject({ status: "done", detail: expect.stringContaining("reads the number") });
    expect(Object.values(fallback).some((c) => /Business Solution Provider|app access token/.test(c.detail))).toBe(false);
    expect(JSON.stringify(checks)).not.toContain(env.META_APP_SECRET);
    expect(by.secret!.status).toBe("done");
    expect(by.webhook!.status).toBe("done");
    expect(by.live!.status).toBe("done");
    expect(JSON.stringify(checks)).not.toContain(BIZ_TOKEN);
  });

  it("live checks re-subscribe ASR's app when Meta lost the subscription (no messages would arrive)", async () => {
    calls.length = 0;
    let posted = false;
    const unsubscribed = (async (url: string, init?: RequestInit) => {
      const u = new URL(url);
      if (u.pathname.endsWith("/subscribed_apps") && (init?.method ?? "GET") === "GET") {
        calls.push({ method: "GET", url, body: null, auth: new Headers(init?.headers).get("authorization") });
        return Response.json({ data: posted ? [{ whatsapp_business_api_data: { id: env.META_APP_ID } }] : [{ whatsapp_business_api_data: { id: "999000111", name: "Some other app" } }] });
      }
      if (u.pathname.endsWith("/subscribed_apps") && init?.method === "POST") posted = true;
      return fakeMeta(url, init);
    }) as unknown as typeof fetch;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const by = Object.fromEntries((await server((tx) => whatsappSetupChecks(tx, subA, unsubscribed, env))).map((c) => [c.step, c]));
    const post = calls.find((c) => c.method === "POST" && c.url.includes("/700800900/subscribed_apps"));
    expect(post!.auth).toBe(`Bearer ${BIZ_TOKEN}`);
    expect(by.webhook).toMatchObject({ status: "done", detail: expect.stringContaining("subscribed again now") });
    expect(JSON.stringify(warn.mock.calls)).not.toContain(BIZ_TOKEN);
    // Subscribed now: the next check makes no POST.
    calls.length = 0;
    await server((tx) => whatsappSetupChecks(tx, subA, unsubscribed, env));
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    warn.mockRestore();
  });

  it("disconnecting releases the business account's webhooks", async () => {
    calls.length = 0;
    await server((tx) => releaseEmbeddedChannel(tx, subA, fakeMeta));
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: "DELETE", auth: `Bearer ${BIZ_TOKEN}` });
    expect(calls[0]!.url).toContain("/700800900/subscribed_apps");
    await as(owner, (tx) => disconnectChannel(tx, subA, "whatsapp"));
    calls.length = 0;
    await server((tx) => releaseEmbeddedChannel(tx, subA, fakeMeta)); // nothing connected: no call
    expect(calls).toHaveLength(0);
  });

  it("live checks for a manual setup: token, app secret and webhook", async () => {
    await as(owner, (tx) =>
      connectWhatsAppChannel(tx, { agencyId, subAccountId: subB, userId: owner }, { phoneNumberId: "1234567890", accessToken: "EAAG".padEnd(40, "x"), appSecret: "manual_app_secret_1", wabaId: "" }, fakeMeta),
    );
    let by = Object.fromEntries((await server((tx) => whatsappSetupChecks(tx, subB, fakeMeta))).map((c) => [c.step, c]));
    expect(by.app).toMatchObject({ status: "done", detail: "App: Smile app" });
    expect(by.token!.status).toBe("done");
    expect(by.secret!.status).toBe("done");
    expect(by.ids!.status).toBe("todo"); // no business account ID yet
    expect(by.business!.status).toBe("unknown");
    expect(by.webhook!.status).toBe("unknown");
    expect(by.live!.status).toBe("unknown");

    await as(owner, (tx) =>
      connectWhatsAppChannel(tx, { agencyId, subAccountId: subB, userId: owner }, { phoneNumberId: "1234567890", accessToken: "EAAG".padEnd(40, "x"), appSecret: "a_wrong_app_secret", wabaId: "" }, fakeMeta),
    );
    by = Object.fromEntries((await server((tx) => whatsappSetupChecks(tx, subB, fakeMeta))).map((c) => [c.step, c]));
    expect(by.secret).toMatchObject({ status: "todo", detail: expect.stringContaining("doesn't match") });
  });

  it("app-level webhook: matches the hand-connected sign-in code channel, no other manual one, and logs every status", async () => {
    // subB's manual channel from the test above.
    const [ch] = (await as(owner, (tx) => listChannels(tx, subB))).filter((c) => c.kind === "whatsapp");
    await t.admin.execute(`update messaging_channels set settings = settings || '{"wabaId":"555000111"}' where id = '${ch!.id}'` as never);
    const body = (phone: string) =>
      JSON.stringify({
        entry: [{ id: "555000111", changes: [{ field: "messages", value: { metadata: { phone_number_id: phone }, statuses: [
          { id: "wamid.otp1", status: "failed", timestamp: "1798349471", recipient_id: "919811122233", errors: [{ code: 131042, title: "Payment issue", message: "Payment issue", error_data: { details: "Add a payment method" } }] },
          { id: "wamid.otp2", status: "delivered", timestamp: "1798349472", recipient_id: "919811122233", pricing: { category: "authentication" }, conversation: { origin: { type: "authentication" } } },
        ] } }] }],
      });
    const seen = async () => (await as(owner, (tx) => listChannels(tx, subB))).find((c) => c.id === ch!.id)!.settings.lastWebhookAt;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const post = (raw: string, e: Record<string, string>) => server((tx) => handleWhatsAppAppWebhook(tx, raw, sign(raw), e));
    try {
      const otpEnv = { ...env, OTP_WHATSAPP_CHANNEL_ID: ch!.id };
      // Not the sign-in code channel, or another number: no match, but the statuses are still logged.
      expect(await post(body("1234567890"), env)).toBe(true);
      expect(await post(body("999"), otpEnv)).toBe(true);
      expect(await seen()).toBeUndefined();
      expect(warn.mock.calls.filter((c) => c[0] === "whatsapp message status")).toHaveLength(2);

      warn.mockClear();
      info.mockClear();
      expect(await post(body("1234567890"), otpEnv)).toBe(true);
      expect(await seen()).toEqual(expect.any(String));
      expect(warn.mock.calls.map((c) => c[0])).toEqual(["whatsapp message status"]);
      expect(JSON.parse(warn.mock.calls[0]![1] as string)).toEqual({
        phoneNumberId: "1234567890", id: "wamid.otp1", status: "failed", timestamp: "1798349471", recipientLast4: "2233",
        errors: [{ code: 131042, title: "Payment issue", message: "Payment issue", details: "Add a payment method" }], pricing: null, conversation: null,
      });
      const ok = info.mock.calls.find((c) => c[0] === "whatsapp message status")!;
      expect(JSON.parse(ok[1] as string)).toMatchObject({ id: "wamid.otp2", status: "delivered", errors: [], pricing: "authentication", conversation: "authentication" });
      expect(JSON.stringify([...warn.mock.calls, ...info.mock.calls])).not.toContain("919811122233");
    } finally {
      warn.mockRestore();
      info.mockRestore();
    }
  });
});
