import { randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Member portal sign-in with a 6-digit code (docs/COURSES.md "Signing in"), the server actions with the database, request
// and email replaced: the same answer whoever's email it is, the session cookie on the app's address, a named address and
// a portal domain, and where a member lands.
vi.mock("server-only", () => ({}));
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
const SUB = "11111111-2222-4333-8444-555555555555";
const PORTAL = "22222222-2222-4333-8444-555555555555";
const MEMBER = "33333333-2222-4333-8444-555555555555";
type Cookie = { name: string; value?: string; path?: string; httpOnly?: boolean; secure?: boolean; sameSite?: string; maxAge?: number };
const set: Cookie[] = [];
const removed: Cookie[] = [];
const later: (() => Promise<void>)[] = [];
const sends: unknown[] = [];
const whatsapps: unknown[] = [];
const asked: unknown[] = [];
const state = { headers: {} as Record<string, string>, issued: {} as Record<string, unknown>, verified: {} as Record<string, unknown>, automations: true, whatsapp: true, ownNumber: false };

vi.mock("next/navigation", () => ({ redirect: () => undefined, unstable_rethrow: () => undefined, notFound: () => undefined }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/server", async (real) => ({ ...(await real<typeof import("next/server")>()), after: (fn: () => Promise<void>) => void later.push(fn) }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(state.headers),
  cookies: async () => ({
    get: () => undefined,
    set: (name: string, value: string, o: Omit<Cookie, "name">) => void set.push({ name, value, ...o }),
    delete: (c: Cookie) => void removed.push(c),
  }),
}));
vi.mock("@/lib/session", () => ({ asUser: async () => null }));
vi.mock("@/lib/app-domain", () => ({ appDomainBrand: async () => null }));
vi.mock("@/lib/team-portal", () => ({ appUserId: async () => null }));
vi.mock("@asr/db", async (real) => ({ ...(await real<typeof import("@asr/db")>()), getDatabase: () => ({}), withService: async (_db: unknown, fn: (tx: unknown) => unknown) => fn({ execute: async () => [] }) }));
vi.mock("@asr/core", async (real) => ({
  ...(await real<typeof import("@asr/core")>()),
  issuePortalCode: async (_tx: unknown, scope: unknown, input: unknown) => (asked.push([scope, input]), state.issued),
  checkPortalCode: async (_tx: unknown, scope: unknown, input: unknown) => (asked.push([scope, input]), state.verified),
  sendRoutedOtp: async (_run: unknown, route: unknown, to: string, code: string) => {
    if (!state.whatsapp) throw new Error("template not approved");
    whatsapps.push([route, to, code]);
    return { via: "agency", messageId: "wamid.1" };
  },
  // Whether this account's agency has a number of its own ready (the platform's is on when OTP_WHATSAPP_CHANNEL_ID is set).
  whatsAppOtpAvailable: async (_run: unknown, place: { subAccountId: string }) => !!process.env.OTP_WHATSAPP_CHANNEL_ID || (state.ownNumber && place.subAccountId === SUB),
  sendStudentCode: async (_tx: unknown, scope: unknown, input: unknown) => (sends.push([scope, input]), "sent"),
  studentSignedIn: async () => {
    if (!state.automations) throw new Error("automations down");
  },
}));

const { verifyStudentToken } = await import("@asr/core");
const { sendPortalCodeAction, sendPortalWhatsAppCodeAction, verifyPortalCodeAction } = await import("../src/app/learn/[subAccountId]/actions");
const { LEARN_COOKIE, PORTAL_HEADER, PORTAL_ID_HEADER, PORTAL_SLUG_HEADER } = await import("../src/lib/edge-routes");

const onApp = { host: "app.test", "x-forwarded-proto": "https", [PORTAL_ID_HEADER]: PORTAL };
const onDomain = { host: "members.client.test", "x-forwarded-proto": "https", [PORTAL_ID_HEADER]: PORTAL, [PORTAL_HEADER]: PORTAL };

beforeEach(() => {
  for (const list of [set, removed, later, sends, whatsapps, asked]) list.length = 0;
  Object.assign(state, { headers: onApp, issued: { status: "sent", waitSeconds: 0, code: "048213" }, verified: { status: "ok", contactId: MEMBER, attemptsLeft: 0 }, automations: true, whatsapp: true, ownNumber: false });
  process.env.OTP_WHATSAPP_CHANNEL_ID = "4a4f7a3e-0000-4000-8000-000000000001";
});

describe("sendPortalCodeAction", () => {
  it("answers the same for a member and anyone else, and emails only after the reply", async () => {
    const member = await sendPortalCodeAction(SUB, { email: " Priya@Example.com " });
    expect(sends).toEqual([]);
    state.issued = { status: "sent", waitSeconds: 0, code: null };
    expect(await sendPortalCodeAction(SUB, { email: "priya@example.com" })).toEqual(member);
    expect(member).toEqual({ ok: true, data: { email: "priya@example.com" } });
    expect(later).toHaveLength(2);
    for (const fn of later) await fn();
    const scope = { subAccountId: SUB, portalId: PORTAL };
    expect(sends).toEqual([
      [scope, { email: "priya@example.com", code: "048213", origin: "https://app.test" }],
      [scope, { email: "priya@example.com", code: null, origin: "https://app.test" }],
    ]);
  });

  it("says how long to wait, and refuses what isn't an email", async () => {
    state.issued = { status: "cooldown", waitSeconds: 42, code: null };
    expect(await sendPortalCodeAction(SUB, { email: "priya@example.com" })).toEqual({ error: "Please wait 42 seconds before asking for another code." });
    expect(await sendPortalCodeAction(SUB, { email: "priya" })).toEqual({ error: "Enter a valid email address." });
    expect(await sendPortalCodeAction(SUB, undefined as never)).toEqual({ error: "Enter a valid email address." });
    expect(later).toEqual([]);
  });
});

describe("sendPortalWhatsAppCodeAction", () => {
  const scope = { subAccountId: SUB, portalId: PORTAL };

  it("answers the same for a member and anyone else, and messages only the member, after the reply", async () => {
    const member = await sendPortalWhatsAppCodeAction(SUB, { phone: "98765 43210", country: "IN" });
    expect(whatsapps).toEqual([]);
    state.issued = { status: "sent", waitSeconds: 0, code: null };
    expect(await sendPortalWhatsAppCodeAction(SUB, { phone: "+91 98765-43210" })).toEqual(member);
    expect(member).toEqual({ ok: true, data: { phone: "+919876543210" } });
    expect(asked).toEqual([[scope, { phone: "+919876543210", ip: null }], [scope, { phone: "+919876543210", ip: null }]]);
    expect(later).toHaveLength(2);
    for (const fn of later) await fn();
    expect(whatsapps).toEqual([[{ subAccountId: SUB }, "+919876543210", "048213"]]);
    expect(sends).toEqual([]);
  });

  it("doesn't tell when WhatsApp refused the message, says how long to wait, and refuses a bad number", async () => {
    state.whatsapp = false;
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await sendPortalWhatsAppCodeAction(SUB, { phone: "9876543210" })).toMatchObject({ ok: true });
    await later[0]!();
    expect(JSON.stringify(log.mock.calls)).toContain("template not approved");
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/048213|9876543210/);
    log.mockRestore();
    state.issued = { status: "rate_limited", waitSeconds: 600, code: null };
    expect(await sendPortalWhatsAppCodeAction(SUB, { phone: "9876543210" })).toEqual({ error: "Too many codes asked for. Try again in 10 minutes, or sign in another way." });
    expect(await sendPortalWhatsAppCodeAction(SUB, { phone: "12345" })).toEqual({ error: "Enter a 10-digit Indian mobile number (it starts with 6, 7, 8 or 9)." });
    expect(await sendPortalWhatsAppCodeAction(SUB, undefined as never)).toEqual({ error: "Enter your phone number." });
  });

  it("refuses both steps while WhatsApp sign-in is off", async () => {
    delete process.env.OTP_WHATSAPP_CHANNEL_ID;
    const off = { error: "Signing in with WhatsApp isn't available. Use your email instead." };
    expect(await sendPortalWhatsAppCodeAction(SUB, { phone: "9876543210" })).toEqual(off);
    expect(await verifyPortalCodeAction(SUB, { phone: "+919876543210", code: "048213" })).toEqual(off);
    expect(asked).toEqual([]);
    expect(set).toEqual([]);
  });

  it("with the platform's number off, works in the portals of an agency whose own number is ready, and only there", async () => {
    delete process.env.OTP_WHATSAPP_CHANNEL_ID;
    state.ownNumber = true;
    expect(await sendPortalWhatsAppCodeAction(SUB, { phone: "9876543210" })).toMatchObject({ ok: true });
    await later[0]!();
    expect(whatsapps).toEqual([[{ subAccountId: SUB }, "+919876543210", "048213"]]);
    expect(await verifyPortalCodeAction(SUB, { phone: "+919876543210", code: "048213" })).toMatchObject({ ok: true });
    expect(await sendPortalWhatsAppCodeAction(MEMBER, { phone: "9876543210" })).toMatchObject({ error: expect.stringContaining("isn't available") });
  });
});

describe("verifyPortalCodeAction", () => {
  const typed = { email: "priya@example.com", code: "048213" };

  it("opens this portal's session on the app's address, and goes to the share link they came with", async () => {
    expect(await verifyPortalCodeAction(SUB, { ...typed, next: "/c/abc" })).toEqual({ ok: true, data: { next: `/learn/${PORTAL}/c/abc` } });
    expect(set).toEqual([{ name: LEARN_COOKIE, value: expect.any(String), httpOnly: true, secure: true, sameSite: "lax", path: `/learn/${PORTAL}`, maxAge: 30 * 24 * 3600 }]);
    expect(verifyStudentToken(set[0]!.value, PORTAL)).toBe(MEMBER);
    expect(verifyStudentToken(set[0]!.value, SUB)).toBeNull();
    expect(removed).toHaveLength(2);
  });

  it("opens it for the whole domain on a portal domain, and at a named address for that address", async () => {
    state.headers = onDomain;
    expect(await verifyPortalCodeAction(SUB, typed)).toEqual({ ok: true, data: { next: "/" } });
    expect(set[0]).toMatchObject({ path: "/", secure: true });
    expect(await verifyPortalCodeAction(SUB, { ...typed, next: "/c/abc" })).toEqual({ ok: true, data: { next: "/c/abc" } });
    state.headers = { ...onApp, [PORTAL_SLUG_HEADER]: `${PORTAL} glow` };
    expect(await verifyPortalCodeAction(SUB, typed)).toEqual({ ok: true, data: { next: "/learn/glow" } });
    expect(set.at(-1)).toMatchObject({ path: "/learn/glow" });
  });

  it("opens the same session for a WhatsApp code, on a portal domain too", async () => {
    const byPhone = { phone: "+919876543210", code: "048 213" };
    expect(await verifyPortalCodeAction(SUB, { ...byPhone, next: "/c/abc" })).toEqual({ ok: true, data: { next: `/learn/${PORTAL}/c/abc` } });
    expect(asked).toEqual([[{ subAccountId: SUB, portalId: PORTAL }, { phone: "+919876543210", code: "048213" }]]);
    expect(verifyStudentToken(set[0]!.value, PORTAL)).toBe(MEMBER);
    state.headers = onDomain;
    expect(await verifyPortalCodeAction(SUB, { ...byPhone, next: "//evil.test" })).toEqual({ ok: true, data: { next: "/" } });
    expect(set.at(-1)).toMatchObject({ path: "/", secure: true });
  });

  it("never leaves the portal", async () => {
    state.headers = onDomain;
    for (const next of ["https://evil.test", "//evil.test", "/\\evil.test", "/access/x", "javascript:alert(1)"]) {
      expect(await verifyPortalCodeAction(SUB, { ...typed, next })).toEqual({ ok: true, data: { next: "/" } });
    }
  });

  it("opens nothing for a wrong, expired or malformed code", async () => {
    state.verified = { status: "wrong", contactId: null, attemptsLeft: 4 };
    expect(await verifyPortalCodeAction(SUB, typed)).toEqual({ error: "That code isn't right. 4 tries left." });
    state.verified = { status: "expired", contactId: null, attemptsLeft: 0 };
    expect(await verifyPortalCodeAction(SUB, typed)).toEqual({ error: "That code has expired. Ask for a new one." });
    expect(await verifyPortalCodeAction(SUB, { ...typed, code: "123" })).toEqual({ error: "Enter the 6-digit code." });
    expect(set).toEqual([]);
  });

  it("signs in even when the sign-in automations fail", async () => {
    state.automations = false;
    vi.spyOn(console, "error").mockImplementationOnce(() => undefined);
    expect(await verifyPortalCodeAction(SUB, typed)).toMatchObject({ ok: true });
    expect(set).toHaveLength(1);
  });
});
