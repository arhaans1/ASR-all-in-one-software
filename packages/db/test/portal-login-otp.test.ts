import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withAnon, withService, withUser, type UserTx } from "../src/client";
import { subAccounts } from "../src/schema";
import { createTestDb, type TestDb } from "./helpers";

/**
 * Member portal sign-in codes (1503, docs/COURSES.md "Signing in"): server-only rights, codes for one portal and its own
 * members, the limits (one a minute, 5 per 15 minutes per email and portal, 20 per 15 minutes per IP), the same answer
 * for an email that isn't a member's, 10-minute expiry, single use and 5 wrong tries.
 */
let t: TestDb;
let owner: string;
let subId: string;
let otherSub: string;
let vip: string;
let asha: string;
let vee: string;

const hex = (s: string) => createHash("sha256").update(s).digest("hex");
let n = 0;
type Issue = { status: string; is_member: boolean; wait_seconds: number };
type Verify = { status: string; contact_id: string | null; attempts_left: number };
const inPortal = <T>(portal: string | null, fn: (tx: UserTx) => Promise<T>) =>
  withService(t.admin, async (tx) => {
    if (portal) await tx.execute(sql`select set_config('app.portal_id', ${portal}, true)`);
    return fn(tx);
  });
const issue = (portal: string | null, email: string, opts: { code?: string; ip?: string; sub?: string } = {}) =>
  inPortal(portal, async (tx) => {
    const s = hex(`salt-${++n}`).slice(0, 32);
    // Its own IP unless the test is about IPs.
    const [r] = await tx.execute<Issue>(sql`select * from app.portal_login_otp_issue(${opts.sub ?? subId}, ${email}, ${opts.ip ?? hex(`ip-${n}`)}, ${hex(`${s}:${opts.code ?? "123456"}`)}, ${s})`);
    return r!;
  });
const pending = (portal: string, email: string) =>
  inPortal(portal, async (tx) => (await tx.execute<{ otp_id: string; salt: string }>(sql`select * from app.portal_login_otp_pending(${subId}, ${email})`))[0]);
const check = (portal: string, otp: { otp_id: string; salt: string }, code: string) =>
  inPortal(portal, async (tx) => (await tx.execute<Verify>(sql`select * from app.portal_login_otp_verify(${subId}, ${otp.otp_id}::uuid, ${hex(`${otp.salt}:${code}`)})`))[0]!);
const verify = async (portal: string, email: string, code: string): Promise<Verify> => {
  const p = await pending(portal, email);
  return p ? check(portal, p, code) : { status: "none", contact_id: null, attempts_left: 0 };
};
/** Moves an email's codes back in time (instead of waiting). */
const age = (email: string, by: string) => t.admin.execute(sql`update portal_login_otps set created_at = created_at - ${by}::interval where email = ${email}`);
const fails = async (p: Promise<unknown>, re: RegExp) => {
  const e = await p.then(() => null, (err: unknown) => err as { message?: string; cause?: { message?: string } });
  expect(e, "expected the query to fail").not.toBeNull();
  expect(`${e!.message} ${e!.cause?.message ?? ""}`).toMatch(re);
};

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  const id = async (q: ReturnType<typeof sql>) => (await t.admin.execute<{ id: string }>(q))[0]!.id;
  const agencyId = await withUser(t.admin, { sub: owner }, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_agency('Agency', 'agency') as id`))[0]!.id);
  const account = (name: string) => withUser(t.admin, { sub: owner }, async (tx) => (await tx.insert(subAccounts).values({ agencyId, name }).returning())[0]!.id);
  subId = await account("Client");
  otherSub = await account("Other client");
  vip = await id(sql`insert into portals (agency_id, sub_account_id, name) values (${agencyId}, ${subId}, 'VIP') returning id`);
  const course = (portal: string) => id(sql`insert into courses (agency_id, sub_account_id, portal_id, title, status) values (${agencyId}, ${subId}, ${portal}, 'Course', 'published') returning id`);
  const member = async (email: string, courseId: string) => {
    const c = await id(sql`insert into contacts (agency_id, sub_account_id, email) values (${agencyId}, ${subId}, ${email}) returning id`);
    await t.admin.execute(sql`insert into course_enrollments (agency_id, sub_account_id, course_id, contact_id) values (${agencyId}, ${subId}, ${courseId}, ${c})`);
    return c;
  };
  const main = await course(subId);
  asha = await member("Asha@Example.com", main);
  await member("ravi@example.com", main);
  await member("lost@example.com", main);
  vee = await member("vee@example.com", await course(vip));
}, 120_000);
afterAll(async () => {
  await t?.cleanup();
});

describe("portal sign-in codes", () => {
  it("are server-only: anon and authenticated can't read the codes or call the functions", async () => {
    const [row] = await t.admin.execute<{ rls: boolean; readable: boolean; callable: number; service: number }>(sql`
      select (select relrowsecurity from pg_class where oid = 'public.portal_login_otps'::regclass) as rls,
        has_table_privilege('anon', 'public.portal_login_otps', 'SELECT') or has_table_privilege('authenticated', 'public.portal_login_otps', 'SELECT, INSERT, UPDATE, DELETE') as readable,
        count(*) filter (where has_function_privilege('anon', p.oid, 'EXECUTE') or has_function_privilege('authenticated', p.oid, 'EXECUTE'))::int as callable,
        count(*) filter (where has_function_privilege('app_service', p.oid, 'EXECUTE'))::int as service
      from pg_proc p where p.pronamespace = 'app'::regnamespace and p.proname like 'portal_login_otp_%'`);
    expect(row).toEqual({ rls: true, readable: false, callable: 0, service: 3 });
    await fails(withAnon(t.admin, (tx) => tx.execute(sql`select * from app.portal_login_otp_pending(${subId}, 'x@example.com')`)), /permission denied/);
    await fails(withUser(t.admin, { sub: owner }, (tx) => tx.execute(sql`select 1 from portal_login_otps`)), /permission denied/);
  });

  it("the right code gives the member, once, whatever the email's case; only the hash is kept, for 10 minutes", async () => {
    expect(await issue(subId, "  ASHA@example.COM ", { code: "424242" })).toEqual({ status: "sent", is_member: true, wait_seconds: 0 });
    const [row] = await t.admin.execute<{ code_hash: string; secs: number }>(sql`select code_hash, extract(epoch from expires_at - created_at)::int as secs from portal_login_otps where email = 'asha@example.com'`);
    expect(row).toMatchObject({ secs: 600 });
    expect(row!.code_hash).not.toContain("424242");
    expect(await verify(subId, "asha@example.com", "111111")).toEqual({ status: "wrong", contact_id: null, attempts_left: 4 });
    expect(await verify(subId, "Asha@Example.com", "424242")).toEqual({ status: "ok", contact_id: asha, attempts_left: 0 });
    expect(await verify(subId, "asha@example.com", "424242")).toMatchObject({ status: "none" });
  });

  it("answers the same for an email that isn't a member's, and no code ever matches", async () => {
    expect(await issue(subId, "nobody@example.com", { code: "999999" })).toMatchObject({ status: "sent", is_member: false });
    expect((await issue(subId, "nobody@example.com")).status).toBe("cooldown");
    for (const left of [4, 3, 2, 1]) expect(await verify(subId, "nobody@example.com", "999999")).toEqual({ status: "wrong", contact_id: null, attempts_left: left });
    expect(await verify(subId, "nobody@example.com", "999999")).toMatchObject({ status: "locked" });
  });

  it("is for one portal: its own members, and never usable on another", async () => {
    expect(await issue(subId, "vee@example.com")).toMatchObject({ status: "sent", is_member: false });
    // Another portal's codes have their own limits.
    expect(await issue(vip, "vee@example.com", { code: "777777" })).toMatchObject({ status: "sent", is_member: true });
    const code = (await pending(vip, "vee@example.com"))!;
    expect(await check(subId, code, "777777")).toMatchObject({ status: "invalid", contact_id: null });
    expect(await check(vip, code, "777777")).toMatchObject({ status: "ok", contact_id: vee });
  });

  it("needs a live portal of that account", async () => {
    await fails(issue(null, "asha@example.com"), /no such portal/);
    await fails(issue(subId, "asha@example.com", { sub: otherSub }), /no such portal/);
    await t.admin.execute(sql`update portals set status = 'archived' where id = ${vip}`);
    await fails(issue(vip, "vee@example.com"), /no such portal/);
    await t.admin.execute(sql`update portals set status = 'active' where id = ${vip}`);
    await fails(issue(subId, "not-an-email"), /bad email/);
  });

  it("waits a minute, allows 5 in 15 minutes, and only the newest code works", async () => {
    const id = "ravi@example.com";
    expect((await issue(subId, id, { code: "000001" })).status).toBe("sent");
    const wait = await issue(subId, id);
    expect(wait.status).toBe("cooldown");
    expect(wait.wait_seconds).toBeGreaterThan(50);
    expect(wait.wait_seconds).toBeLessThanOrEqual(60);
    for (let i = 2; i <= 5; i++) {
      await age(id, "61 seconds");
      expect((await issue(subId, id, { code: `00000${i}` })).status).toBe("sent");
    }
    expect(await verify(subId, id, "000001")).toMatchObject({ status: "wrong" });
    await age(id, "61 seconds");
    expect((await issue(subId, id)).status).toBe("rate_limited");
    await age(id, "15 minutes");
    expect((await issue(subId, id)).status).toBe("sent");
  });

  it("limits one IP to 20 codes in 15 minutes across emails and portals", async () => {
    const ip = hex("9.9.9.9");
    for (let i = 0; i < 20; i++) expect((await issue(i % 2 ? vip : subId, `ip-${i}@example.com`, { ip })).status).toBe("sent");
    expect((await issue(subId, "ip-20@example.com", { ip })).status).toBe("rate_limited");
    expect((await issue(subId, "ip-20@example.com")).status).toBe("sent");
  });

  it("locks after 5 wrong tries, and refuses an expired code", async () => {
    await age("asha@example.com", "2 minutes");
    await issue(subId, "asha@example.com", { code: "135790" });
    for (let left = 4; left >= 1; left--) expect(await verify(subId, "asha@example.com", "000000")).toMatchObject({ status: "wrong", attempts_left: left });
    expect(await verify(subId, "asha@example.com", "000000")).toMatchObject({ status: "locked" });
    expect(await verify(subId, "asha@example.com", "135790")).toMatchObject({ status: "none" });
    await age("asha@example.com", "2 minutes");
    await issue(subId, "asha@example.com", { code: "246810" });
    await t.admin.execute(sql`update portal_login_otps set expires_at = now() - interval '1 second' where email = 'asha@example.com' and consumed_at is null`);
    expect(await verify(subId, "asha@example.com", "246810")).toMatchObject({ status: "expired" });
  });

  it("doesn't sign in someone who lost access after asking", async () => {
    await issue(subId, "lost@example.com", { code: "121212" });
    await t.admin.execute(sql`update course_enrollments set status = 'revoked' where contact_id = (select id from contacts where email = 'lost@example.com')`);
    expect(await verify(subId, "lost@example.com", "121212")).toMatchObject({ status: "invalid", contact_id: null });
  });

  it("leaves /login's codes and limits alone", async () => {
    const [r] = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from login_otps`);
    expect(r!.n).toBe(0);
  });
});
