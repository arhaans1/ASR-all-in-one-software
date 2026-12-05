import { subAccountMembers, withService, withUser, type UserTx } from "@asr/db";
import { createHmac, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  completeEmbeddedSignup,
  connectWhatsAppChannel,
  createAgency,
  createSubAccount,
  decryptSecret,
  disconnectChannel,
  embeddedNumberTaken,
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
  if (u.searchParams.get("fields")?.includes("owner_business_info")) return Response.json({ name: "Smile WABA", owner_business_info: { name: "Smile Dental Pvt Ltd", id: "42" } });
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
    const input = { code: "fb-one-time-code-1", wabaId: "700800900", phoneNumberId: "300400500" };
    const numberTaken = (p: string) => server((s) => embeddedNumberTaken(s, subA, p));

    // Switched off: nothing is called.
    await expect(as(owner, (tx) => completeEmbeddedSignup(tx, scope, input, { numberTaken, fetch: fakeMeta, env: {} }))).rejects.toThrow("isn't switched on");
    expect(calls).toHaveLength(0);

    oauthFails = true;
    await expect(as(owner, (tx) => completeEmbeddedSignup(tx, scope, input, { numberTaken, fetch: fakeMeta, env }))).rejects.toThrow("Meta didn't accept the sign-in: This authorization code has been used.");
    oauthFails = false;
    calls.length = 0;

    expect(await as(owner, (tx) => completeEmbeddedSignup(tx, scope, input, { numberTaken, fetch: fakeMeta, env }))).toEqual({ address: "+91 90000 33333", registered: true, pendingReason: null });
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
    await expect(as(staff, (tx) => completeEmbeddedSignup(tx, { ...scope, userId: staff }, input, { numberTaken, fetch: fakeMeta, env }))).rejects.toThrow("Only admins");
    await expect(
      as(owner, (tx) => completeEmbeddedSignup(tx, { ...scope, subAccountId: subB }, input, { numberTaken: (p) => server((s) => embeddedNumberTaken(s, subB, p)), fetch: fakeMeta, env })),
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

  it("live checks for an Embedded Signup number", async () => {
    const checks = await server((tx) => whatsappSetupChecks(tx, subA, fakeMeta));
    const by = Object.fromEntries(checks.map((c) => [c.step, c]));
    expect(by.business).toMatchObject({ status: "done", detail: "Business: Smile Dental Pvt Ltd" });
    expect(by.app!.status).toBe("done");
    expect(by.number).toMatchObject({ status: "done" });
    expect(by.payment!.status).toBe("todo");
    expect(by.token!.status).toBe("done");
    expect(by.secret!.status).toBe("done");
    expect(by.webhook!.status).toBe("done");
    expect(by.live!.status).toBe("done");
    expect(JSON.stringify(checks)).not.toContain(BIZ_TOKEN);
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
});
