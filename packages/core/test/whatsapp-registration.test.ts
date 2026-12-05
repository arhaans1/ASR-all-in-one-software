import { withService, withUser, type UserTx } from "@asr/db";
import { createHmac, randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  completeEmbeddedSignup,
  createAgency,
  createSubAccount,
  decryptSecret,
  disconnectChannel,
  handleWhatsAppAppWebhook,
  listChannels,
  retrySubAccountRegistration,
  runWhatsAppRegistrations,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

// Fake values only: nothing here talks to Meta.
const env = { WHATSAPP_EMBEDDED_SIGNUP_ENABLED: "true", META_APP_ID: "111222333444", META_APP_SECRET: "asr_app_secret_test", META_ES_CONFIG_ID: "555666777888" };
const TOKEN = "EAAV".padEnd(60, "q");
const WABA = "810000000001";
const PHONE = "620000000001";

let t: TestDb;
let owner: string;
let agencyId: string;
let subA: string;
let subB: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const sign = (body: string) => `sha256=${createHmac("sha256", env.META_APP_SECRET).update(body).digest("hex")}`;

/** Meta as it answers for a virtual number whose display name is in review (switchable per test). */
const meta = {
  register: "invalid" as "invalid" | "ok" | "pin",
  subscribe: true,
  nameStatus: "PENDING_REVIEW",
  numbers: [] as { id: string; display_phone_number: string; platform_type: string }[],
  calls: [] as { method: string; path: string; body: unknown; auth: string | null }[],
};
const fakeMeta = (async (url: string, init?: RequestInit) => {
  const method = init?.method ?? "GET";
  const u = new URL(url);
  meta.calls.push({ method, path: u.pathname.replace(/^\/v[\d.]+/, ""), body: init?.body ? JSON.parse(String(init.body)) : null, auth: new Headers(init?.headers).get("authorization") });
  if (u.pathname.endsWith("/oauth/access_token")) return Response.json({ access_token: TOKEN });
  if (u.pathname.endsWith("/subscribed_apps")) {
    return meta.subscribe ? Response.json({ success: true }) : Response.json({ error: { message: "(#200) Permissions error", type: "OAuthException", code: 200, fbtrace_id: "TRACEsub" } }, { status: 403 });
  }
  if (u.pathname.endsWith("/phone_numbers")) return Response.json({ data: meta.numbers });
  if (u.pathname.endsWith("/register")) {
    if (meta.register === "ok") return Response.json({ success: true });
    if (meta.register === "pin") return Response.json({ error: { message: "Two step verification PIN Mismatch", type: "OAuthException", code: 133005, fbtrace_id: "TRACEpin" } }, { status: 400 });
    return Response.json(
      { error: { message: "(#100) Invalid parameter", type: "OAuthException", code: 100, error_subcode: 2388093, error_data: { messaging_product: "whatsapp", details: "Display name not approved" }, fbtrace_id: "TRACE100abc" } },
      { status: 400 },
    );
  }
  if (u.searchParams.get("fields")?.includes("display_phone_number")) {
    const id = u.pathname.split("/").pop();
    return Response.json({ id, display_phone_number: "+1 555 010 0001", verified_name: "ASR Media Pro", name_status: meta.nameStatus, platform_type: "NOT_APPLICABLE" });
  }
  return Response.json({ error: { message: "unexpected " + url } }, { status: 400 });
}) as unknown as typeof fetch;

const waChannel = async (sub = subA) => (await as(owner, (tx) => listChannels(tx, sub))).find((c) => c.kind === "whatsapp");
const secretOf = async (id: string) => {
  const [row] = await t.admin.execute<{ encrypted_secret: string }>(`select encrypted_secret from messaging_channels where id = '${id}'` as never);
  return { raw: row!.encrypted_secret, ...(JSON.parse(decryptSecret(row!.encrypted_secret)) as { accessToken: string; pin?: string }) };
};
const db = { asUser: <T,>(fn: (tx: UserTx) => Promise<T>) => as(owner, fn), service: <T,>(fn: (tx: UserTx) => Promise<T>) => server(fn) };
const connect = (sub: string, input: Record<string, unknown>) =>
  completeEmbeddedSignup(db, { agencyId, subAccountId: sub, userId: owner }, { code: "fb-one-time-code-xyz", wabaId: WABA, ...input }, { fetch: fakeMeta, env });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subA = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "ASR Media Pro" }));
  subB = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Other" }));
});
afterAll(async () => {
  await t?.cleanup();
});
beforeEach(() => {
  meta.calls.length = 0;
  meta.register = "invalid";
  meta.subscribe = true;
  meta.nameStatus = "PENDING_REVIEW";
  meta.numbers = [];
});

describe("WhatsApp Embedded Signup: numbers that can't be registered yet", () => {
  it("a virtual number whose display name is in review is saved as pending, with the token and Meta's full error", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const infos = vi.spyOn(console, "info").mockImplementation(() => {});
    const r = await connect(subA, { phoneNumberId: PHONE, session: { event: "FINISH", phone_number_id: PHONE, waba_id: WABA, business_id: "4400" } });
    expect(r).toMatchObject({ address: "+1 555 010 0001", registered: false, pendingReason: expect.stringContaining("display name is in Meta's review") });

    const wa = (await waChannel())!;
    expect(wa.settings).toMatchObject({
      mode: "embedded",
      wabaId: WABA,
      phoneNumberId: PHONE,
      subscribed: true,
      registration: "pending",
      registrationTries: 1,
      nameStatus: "PENDING_REVIEW",
      registrationNextAt: expect.any(String),
    });
    const detail = JSON.parse(String(wa.settings.registrationErrorDetail));
    expect(detail).toMatchObject({ status: 400, code: 100, subcode: 2388093, type: "OAuthException", fbtraceId: "TRACE100abc", message: "(#100) Invalid parameter" });
    expect(detail.errorData).toContain("Display name not approved");
    expect(String(wa.settings.signupSession)).toContain('"business_id":"4400"');

    // The token is kept (encrypted) with the PIN we set, so nothing has to be redone.
    const secret = await secretOf(wa.id);
    expect(secret.raw).not.toContain(TOKEN);
    expect(secret.accessToken).toBe(TOKEN);
    expect(secret.pin).toMatch(/^\d{6}$/);

    // The full Graph error and the popup's session info are logged, never the token.
    const logged = [...errors.mock.calls, ...infos.mock.calls].map((c) => c.join(" ")).join("\n");
    expect(logged).toContain("whatsapp embedded register failed");
    expect(logged).toContain("2388093");
    expect(logged).toContain("TRACE100abc");
    expect(logged).toContain('"event":"FINISH"');
    expect(logged).not.toContain(TOKEN);
    errors.mockRestore();
    infos.mockRestore();
  });

  it("Retry registration: still pending counts the tries; once Meta approves, the number is registered", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let r = await server((s) => retrySubAccountRegistration(s, subA, { fetch: fakeMeta }));
    expect(r.registered).toBe(false);
    let wa = (await waChannel())!;
    expect(wa.settings).toMatchObject({ registration: "pending", registrationTries: 2 });
    // The button subscribes ASR's app again even when saved as subscribed (the subscription may be gone on Meta's side).
    expect(meta.calls.some((c) => c.method === "POST" && c.path.endsWith("/subscribed_apps"))).toBe(true);

    // A wrong PIN: Meta says so, and the PIN typed in the button is saved for next time.
    meta.register = "pin";
    meta.nameStatus = "APPROVED";
    r = await server((s) => retrySubAccountRegistration(s, subA, { fetch: fakeMeta, pin: "246810" }));
    expect(r).toMatchObject({ registered: false, reason: expect.stringContaining("PIN Mismatch") });
    expect((await secretOf(wa.id)).pin).toBe("246810");

    meta.register = "ok";
    meta.calls.length = 0;
    r = await server((s) => retrySubAccountRegistration(s, subA, { fetch: fakeMeta }));
    expect(r).toEqual({ registered: true, reason: null });
    expect(meta.calls.find((c) => c.path.endsWith("/register"))!.body).toEqual({ messaging_product: "whatsapp", pin: "246810" });
    wa = (await waChannel())!;
    expect(wa.settings).toMatchObject({ registration: "done", registrationError: "", registrationNextAt: "", nameStatus: "APPROVED" });
    expect((await secretOf(wa.id)).accessToken).toBe(TOKEN);
    vi.restoreAllMocks();
  });

  it("without a phone number id (FINISH_ONLY_WABA), the number is looked up on the business account; the token survives a failed subscribe", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
    await as(owner, (tx) => disconnectChannel(tx, subA, "whatsapp"));
    meta.subscribe = false;
    meta.numbers = [
      { id: "620000000099", display_phone_number: "+1 555 010 0099", platform_type: "CLOUD_API" },
      { id: PHONE, display_phone_number: "+1 555 010 0001", platform_type: "NOT_APPLICABLE" },
    ];
    const r = await connect(subA, { phoneNumberId: null, session: { event: "FINISH_ONLY_WABA", waba_id: WABA } });
    expect(r.registered).toBe(false);
    expect(meta.calls.some((c) => c.path === `/${WABA}/phone_numbers`)).toBe(true);
    const wa = (await waChannel())!;
    expect(wa.settings).toMatchObject({ phoneNumberId: PHONE, subscribed: false, registration: "pending" });
    // The display name review is the reason shown; the failed subscribe is kept with Meta's full error and retried too.
    expect(String(wa.settings.registrationError)).toContain("display name is in Meta's review");
    expect(String(wa.settings.registrationErrorDetail)).toContain("(#200) Permissions error");
    expect((await secretOf(wa.id)).accessToken).toBe(TOKEN);

    // Another account can't take the same number, even when it's only found by the lookup.
    await expect(connect(subB, { phoneNumberId: "" })).rejects.toThrow("already connected to another account");
    expect(await waChannel(subB)).toBeUndefined();
    vi.restoreAllMocks();
  });

  it("Meta's display name webhook: approved finishes the registration, rejected is shown instead", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
    const hook = (decision: string) =>
      JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: WABA, changes: [{ field: "phone_number_name_update", value: { display_phone_number: "15550100001", decision, requested_verified_name: "ASR Media Pro", rejection_reason: decision === "REJECTED" ? "NAME_FORMAT_UNACCEPTABLE" : null } }] }] });

    let body = hook("REJECTED");
    expect(await server((s) => handleWhatsAppAppWebhook(s, body, sign(body), env, fakeMeta))).toBe(true);
    expect(meta.calls).toHaveLength(0);
    let wa = (await waChannel())!;
    expect(wa.settings).toMatchObject({ registration: "pending", nameStatus: "DECLINED", registrationNextAt: "" });
    expect(String(wa.settings.registrationError)).toMatch(/rejected the display name “ASR Media Pro” \(NAME_FORMAT_UNACCEPTABLE\)/);

    // A bad signature does nothing.
    body = hook("APPROVED");
    expect(await server((s) => handleWhatsAppAppWebhook(s, body, sign("other"), env, fakeMeta))).toBe(false);
    expect(meta.calls).toHaveLength(0);

    meta.register = "ok";
    meta.subscribe = true;
    meta.nameStatus = "APPROVED";
    expect(await server((s) => handleWhatsAppAppWebhook(s, body, sign(body), env, fakeMeta))).toBe(true);
    expect(meta.calls.map((c) => `${c.method} ${c.path}`)).toEqual([`POST /${WABA}/subscribed_apps`, `GET /${PHONE}`, `POST /${PHONE}/register`]);
    wa = (await waChannel())!;
    expect(wa.settings).toMatchObject({ registration: "done", subscribed: true });

    // Registered numbers ignore later account updates.
    meta.calls.length = 0;
    const later = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: WABA, changes: [{ field: "account_update", value: { event: "VERIFIED_ACCOUNT" } }] }] });
    expect(await server((s) => handleWhatsAppAppWebhook(s, later, sign(later), env, fakeMeta))).toBe(true);
    expect(meta.calls).toHaveLength(0);
    vi.restoreAllMocks();
  });

  it("the jobs tick retries pending numbers when they're due, with back-off", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
    await as(owner, (tx) => disconnectChannel(tx, subA, "whatsapp"));
    await connect(subA, { phoneNumberId: PHONE });
    const run = <T>(fn: (tx: UserTx) => Promise<T>) => server(fn);

    // Not due yet (first retry after 15 minutes): nothing is tried.
    meta.calls.length = 0;
    expect(await runWhatsAppRegistrations(run, { fetch: fakeMeta })).toEqual({ tried: 0, registered: 0 });
    expect(meta.calls).toHaveLength(0);

    const wa = (await waChannel())!;
    await t.admin.execute(`update messaging_channels set settings = settings || '{"registrationNextAt":"2000-01-01T00:00:00Z"}' where id = '${wa.id}'` as never);
    expect(await runWhatsAppRegistrations(run, { fetch: fakeMeta })).toEqual({ tried: 1, registered: 0 });
    const after = (await waChannel())!;
    expect(after.settings.registrationTries).toBe(2);
    const next = new Date(String(after.settings.registrationNextAt)).getTime() - Date.now();
    expect(next).toBeGreaterThan(50 * 60_000); // second retry: an hour later
    expect(next).toBeLessThan(61 * 60_000);

    await t.admin.execute(`update messaging_channels set settings = settings || '{"registrationNextAt":"2000-01-01T00:00:00Z"}' where id = '${wa.id}'` as never);
    meta.register = "ok";
    meta.nameStatus = "APPROVED";
    expect(await runWhatsAppRegistrations(run, { fetch: fakeMeta })).toEqual({ tried: 1, registered: 1 });
    expect((await waChannel())!.settings).toMatchObject({ registration: "done" });
    vi.restoreAllMocks();
  });

  it("people can't call the registration helpers, and a failed code swap saves nothing", async () => {
    await expect(as(owner, (tx) => tx.execute(`select app.whatsapp_set_registration(gen_random_uuid(), '{}'::jsonb, null, null)` as never))).rejects.toThrow();
    await expect(as(owner, (tx) => tx.execute(`select * from app.whatsapp_registrations_due(5)` as never))).rejects.toThrow();

    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
    const failing = (async (url: string) =>
      new URL(url).pathname.endsWith("/oauth/access_token")
        ? Response.json({ error: { message: "This authorization code has been used.", code: 100, error_subcode: 36009, fbtrace_id: "TRACEcode" } }, { status: 400 })
        : fakeMeta(url)) as unknown as typeof fetch;
    await expect(
      completeEmbeddedSignup(db, { agencyId, subAccountId: subB, userId: owner }, { code: "fb-one-time-code-used", wabaId: WABA, phoneNumberId: "620000000555" }, { fetch: failing, env }),
    ).rejects.toThrow("Meta didn't accept the sign-in: This authorization code has been used. (subcode 36009)");
    expect(await waChannel(subB)).toBeUndefined();
    vi.restoreAllMocks();
  });

  it("the channel is committed as soon as Meta gives the token, even if the rest of the request dies", async () => {
    const infos = vi.spyOn(console, "info").mockImplementation(() => {});
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    let serviceCalls = 0;
    const dying = {
      asUser: db.asUser,
      service: <T,>(fn: (tx: UserTx) => Promise<T>) => (++serviceCalls === 1 ? server(fn) : Promise.reject(new Error("function cut off"))),
    };
    const r = await completeEmbeddedSignup(dying, { agencyId, subAccountId: subB, userId: owner }, { code: "fb-one-time-code-cut", wabaId: WABA, phoneNumberId: "620000000777" }, { fetch: fakeMeta, env });
    expect(r).toMatchObject({ registered: false, pendingReason: expect.stringContaining("saved") });

    const wa = (await waChannel(subB))!;
    expect(wa.settings).toMatchObject({ mode: "embedded", wabaId: WABA, phoneNumberId: "620000000777", registration: "pending", registrationTries: 0, subscribed: false });
    expect(new Date(String(wa.settings.registrationNextAt)).getTime() - Date.now()).toBeLessThan(3 * 60_000);
    expect((await secretOf(wa.id)).accessToken).toBe(TOKEN);

    // One log line per step, never the token.
    const lines = [...infos.mock.calls, ...errors.mock.calls].map((c) => c.join(" "));
    for (const step of ["number_check", "code_exchange", "save_pending"]) expect(lines.some((l) => l.includes("whatsapp embedded step") && l.includes(`"step":"${step}","ok":true`))).toBe(true);
    expect(lines.some((l) => l.includes(`"step":"finish","ok":false`) && l.includes("function cut off"))).toBe(true);
    expect(lines.join("\n")).not.toContain(TOKEN);

    // The jobs tick finishes it once it's due.
    await t.admin.execute(`update messaging_channels set settings = settings || '{"registrationNextAt":"2000-01-01T00:00:00Z"}' where id = '${wa.id}'` as never);
    meta.register = "ok";
    meta.nameStatus = "APPROVED";
    expect((await runWhatsAppRegistrations(server, { fetch: fakeMeta })).registered).toBeGreaterThanOrEqual(1);
    expect((await waChannel(subB))!.settings).toMatchObject({ registration: "done", subscribed: true });
    vi.restoreAllMocks();
  });
});
