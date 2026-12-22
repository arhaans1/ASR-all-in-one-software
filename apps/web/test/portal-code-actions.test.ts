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
const state = { headers: {} as Record<string, string>, issued: {} as Record<string, unknown>, verified: {} as Record<string, unknown>, automations: true };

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
vi.mock("@/lib/team-portal", () => ({ appUserId: async () => null }));
vi.mock("@asr/db", async (real) => ({ ...(await real<typeof import("@asr/db")>()), getDatabase: () => ({}), withService: async (_db: unknown, fn: (tx: unknown) => unknown) => fn({ execute: async () => [] }) }));
vi.mock("@asr/core", async (real) => ({
  ...(await real<typeof import("@asr/core")>()),
  issuePortalCode: async () => state.issued,
  checkPortalCode: async () => state.verified,
  sendStudentCode: async (_tx: unknown, scope: unknown, input: unknown) => (sends.push([scope, input]), "sent"),
  studentSignedIn: async () => {
    if (!state.automations) throw new Error("automations down");
  },
}));

const { verifyStudentToken } = await import("@asr/core");
const { sendPortalCodeAction, verifyPortalCodeAction } = await import("../src/app/learn/[subAccountId]/actions");
const { LEARN_COOKIE, PORTAL_HEADER, PORTAL_ID_HEADER, PORTAL_SLUG_HEADER } = await import("../src/lib/edge-routes");

const onApp = { host: "app.test", "x-forwarded-proto": "https", [PORTAL_ID_HEADER]: PORTAL };
const onDomain = { host: "members.client.test", "x-forwarded-proto": "https", [PORTAL_ID_HEADER]: PORTAL, [PORTAL_HEADER]: PORTAL };

beforeEach(() => {
  for (const list of [set, removed, later, sends]) list.length = 0;
  Object.assign(state, { headers: onApp, issued: { status: "sent", waitSeconds: 0, code: "048213" }, verified: { status: "ok", contactId: MEMBER, attemptsLeft: 0 }, automations: true });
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
