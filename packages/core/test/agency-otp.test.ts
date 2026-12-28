import { agencyOtpSenders, messagingChannels, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { createHmac, randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  completeEmbeddedSignup,
  connectOtpEmbedded,
  connectOtpManually,
  connectWhatsAppChannel,
  createAgency,
  createSubAccount,
  getAgencyOtpSettings,
  handleWhatsAppAppWebhook,
  handleWhatsAppWebhook,
  isOtpTemplate,
  otpTemplateStatus,
  pickOtpChannel,
  pickOtpTemplate,
  refreshAgencyOtp,
  removeAgencyOtpSender,
  runAgencyOtpChecks,
  sendAgencyOtpTest,
  sendRoutedOtp,
  submitAgencyOtpTemplate,
  whatsAppOtpAvailable,
  type MetaTemplate,
  type OtpDb,
} from "../src";

// An agency's own WhatsApp number for sign-in codes (docs/ARCHITECTURE.md "An agency's own WhatsApp number for codes"),
// with a real database and Meta's Graph API faked: nothing here talks to Meta.
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
const APP_SECRET = "asr_app_secret_test";
const ES = { WHATSAPP_EMBEDDED_SIGNUP_ENABLED: "true", META_APP_ID: "111222333444", META_APP_SECRET: APP_SECRET, META_ES_CONFIG_ID: "555666777888", META_WEBHOOK_VERIFY_TOKEN: "verify" };
const TOKEN = { agencyA: "EAAagencyA".padEnd(50, "a"), agencyB: "EAAagencyB".padEnd(50, "b"), platform: "EAAplatform".padEnd(50, "p"), biz: "EAABbiz".padEnd(50, "z"), client: "EAAclient".padEnd(50, "c") };
const TO = "+919812345678";

let t: TestDb;
const u = {} as Record<"ownerA" | "ownerB" | "platform", string>;
const ag = {} as Record<"a" | "b" | "platform", string>;
const sub = {} as Record<"a1" | "a2" | "b1" | "platform", string>;
let platformEnv: Record<string, string>;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const service = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const db = (user: string): OtpDb => ({ asUser: (fn) => as(user, fn), service });

// ── A small Meta ────────────────────────────────────────────────────────────────────
type Call = { method: string; path: string; token: string; body: Record<string, unknown> | null };
const calls: Call[] = [];
const numbers: Record<string, { waba: string; display: string; platform?: string; biz?: boolean }> = {};
let templates: Record<string, (MetaTemplate & { status: string })[]> = {};
const taken = new Set<string>();
const sendFails: Record<string, string> = {};
let registerFails = false;
let templatesFail: string | null = null;
const no = (message: string, status = 400) => Response.json({ error: { message } }, { status });
const meta = (async (url: string, init?: RequestInit) => {
  const x = new URL(url);
  const path = x.pathname.replace(/^\/v[\d.]+\//, "");
  const method = init?.method ?? "GET";
  const body = init?.body ? JSON.parse(String(init.body)) : null;
  calls.push({ method, path, token: (new Headers(init?.headers).get("authorization") ?? "").replace("Bearer ", ""), body });
  if (path === "oauth/access_token") return Response.json({ access_token: TOKEN.biz });
  const [id, what] = path.split("/") as [string, string | undefined];
  if (what === "phone_numbers") return Response.json({ data: Object.entries(numbers).filter(([, n]) => n.waba === id).map(([nid, n]) => ({ id: nid, display_phone_number: n.display, verified_name: "Test", platform_type: n.platform ?? "CLOUD_API" })) });
  if (what === "subscribed_apps") return Response.json({ success: true });
  if (what === "register") return registerFails ? no("Two step verification PIN mismatch") : Response.json({ success: true });
  if (what === "messages") return sendFails[id] ? no(sendFails[id]!) : Response.json({ messages: [{ id: `wamid.${id}` }] });
  if (what === "message_templates") {
    if (templatesFail) return no(templatesFail);
    if (method === "GET") return Response.json({ data: templates[id] ?? [] });
    if (taken.has(body.name)) return no("New English (US) content can't be added while the existing English (US) content is being deleted.");
    const made = { id: `t-${body.name}`, name: body.name, language: body.language, category: body.category, status: "PENDING", components: body.components };
    (templates[id] ??= []).push(made);
    return Response.json({ id: made.id, status: "PENDING" });
  }
  if (numbers[id]) return Response.json({ id, display_phone_number: numbers[id]!.display, verified_name: "Test", is_on_biz_app: numbers[id]!.biz ?? false, platform_type: "CLOUD_API" });
  return Response.json({ id, name: "Account" });
}) as unknown as typeof fetch;

const sent = () => calls.filter((c) => c.path.endsWith("/messages"));
const settings = (user: string, agency: string) => as(user, (tx) => getAgencyOtpSettings(tx, agency));
const approve = (waba: string, status = "APPROVED") => templates[waba]!.forEach((x) => (x.status = status));
const connectA = () => connectOtpManually(db(u.ownerA), ag.a, { wabaId: "700100100", phoneNumberId: "300100100", accessToken: TOKEN.agencyA }, { fetch: meta, env: {} });
/** Agency A's own number, connected with an approved template. */
async function readyA() {
  await connectA();
  await submitAgencyOtpTemplate(db(u.ownerA), ag.a, { fetch: meta });
  approve("700100100");
  await refreshAgencyOtp(db(u.ownerA), ag.a, { fetch: meta });
  calls.length = 0;
}

beforeAll(async () => {
  t = await createTestDb();
  for (const k of ["ownerA", "ownerB", "platform"] as const) u[k] = await t.createUser(`${k.toLowerCase()}@example.com`);
  ag.a = await as(u.ownerA, (tx) => createAgency(tx, { name: "Agency A", slug: "otp-a" }));
  ag.b = await as(u.ownerB, (tx) => createAgency(tx, { name: "Agency B", slug: "otp-b" }));
  ag.platform = await as(u.platform, (tx) => createAgency(tx, { name: "Platform", slug: "otp-platform" }));
  sub.a1 = await as(u.ownerA, (tx) => createSubAccount(tx, { agencyId: ag.a, name: "Smile Dental" }));
  sub.a2 = await as(u.ownerA, (tx) => createSubAccount(tx, { agencyId: ag.a, name: "Fit Club" }));
  sub.b1 = await as(u.ownerB, (tx) => createSubAccount(tx, { agencyId: ag.b, name: "Other" }));
  sub.platform = await as(u.platform, (tx) => createSubAccount(tx, { agencyId: ag.platform, name: "ASR" }));
  Object.assign(numbers, {
    "300100100": { waba: "700100100", display: "+91 90000 11111" },
    "300200200": { waba: "700200200", display: "+91 90000 22222" },
    "300900900": { waba: "700900900", display: "+91 90000 99999" },
    "300500500": { waba: "700500500", display: "+91 90000 55555" },
    "300600600": { waba: "700600600", display: "+91 90000 66666" },
  });
  // The platform's number (OTP_WHATSAPP_CHANNEL_ID).
  await as(u.platform, (tx) => connectWhatsAppChannel(tx, { agencyId: ag.platform, subAccountId: sub.platform, userId: u.platform }, { phoneNumberId: "300900900", wabaId: "700900900", accessToken: TOKEN.platform, appSecret: "platform_secret_00001" }, meta));
  const [ch] = await t.admin.select().from(messagingChannels).where(eq(messagingChannels.subAccountId, sub.platform));
  platformEnv = { OTP_WHATSAPP_CHANNEL_ID: ch!.id };
});
afterAll(async () => {
  await t?.cleanup();
});
beforeEach(async () => {
  await t.admin.delete(agencyOtpSenders);
  calls.length = 0;
  templates = {};
  taken.clear();
  for (const k of Object.keys(sendFails)) delete sendFails[k];
  registerFails = false;
  templatesFail = null;
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

describe("the template", () => {
  const otp = (over: Partial<MetaTemplate> = {}): MetaTemplate => ({ id: "1", name: "login_code_otp", language: "en_US", status: "APPROVED", category: "AUTHENTICATION", components: [{ type: "BUTTONS", buttons: [{ type: "URL", text: "Copy code", url: "https://www.whatsapp.com/otp/code/?otp_type=COPY_CODE&code=otp{{1}}" }] }], ...over });

  it("reads Meta's states and ignores events that change nothing", () => {
    expect(["APPROVED", "REINSTATED", "IN_APPEAL", "REJECTED", "PAUSED", "PENDING_DELETION", "FLAGGED", "", null].map(otpTemplateStatus)).toEqual(["APPROVED", "APPROVED", "PENDING", "REJECTED", "PAUSED", "DISABLED", null, null, null]);
  });

  it("takes only an English Authentication template with one Copy code button and a name it knows", () => {
    expect(isOtpTemplate(otp())).toBe(true);
    expect(isOtpTemplate(otp({ components: [{ type: "BUTTONS", buttons: [{ type: "OTP", otp_type: "COPY_CODE", text: "Copy" } as never] }] }))).toBe(true);
    expect(isOtpTemplate(otp({ category: "UTILITY" }))).toBe(false);
    expect(isOtpTemplate(otp({ language: "hi" }))).toBe(false);
    expect(isOtpTemplate(otp({ components: [{ type: "BODY" }] }))).toBe(false);
    expect(pickOtpTemplate([otp({ name: "someone_elses" })])).toBeNull();
    expect(pickOtpTemplate([otp({ status: "REJECTED" })])).toBeNull();
    const [pending, approved] = [otp({ id: "p", name: "login_code_otp_2", status: "PENDING" }), otp({ id: "a", name: "asr_login_otp" })];
    expect(pickOtpTemplate([pending, approved])?.id).toBe("a");
    expect(pickOtpTemplate([pending])?.id).toBe("p");
    // Its own rejected one is still shown as rejected.
    expect(pickOtpTemplate([otp({ status: "REJECTED" })], { name: "login_code_otp", lang: "en_US" })?.status).toBe("REJECTED");
  });
});

describe("connecting with an agency's own Meta app", () => {
  it("checks the details with Meta, keeps the token encrypted and never returns it", async () => {
    await expect(connectOtpManually(db(u.ownerA), ag.a, { wabaId: "700100100", phoneNumberId: "300200200", accessToken: TOKEN.agencyA }, { fetch: meta })).rejects.toThrow("isn't on this WhatsApp Business Account");
    await expect(connectOtpManually(db(u.ownerA), ag.a, { wabaId: "x", phoneNumberId: "300100100", accessToken: TOKEN.agencyA }, { fetch: meta })).rejects.toThrow();
    expect(await connectA()).toEqual({ address: "+91 90000 11111", registered: true, pendingReason: null, templateStatus: null });
    const view = await settings(u.ownerA, ag.a);
    expect(view.sender).toMatchObject({ source: "own", mode: "manual", status: "connected", address: "+91 90000 11111", templateStatus: null, ready: false });
    expect(JSON.stringify(view)).not.toMatch(/EAA|encrypted|v1\./);
    const [row] = await t.admin.select().from(agencyOtpSenders);
    expect(row!.encryptedSecret).toMatch(/^v1\./);
    expect(row!.encryptedSecret).not.toContain(TOKEN.agencyA);
  });

  it("refuses numbers that aren't on the Cloud API or are in the WhatsApp Business app", async () => {
    numbers["300100100"]!.platform = "NOT_APPLICABLE";
    await expect(connectA()).rejects.toThrow("isn't registered on the WhatsApp Cloud API");
    delete numbers["300100100"]!.platform;
    numbers["300100100"]!.biz = true;
    await expect(connectA()).rejects.toThrow("WhatsApp Business app");
    delete numbers["300100100"]!.biz;
    expect((await settings(u.ownerA, ag.a)).sender).toBeNull();
  });

  it("only the agency's owners and admins can connect, submit, test or remove; nothing is asked of Meta for others", async () => {
    await connectA();
    calls.length = 0;
    const refused = "Only agency owners and admins";
    await expect(connectOtpManually(db(u.ownerB), ag.a, { wabaId: "700200200", phoneNumberId: "300200200", accessToken: TOKEN.agencyB }, { fetch: meta })).rejects.toThrow(refused);
    await expect(submitAgencyOtpTemplate(db(u.ownerB), ag.a, { fetch: meta })).rejects.toThrow(refused);
    await expect(refreshAgencyOtp(db(u.ownerB), ag.a, { fetch: meta })).rejects.toThrow(refused);
    await expect(sendAgencyOtpTest(db(u.ownerB), ag.a, TO, "IN", { fetch: meta })).rejects.toThrow(refused);
    await expect(removeAgencyOtpSender(db(u.ownerB), ag.a, { fetch: meta })).rejects.toThrow(refused);
    expect(calls).toEqual([]);
    expect((await settings(u.ownerA, ag.a)).sender).not.toBeNull();
  });
});

describe("the code template's submission and status", () => {
  it("submits Meta's Authentication template once, then follows its review", async () => {
    await connectA();
    expect(await submitAgencyOtpTemplate(db(u.ownerA), ag.a, { fetch: meta })).toEqual({ status: "PENDING", submitted: true });
    const post = calls.find((c) => c.method === "POST" && c.path === "700100100/message_templates")!;
    expect(post).toMatchObject({ token: TOKEN.agencyA, body: { name: "login_code_otp", language: "en_US", category: "AUTHENTICATION", components: [{ type: "BODY", add_security_recommendation: true }, { type: "FOOTER", code_expiration_minutes: 10 }, { type: "BUTTONS", buttons: [{ type: "OTP", otp_type: "COPY_CODE", text: "Copy code" }] }] } });
    expect(await submitAgencyOtpTemplate(db(u.ownerA), ag.a, { fetch: meta })).toEqual({ status: "PENDING", submitted: false });
    expect((await settings(u.ownerA, ag.a)).sender).toMatchObject({ templateStatus: "PENDING", ready: false });

    approve("700100100");
    expect(await refreshAgencyOtp(db(u.ownerA), ag.a, { fetch: meta })).toMatchObject({ registered: true, templateStatus: "APPROVED" });
    expect((await settings(u.ownerA, ag.a)).sender).toMatchObject({ templateStatus: "APPROVED", ready: true });
  });

  it("after a rejection, submits under the next free name", async () => {
    await connectA();
    await submitAgencyOtpTemplate(db(u.ownerA), ag.a, { fetch: meta });
    templates["700100100"]![0]!.status = "REJECTED";
    templates["700100100"]![0]!.rejected_reason = "INVALID_FORMAT";
    await refreshAgencyOtp(db(u.ownerA), ag.a, { fetch: meta });
    expect((await settings(u.ownerA, ag.a)).sender).toMatchObject({ templateStatus: "REJECTED", templateReason: "INVALID_FORMAT", ready: false });
    taken.add("login_code_otp_2"); // being deleted at Meta, so not in the list
    expect(await submitAgencyOtpTemplate(db(u.ownerA), ag.a, { fetch: meta })).toEqual({ status: "PENDING", submitted: true });
    expect((await settings(u.ownerA, ag.a)).sender).toMatchObject({ templateName: "login_code_otp_3", templateStatus: "PENDING", templateReason: null });
  });

  it("takes an approved template that's already on the account right after connecting", async () => {
    templates["700100100"] = [{ id: "9", name: "asr_login_otp", language: "en_US", status: "APPROVED", category: "AUTHENTICATION", components: [{ type: "BUTTONS", buttons: [{ type: "URL", text: "Copy code", url: "https://www.whatsapp.com/otp/code/?otp_type=COPY_CODE&code=otp{{1}}" }] }] }];
    expect((await connectA()).templateStatus).toBe("APPROVED");
    expect((await settings(u.ownerA, ag.a)).sender?.ready).toBe(true);
  });

  it("the jobs tick follows the review, keeps an error it meets and asks again later", async () => {
    await connectA();
    await submitAgencyOtpTemplate(db(u.ownerA), ag.a, { fetch: meta });
    expect(await runAgencyOtpChecks(service, { fetch: meta })).toEqual({ checked: 0, failed: 0 });
    const due = () => t.admin.update(agencyOtpSenders).set({ nextCheckAt: new Date(Date.now() - 1000) });
    await due();
    templatesFail = `Error validating access token ${TOKEN.agencyA}`;
    expect(await runAgencyOtpChecks(service, { fetch: meta })).toEqual({ checked: 1, failed: 1 });
    const { sender } = await settings(u.ownerA, ag.a);
    expect(sender?.lastError).toBe("Error validating access token [token]");
    templatesFail = null;
    approve("700100100");
    await due();
    expect(await runAgencyOtpChecks(service, { fetch: meta })).toEqual({ checked: 1, failed: 0 });
    expect((await settings(u.ownerA, ag.a)).sender).toMatchObject({ templateStatus: "APPROVED", ready: true, lastError: null });
  });
});

describe("which number a code goes from", () => {
  const run = service;
  it("the agency's own in its portals and for its people; the platform's for every other agency", async () => {
    await readyA();
    for (const subAccountId of [sub.a1, sub.a2]) expect(await sendRoutedOtp(run, { subAccountId }, TO, "012345", { env: platformEnv, fetch: meta })).toEqual({ via: "agency", messageId: "wamid.300100100" });
    expect(await sendRoutedOtp(run, { agencyId: ag.a, userId: u.ownerA }, TO, "012345", { env: platformEnv, fetch: meta })).toMatchObject({ via: "agency" });
    expect(sent()).toHaveLength(3);
    for (const c of sent()) expect(c).toMatchObject({ path: "300100100/messages", token: TOKEN.agencyA, body: { to: "919812345678", template: { name: "login_code_otp", language: { code: "en_US" }, components: [{ type: "body", parameters: [{ text: "012345" }] }, { type: "button", sub_type: "url", parameters: [{ text: "012345" }] }] } } });

    calls.length = 0;
    expect(await sendRoutedOtp(run, { subAccountId: sub.b1 }, TO, "012345", { env: platformEnv, fetch: meta })).toEqual({ via: "platform", messageId: "wamid.300900900" });
    expect(await sendRoutedOtp(run, { agencyId: ag.b, userId: u.ownerB }, TO, "012345", { env: platformEnv, fetch: meta })).toMatchObject({ via: "platform" });
    expect(await sendRoutedOtp(run, null, TO, "012345", { env: platformEnv, fetch: meta })).toMatchObject({ via: "platform" });
    // Another agency's person on agency A's address: never from A's number.
    expect(await sendRoutedOtp(run, { agencyId: ag.a, userId: u.ownerB }, TO, "012345", { env: platformEnv, fetch: meta })).toMatchObject({ via: "platform" });
    expect(await sendRoutedOtp(run, { agencyId: ag.a, userId: null }, TO, "012345", { env: platformEnv, fetch: meta })).toMatchObject({ via: "platform" });
    for (const c of sent()) expect(c).toMatchObject({ path: "300900900/messages", token: TOKEN.platform, body: { template: { name: "asr_login_otp" } } });
  });

  it("the platform's until the template is approved, and again when it's paused", async () => {
    await connectA();
    const via = async () => (await sendRoutedOtp(run, { subAccountId: sub.a1 }, TO, "111111", { env: platformEnv, fetch: meta })).via;
    expect(await via()).toBe("platform"); // not submitted
    await submitAgencyOtpTemplate(db(u.ownerA), ag.a, { fetch: meta });
    expect(await via()).toBe("platform"); // in review
    for (const [status, from] of [["APPROVED", "agency"], ["PAUSED", "platform"], ["REJECTED", "platform"], ["APPROVED", "agency"]] as const) {
      approve("700100100", status);
      await refreshAgencyOtp(db(u.ownerA), ag.a, { fetch: meta });
      expect(await via()).toBe(from);
    }
  });

  it("falls back when the agency's send fails, shows why, and clears it once a send works; no token or code in the logs", async () => {
    await readyA();
    sendFails["300100100"] = `(#131042) Payment issue ${TOKEN.agencyA}`;
    expect(await sendRoutedOtp(run, { subAccountId: sub.a1 }, TO, "246810", { env: platformEnv, fetch: meta })).toMatchObject({ via: "platform" });
    expect((await settings(u.ownerA, ag.a)).sender?.lastError).toBe("(#131042) Payment issue [token]");
    // With no platform number either, the person is told it couldn't be sent.
    await expect(sendRoutedOtp(run, { subAccountId: sub.a1 }, TO, "246810", { env: {}, fetch: meta })).rejects.toThrow("Payment issue");
    delete sendFails["300100100"];
    expect(await sendRoutedOtp(run, { subAccountId: sub.a1 }, TO, "246810", { env: platformEnv, fetch: meta })).toMatchObject({ via: "agency" });
    expect((await settings(u.ownerA, ag.a)).sender?.lastError).toBeNull();
    const logs = JSON.stringify([vi.mocked(console.info).mock.calls, vi.mocked(console.error).mock.calls]);
    expect(logs).toContain("wamid.300100100");
    expect(logs).not.toMatch(/EAA|246810|9812345678/);
  });

  it("offers WhatsApp codes where a number can send them", async () => {
    expect(await whatsAppOtpAvailable(run, { subAccountId: sub.a1 }, {})).toBe(false);
    expect(await whatsAppOtpAvailable(run, null, platformEnv)).toBe(true);
    await readyA();
    expect(await whatsAppOtpAvailable(run, { subAccountId: sub.a1 }, {})).toBe(true);
    expect(await whatsAppOtpAvailable(run, { agencyId: ag.a }, {})).toBe(true);
    expect(await whatsAppOtpAvailable(run, { subAccountId: sub.b1 }, {})).toBe(false);
    expect(await whatsAppOtpAvailable(run, { agencyId: ag.b }, {})).toBe(false);
    expect(await whatsAppOtpAvailable(run, null, {})).toBe(false);
  });
});

describe("a client account's number, testing and going back", () => {
  it("picks one of the agency's own accounts' numbers; the code goes out with that channel's token", async () => {
    await as(u.ownerA, (tx) => connectWhatsAppChannel(tx, { agencyId: ag.a, subAccountId: sub.a1, userId: u.ownerA }, { phoneNumberId: "300500500", wabaId: "700500500", accessToken: TOKEN.client, appSecret: "client_secret_00001" }, meta));
    const { channels } = await settings(u.ownerA, ag.a);
    expect(channels).toEqual([{ id: expect.any(String), subAccountId: sub.a1, accountName: "Smile Dental", address: "+91 90000 55555", verifiedName: null, usable: true, reason: null }]);
    await expect(pickOtpChannel(db(u.ownerA), ag.a, platformEnv.OTP_WHATSAPP_CHANNEL_ID!, { fetch: meta })).rejects.toThrow("Pick one of your client accounts");
    await expect(pickOtpChannel(db(u.ownerB), ag.b, channels[0]!.id, { fetch: meta })).rejects.toThrow("Pick one of your client accounts");
    expect(await pickOtpChannel(db(u.ownerA), ag.a, channels[0]!.id, { fetch: meta })).toMatchObject({ address: "+91 90000 55555", registered: true });
    expect((await settings(u.ownerA, ag.a)).sender).toMatchObject({ source: "channel", accountName: "Smile Dental", status: "connected" });

    await submitAgencyOtpTemplate(db(u.ownerA), ag.a, { fetch: meta });
    // Its own Meta app's webhook (signed with the client's secret) can approve its template, and logs deliveries.
    const hook = (value: object, field: string, secret: string) => {
      const body = JSON.stringify({ entry: [{ id: "700500500", changes: [{ field, value }] }] });
      return service((tx) => handleWhatsAppWebhook(tx, channels[0]!.id, body, `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`));
    };
    const approved = { event: "APPROVED", message_template_id: "t-login_code_otp", message_template_name: "login_code_otp", message_template_language: "en_US", reason: "NONE" };
    expect(await hook(approved, "message_template_status_update", "wrong")).toBe(false);
    expect((await settings(u.ownerA, ag.a)).sender?.ready).toBe(false);
    expect(await hook(approved, "message_template_status_update", "client_secret_00001")).toBe(true);
    expect((await settings(u.ownerA, ag.a)).sender?.ready).toBe(true);
    await sendRoutedOtp(service, { subAccountId: sub.a2 }, TO, "135790", { env: platformEnv, fetch: meta });
    expect(sent().at(-1)).toMatchObject({ path: "300500500/messages", token: TOKEN.client });
    vi.mocked(console.info).mockClear();
    vi.mocked(console.error).mockClear();
    await hook({ metadata: { phone_number_id: "300500500" }, statuses: [{ id: "wamid.x", status: "failed", recipient_id: "919812345678", errors: [{ code: 131026, title: "Undeliverable" }] }] }, "messages", "client_secret_00001");
    const logs = JSON.stringify([vi.mocked(console.info).mock.calls, vi.mocked(console.error).mock.calls, vi.mocked(console.warn).mock.calls]);
    expect(logs).toContain(ag.a);
    expect(logs).toContain("131026");

    // The client account disconnects its number: back to the platform's.
    await t.admin.delete(messagingChannels).where(eq(messagingChannels.subAccountId, sub.a1));
    expect((await settings(u.ownerA, ag.a)).sender).toBeNull();
    expect(await sendRoutedOtp(service, { subAccountId: sub.a2 }, TO, "135790", { env: platformEnv, fetch: meta })).toMatchObject({ via: "platform" });
  });

  it("sends a test only from the agency's number, once every 30 seconds", async () => {
    await connectA();
    await expect(sendAgencyOtpTest(db(u.ownerA), ag.a, "98123 45678", "IN", { fetch: meta })).rejects.toThrow("hasn't approved the code template");
    await submitAgencyOtpTemplate(db(u.ownerA), ag.a, { fetch: meta });
    approve("700100100");
    await refreshAgencyOtp(db(u.ownerA), ag.a, { fetch: meta });
    await expect(sendAgencyOtpTest(db(u.ownerA), ag.a, "12", "IN", { fetch: meta })).rejects.toThrow();
    expect(sent()).toEqual([]);
    expect(await sendAgencyOtpTest(db(u.ownerA), ag.a, "98123 45678", "IN", { fetch: meta })).toEqual({ to: TO });
    expect(sent()).toMatchObject([{ path: "300100100/messages", token: TOKEN.agencyA }]);
    await expect(sendAgencyOtpTest(db(u.ownerA), ag.a, "98123 45678", "IN", { fetch: meta })).rejects.toThrow("Please wait");
    await t.admin.execute(sql`update public.agency_otp_senders set last_test_at = null`);
    sendFails["300100100"] = "(#131030) Recipient not in allowed list";
    await expect(sendAgencyOtpTest(db(u.ownerA), ag.a, "98123 45678", "IN", { fetch: meta })).rejects.toThrow("Recipient not in allowed list");
    expect(sent().every((c) => c.path === "300100100/messages")).toBe(true);
  });

  it("disconnecting goes back to the platform's number", async () => {
    await readyA();
    await removeAgencyOtpSender(db(u.ownerA), ag.a, { fetch: meta, env: {} });
    expect((await settings(u.ownerA, ag.a)).sender).toBeNull();
    expect(await sendRoutedOtp(service, { subAccountId: sub.a1 }, TO, "111111", { env: platformEnv, fetch: meta })).toMatchObject({ via: "platform" });
    expect(calls.some((c) => c.method === "DELETE")).toBe(false); // the agency's own Meta app isn't ours to change
  });
});

describe("connecting with Facebook", () => {
  const input = { code: "fb-one-time-code-1", wabaId: "700200200", phoneNumberId: "300200200" };
  const connect = (over: object = {}, user = u.ownerA, agency = ag.a) => connectOtpEmbedded(db(user), agency, { ...input, ...over }, { fetch: meta, env: ES });

  it("needs Embedded Signup on and a number that isn't in the WhatsApp Business app", async () => {
    await expect(connectOtpEmbedded(db(u.ownerA), ag.a, input, { fetch: meta, env: {} })).rejects.toThrow("isn't switched on");
    await expect(connect({ coexistence: true })).rejects.toThrow("WhatsApp Business app");
    expect(calls).toEqual([]);
  });

  it("subscribes ASR's app, registers the number, and its signed webhook approves the template and names the agency in the log", async () => {
    expect(await connect()).toEqual({ address: "+91 90000 22222", registered: true, pendingReason: null, templateStatus: null });
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(expect.arrayContaining(["POST 700200200/subscribed_apps", "POST 300200200/register"]));
    expect((await settings(u.ownerA, ag.a)).sender).toMatchObject({ source: "own", mode: "embedded", status: "connected" });
    await submitAgencyOtpTemplate(db(u.ownerA), ag.a, { fetch: meta });

    const hook = (field: string, value: object, secret = APP_SECRET) => {
      const body = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "700200200", changes: [{ field, value }] }] });
      return service((tx) => handleWhatsAppAppWebhook(tx, body, `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`, ES));
    };
    const approved = { event: "APPROVED", message_template_id: "t-login_code_otp", message_template_name: "login_code_otp", message_template_language: "en_US" };
    await hook("message_template_status_update", approved, "wrong");
    expect((await settings(u.ownerA, ag.a)).sender?.ready).toBe(false);
    await hook("message_template_status_update", approved);
    expect((await settings(u.ownerA, ag.a)).sender?.ready).toBe(true);
    vi.mocked(console.info).mockClear();
    vi.mocked(console.error).mockClear();
    await hook("messages", { metadata: { phone_number_id: "300200200" }, statuses: [{ id: "wamid.1", status: "delivered", recipient_id: "919812345678" }] });
    expect(JSON.stringify([vi.mocked(console.info).mock.calls, vi.mocked(console.error).mock.calls])).toContain(ag.a);
    // Disconnecting stops ASR's app receiving that account's webhooks.
    await removeAgencyOtpSender(db(u.ownerA), ag.a, { fetch: meta, env: ES });
    expect(calls.at(-1)).toMatchObject({ method: "DELETE", path: "700200200/subscribed_apps", token: TOKEN.biz });
  });

  it("a registration that fails stays pending, sends nothing, and Refresh status finishes it", async () => {
    registerFails = true;
    const r = await connect();
    expect(r.registered).toBe(false);
    expect(r.pendingReason).toBeTruthy();
    expect((await settings(u.ownerA, ag.a)).sender).toMatchObject({ status: "pending", ready: false });
    const [row] = await t.admin.select().from(agencyOtpSenders);
    expect(row!.nextCheckAt!.getTime()).toBeGreaterThan(Date.now());
    registerFails = false;
    expect(await refreshAgencyOtp(db(u.ownerA), ag.a, { fetch: meta })).toMatchObject({ registered: true, reason: null });
    expect((await settings(u.ownerA, ag.a)).sender?.status).toBe("connected");
  });

  it("one number, one place: refused when another agency or a client account already has it", async () => {
    await connect();
    await expect(connect({}, u.ownerB, ag.b)).rejects.toThrow("already connected to another account here");
    await completeEmbeddedSignup(db(u.ownerA), { agencyId: ag.a, subAccountId: sub.a2, userId: u.ownerA }, { code: "fb-one-time-code-2", wabaId: "700600600", phoneNumberId: "300600600" }, { fetch: meta, env: ES });
    await expect(connect({ wabaId: "700600600", phoneNumberId: "300600600" })).rejects.toThrow("Pick it from the list instead");
    await expect(connect({ wabaId: "700600600", phoneNumberId: "300600600" }, u.ownerB, ag.b)).rejects.toThrow("already connected to another account here");
    await t.admin.delete(messagingChannels).where(eq(messagingChannels.subAccountId, sub.a2));
  });
});
