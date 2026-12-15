import { withService, withUser, type UserTx } from "@asr/db";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createCourse,
  createSubAccount,
  enrollByEmail,
  googleVerifiedEmail,
  signStudentGoogleState,
  studentGoogleAuthUrl,
  studentGoogleFinish,
  updateCourse,
  verifyStudentGoogleState,
  verifyStudentToken,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
process.env.GOOGLE_OAUTH_CLIENT_ID = "client-123.apps.googleusercontent.com";
process.env.GOOGLE_OAUTH_CLIENT_SECRET = "secret";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Academy" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("student sign-in with Google", () => {
  it("signs the state (portal + return address) and refuses tampered, expired or odd states", () => {
    const s = signStudentGoogleState(subAccountId, "https://learn.smile.in");
    expect(verifyStudentGoogleState(s)).toEqual({ subAccountId, portalId: subAccountId, returnOrigin: "https://learn.smile.in", next: null });
    // Another portal of the account (docs/MULTI-PORTAL.md): the state carries it, and a bad one is refused.
    const vip = "7f6c1a2e-3b4d-4c5e-8f90-a1b2c3d4e5f6";
    expect(verifyStudentGoogleState(signStudentGoogleState(subAccountId, "https://vip.smile.in", Date.now(), null, vip))).toMatchObject({ subAccountId, portalId: vip });
    const [body, sig] = s.split(".");
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body!, "base64url").toString()), o: "https://evil.example" })).toString("base64url");
    expect(verifyStudentGoogleState(`${forged}.${sig}`)).toBeNull();
    expect(verifyStudentGoogleState(s, Date.now() + 11 * 60_000)).toBeNull();
    expect(verifyStudentGoogleState(signStudentGoogleState(subAccountId, "https://x.com/path?q"))).toBeNull();
    expect(verifyStudentGoogleState(null)).toBeNull();

    const url = new URL(studentGoogleAuthUrl(subAccountId, "https://learn.smile.in", "https://crm.example.test"));
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ client_id: "client-123.apps.googleusercontent.com", redirect_uri: "https://crm.example.test/api/learn-oauth/google/callback", scope: "openid email", response_type: "code" });
    expect(verifyStudentGoogleState(url.searchParams.get("state"))).toEqual({ subAccountId, portalId: subAccountId, returnOrigin: "https://learn.smile.in", next: null });
    // A share link opened signed out rides along (docs/COURSES.md "Share links"); anything outside the portal is dropped.
    const shared = new URL(studentGoogleAuthUrl(subAccountId, "https://learn.smile.in", "https://crm.example.test", "/c/abc?l=1"));
    expect(verifyStudentGoogleState(shared.searchParams.get("state"))?.next).toBe("/c/abc?l=1");
    expect(verifyStudentGoogleState(signStudentGoogleState(subAccountId, "https://learn.smile.in", Date.now(), "//evil.example"))?.next).toBeNull();
  });

  it("gets the verified email from Google; unverified emails don't count", async () => {
    const calls: string[] = [];
    const google = (verified: boolean) =>
      (async (u: string, init?: RequestInit) => {
        calls.push(`${u} ${String(init?.body ?? "")}`);
        if (u.startsWith("https://oauth2.googleapis.com/token")) return Response.json({ access_token: "at" });
        return Response.json({ email: "Priya@Example.com", email_verified: verified });
      }) as unknown as typeof fetch;
    expect(await googleVerifiedEmail("code-1", "https://crm.example.test", google(true))).toBe("priya@example.com");
    expect(calls[0]).toContain("redirect_uri=https%3A%2F%2Fcrm.example.test%2Fapi%2Flearn-oauth%2Fgoogle%2Fcallback");
    expect(calls[0]).toContain("grant_type=authorization_code");
    expect(await googleVerifiedEmail("code-2", "https://crm.example.test", google(false))).toBeNull();
    const failing = (async () => Response.json({ error: "invalid_grant" }, { status: 400 })) as unknown as typeof fetch;
    await expect(googleVerifiedEmail("bad", "https://crm.example.test", failing)).rejects.toThrow("token exchange failed");
  });

  it("lets enrolled students in (a 5-minute link on the portal's own address) and turns others away", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const courseId = await as(owner, (tx) => createCourse(tx, scope, "Smile basics"));
    const contactId = await as(owner, (tx) => enrollByEmail(tx, scope, courseId, { email: "priya@example.com", name: "Priya" }));
    // Not published yet: no access.
    expect(await run((tx) => studentGoogleFinish(tx, subAccountId, "https://learn.smile.in", "priya@example.com"))).toBe(
      `https://learn.smile.in/learn/${subAccountId}?google=noaccess&email=priya%40example.com`,
    );
    await as(owner, (tx) => updateCourse(tx, subAccountId, courseId, { title: "Smile basics", description: "", coverImageUrl: "", status: "published" }));
    const link = await run((tx) => studentGoogleFinish(tx, subAccountId, "https://learn.smile.in", "priya@example.com"));
    const m = link.match(new RegExp(`^https://learn\\.smile\\.in/learn/${subAccountId}/access/(.+)$`))!;
    expect(verifyStudentToken(m[1], subAccountId)).toBe(contactId);
    expect(verifyStudentToken(m[1], subAccountId, Date.now() + 6 * 60_000)).toBeNull(); // short-lived
    const back = await run((tx) => studentGoogleFinish(tx, subAccountId, "https://learn.smile.in", "priya@example.com", "/groups/g1"));
    expect(back).toMatch(new RegExp(`^https://learn\\.smile\\.in/learn/${subAccountId}/access/[^?]+\\?next=%2Fgroups%2Fg1$`));
    expect(await run((tx) => studentGoogleFinish(tx, subAccountId, "https://learn.smile.in", "stranger@example.com"))).toContain("google=noaccess");
    expect(await run((tx) => studentGoogleFinish(tx, subAccountId, "https://learn.smile.in", null))).toBe(`https://learn.smile.in/learn/${subAccountId}?google=unverified`);
  });
});
