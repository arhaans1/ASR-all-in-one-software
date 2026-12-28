import { withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, testPhone, type TestDb } from "../../db/test/helpers";
import {
  activateAdded,
  activateAllOpenInvitations,
  addedMessage,
  countOpenInvitations,
  createAgency,
  createClientAccount,
  getAgencyAccess,
  getSubAccountAccess,
  inviteToAgency,
  inviteToSubAccount,
  IOS_APP_STORE_URL,
  listPendingInvitations,
  openInvitationsAfterSignIn,
  openInvitationsBeforeSignIn,
  playStoreUrl,
  welcomeEmail,
  type PlatformEmail,
} from "../src";

/** Adding people without an "Accept invitation" step, in every place people are added (docs/ARCHITECTURE.md "Adding people"). */
let t: TestDb;
let owner: string;
let agencyId: string;
let sub: string;
const ENV = { NEXT_PUBLIC_SUPABASE_URL: "https://proj.supabase.test", SUPABASE_SECRET_KEY: "k" };
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const service = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);

/** Supabase's admin users endpoint: makes the account, or says the email has one. */
const auth = (calls: Record<string, unknown>[] = []) =>
  (async (_url: string, init: RequestInit) => {
    const b = JSON.parse(String(init.body)) as { email: string; user_metadata?: { full_name?: string } };
    calls.push(b);
    const taken = await t.admin.execute(sql`select 1 from auth.users where lower(email) = ${b.email}`);
    if (taken.length) return new Response(JSON.stringify({ error_code: "email_exists" }), { status: 422 });
    await t.admin.execute(sql`insert into auth.users (email, raw_user_meta_data) values (${b.email}, ${JSON.stringify(b.user_metadata ?? {})}::jsonb)`);
    return new Response("{}", { status: 200 });
  }) as unknown as typeof fetch;

const sent: PlatformEmail[] = [];
const add = (p: { token: string; email: string; phone: string; name?: string; accountName: string | null }, f = auth(), by = owner) =>
  activateAdded({
    ...p,
    agency: { name: "ASR", branding: {} },
    addedBy: "Olive Owner",
    origin: "https://crm.example.test",
    asUser: (fn) => as(by, fn),
    asService: service,
    env: ENV,
    fetch: f,
    send: async (m) => (sent.push(m), "id"),
  });
const person = async (email: string) =>
  (await t.admin.execute<{ id: string; name: string | null; phone: string | null; n: number }>(
    sql`select u.id, p.full_name as name, (select phone from login_phones lp where lp.user_id = u.id) as phone, count(*) over ()::int as n from auth.users u join profiles p on p.id = u.id where lower(u.email) = ${email}`,
  ))[0]!;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  sub = (await as(owner, (tx) => createClientAccount(tx, { agencyId, userId: owner }, { name: "Clinic", kind: "internal" }))).subAccountId!;
});
afterAll(async () => {
  await t?.cleanup();
});

describe("adding someone new", () => {
  it("to the agency's team: an account, on the team, WhatsApp sign-in, and a welcome email with no invitation link", async () => {
    const phone = testPhone();
    const { token } = await as(owner, (tx) => inviteToAgency(tx, { agencyId, userId: owner }, { email: "Asha@Example.com", phone, role: "staff" }));
    const calls: Record<string, unknown>[] = [];
    expect(await add({ token, email: "Asha@Example.com", phone, name: "Asha Rao", accountName: null }, auth(calls))).toEqual({ status: "active", phone: "linked", emailed: true });
    expect(calls).toEqual([{ email: "asha@example.com", email_confirm: true, user_metadata: { full_name: "Asha Rao" } }]);
    const asha = await person("asha@example.com");
    expect(asha).toMatchObject({ name: "Asha Rao", phone });
    expect(await as(asha.id, (tx) => getAgencyAccess(tx, asha.id, agencyId))).toMatchObject({ role: "staff" });
    expect(await as(owner, (tx) => listPendingInvitations(tx, { agencyId }))).toEqual([]);
    const m = sent.at(-1)!;
    expect(m).toMatchObject({ to: "asha@example.com", subject: "Your ASR CRM account is ready" });
    expect(m.text).toContain("https://crm.example.test/login");
    expect(m.text).toContain(IOS_APP_STORE_URL);
    expect(m.text).toContain("Olive Owner added you to the ASR team");
    expect(`${m.text}${m.html}`).not.toMatch(/\/invite\/|Accept invitation/);
  });

  it("as a new client account's owner", async () => {
    const phone = testPhone();
    const r = await as(owner, (tx) => createClientAccount(tx, { agencyId, userId: owner }, { name: "Bakery", ownerEmail: "ben@example.com", ownerPhone: phone, ownerName: "Ben Baker" }));
    expect(await add({ token: r.token!, email: "ben@example.com", phone, name: "Ben Baker", accountName: "Bakery" })).toMatchObject({ status: "active", phone: "linked" });
    const ben = await person("ben@example.com");
    expect(ben).toMatchObject({ name: "Ben Baker", phone });
    expect(await as(ben.id, (tx) => getSubAccountAccess(tx, ben.id, r.subAccountId!))).toMatchObject({ level: "admin" });
    const [role] = await t.admin.execute(sql`select r.key from memberships m join roles r on r.id = m.role_id where m.user_id = ${ben.id} and m.sub_account_id = ${r.subAccountId}`);
    expect(role).toEqual({ key: "sub_owner" });
    expect(sent.at(-1)!.text).toContain("Bakery at ASR");
  });

  it("to a client account's team, with only the modules picked", async () => {
    const phone = testPhone();
    const { token } = await as(owner, (tx) => inviteToSubAccount(tx, { agencyId, subAccountId: sub, userId: owner }, { email: "carl@example.com", phone, role: "user", modules: ["contacts"] }));
    expect(await add({ token, email: "carl@example.com", phone, accountName: "Clinic" })).toMatchObject({ status: "active", phone: "linked" });
    const carl = await person("carl@example.com");
    expect(await as(carl.id, (tx) => getSubAccountAccess(tx, carl.id, sub))).toMatchObject({ level: "user", modules: ["contacts"] });
  });
});

describe("adding someone with an account", () => {
  it("uses it, keeps their name, never makes a second one, and doesn't let the typed phone sign in to it", async () => {
    const dana = await t.createUser("dana@example.com");
    await t.admin.execute(sql`update auth.users set last_sign_in_at = now() where id = ${dana}`);
    const phone = testPhone();
    for (const place of ["agency", "sub"] as const) {
      const input = { email: "dana@example.com", phone, role: place === "agency" ? "staff" : "user" };
      const { token } = await as(owner, (tx) =>
        place === "agency" ? inviteToAgency(tx, { agencyId, userId: owner }, input as never) : inviteToSubAccount(tx, { agencyId, subAccountId: sub, userId: owner }, input as never),
      );
      expect(await add({ token, email: "dana@example.com", phone, name: "Someone Else", accountName: null })).toMatchObject({ status: "active", phone: "unconfirmed" });
    }
    expect(await person("dana@example.com")).toEqual({ id: dana, name: "dana", phone: null, n: 1 });
    expect(await as(dana, (tx) => getAgencyAccess(tx, dana, agencyId))).toMatchObject({ role: "staff" });
  });

  it("refuses someone already on that team instead of changing their role", async () => {
    await expect(as(owner, (tx) => inviteToAgency(tx, { agencyId, userId: owner }, { email: "OWNER@example.com", phone: testPhone(), role: "staff" }))).rejects.toThrow("already on this team");
    await expect(as(owner, (tx) => inviteToSubAccount(tx, { agencyId, subAccountId: sub, userId: owner }, { email: "carl@example.com", phone: testPhone(), role: "admin" }))).rejects.toThrow("already on this team");
  });

  it("adds someone whose number another account signs in with, and says it wasn't linked", async () => {
    const { phone } = await person("asha@example.com");
    const { token } = await as(owner, (tx) => inviteToAgency(tx, { agencyId, userId: owner }, { email: "twin@example.com", phone: phone!, role: "staff" }));
    const r = await add({ token, email: "twin@example.com", phone: phone!, accountName: null });
    expect(r).toMatchObject({ status: "active", phone: "taken" });
    expect(addedMessage("twin@example.com", r)).toMatch(/wasn't linked/);
    expect((await person("twin@example.com")).phone).toBeNull();
    expect((await person("asha@example.com")).phone).toBe(phone);
  });
});

it("falls back to an invitation link when the account can't be made", async () => {
  const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const phone = testPhone();
  const { token } = await as(owner, (tx) => inviteToAgency(tx, { agencyId, userId: owner }, { email: "eve@example.com", phone, role: "staff" }));
  const down = (async () => new Response("{}", { status: 500 })) as unknown as typeof fetch;
  expect(await add({ token, email: "eve@example.com", phone, accountName: null }, down)).toEqual({ status: "invited", link: `https://crm.example.test/invite/${token}`, emailed: true });
  expect(sent.at(-1)!.text).toContain(`/invite/${token}`);
  expect(await as(owner, (tx) => listPendingInvitations(tx, { agencyId }))).toHaveLength(1);
  quiet.mockRestore();
});

describe("invitations sent before", () => {
  const old = async (email: string, phone: string) => (await as(owner, (tx) => inviteToSubAccount(tx, { agencyId, subAccountId: sub, userId: owner }, { email, phone, role: "user", modules: ["contacts"] }))).token;
  const onTeam = async (email: string) => {
    const p = await person(email);
    return !!(await as(p.id, (tx) => getSubAccountAccess(tx, p.id, sub)));
  };

  it("are used when the person asks for a code, by email or WhatsApp", async () => {
    const byEmail = testPhone();
    const byPhone = testPhone();
    await old("fay@example.com", byEmail);
    await old("gil@example.com", byPhone);
    await openInvitationsBeforeSignIn(service, "email", "fay@example.com", { env: ENV, fetch: auth() });
    await openInvitationsBeforeSignIn(service, "whatsapp", byPhone, { env: ENV, fetch: auth() });
    expect(await onTeam("fay@example.com")).toBe(true);
    expect(await onTeam("gil@example.com")).toBe(true);
    expect((await person("gil@example.com")).phone).toBe(byPhone);
    // Nobody invited: no account is made.
    const calls: Record<string, unknown>[] = [];
    await openInvitationsBeforeSignIn(service, "email", "nobody@example.com", { env: ENV, fetch: auth(calls) });
    expect(calls).toEqual([]);
  });

  it("are used right after signing in another way", async () => {
    await old("hana@example.com", testPhone());
    await t.createUser("hana@example.com");
    expect(await openInvitationsAfterSignIn(service, "Hana@example.com")).toBe(true);
    expect(await openInvitationsAfterSignIn(service, "hana@example.com")).toBe(false);
    expect(await onTeam("hana@example.com")).toBe(true);
  });

  it("are all used at once from the super admin's page, again and again without harm", async () => {
    await t.admin.execute(sql`update invitations set revoked_at = now() where accepted_at is null`);
    const people = Array.from({ length: 7 }, (_, i) => `bulk${i}@example.com`);
    for (const p of people) await old(p, testPhone());
    await t.admin.execute(sql`update invitations set expires_at = now() - interval '1 day' where email = 'bulk6@example.com'`);
    expect(await countOpenInvitations(service)).toEqual({ open: 6, expired: 1 });
    expect(await activateAllOpenInvitations(service, { env: ENV, fetch: auth(), budgetMs: 0 })).toEqual({ activated: 0, failed: 0, left: 6 });
    expect(await activateAllOpenInvitations(service, { env: ENV, fetch: auth() })).toEqual({ activated: 6, failed: 0, left: 0 });
    expect(await activateAllOpenInvitations(service, { env: ENV, fetch: auth() })).toEqual({ activated: 0, failed: 0, left: 0 });
    expect(await activateAllOpenInvitations(service, { env: ENV, fetch: auth(), expired: true })).toEqual({ activated: 1, failed: 0, left: 0 });
    expect(await countOpenInvitations(service)).toEqual({ open: 0, expired: 0 });
    for (const p of people) expect(await onTeam(p)).toBe(true);
  });
});

it("the welcome email carries the agency's own name on its own address", () => {
  const m = welcomeEmail({ to: "x@example.com", loginUrl: "https://app.growth.test/login", ownApp: true, agencyName: "Growth Co", accountName: null, addedBy: null, whatsapp: true, brand: { name: "Growth Co", logoUrl: null, primaryColor: null } });
  expect(m.subject).toBe("Your Growth Co account is ready");
  expect(m.fromName).toBe("Growth Co");
  expect(m.text).toContain("by email or on WhatsApp");
});

it("only a real Google Play address turns Android on", () => {
  expect(playStoreUrl("https://play.google.com/store/apps/details?id=com.asr.crm")).toBe("https://play.google.com/store/apps/details?id=com.asr.crm");
  for (const v of [undefined, "", "coming soon", "http://play.google.com/store/apps/details?id=x", "https://evil.test/?https://play.google.com/store/apps/details?id=x"]) expect(playStoreUrl(v)).toBeNull();
});
