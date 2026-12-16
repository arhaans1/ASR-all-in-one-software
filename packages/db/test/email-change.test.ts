import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withUser, type UserTx } from "../src/client";
import { subAccountMembers, subAccounts } from "../src/schema";
import { createTestDb, type TestDb } from "./helpers";

/**
 * Self-service sign-in email change (1427, docs/ARCHITECTURE.md "Changing your sign-in email"): only the person
 * themselves, the "already used" check, cancelling their own pending change, and the auth.users trigger that logs the
 * request, cancel and confirmation and moves their open invitations, keeping the same user id and memberships.
 */

let t: TestDb;
const u = {} as Record<"owner" | "staff" | "other" | "loner", string>;
let agencyId: string;
let subId: string;

const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const q = async <T = Record<string, unknown>>(query: ReturnType<typeof sql>) => [...(await t.admin.execute(query))] as T[];
const one = async <T = Record<string, unknown>>(query: ReturnType<typeof sql>) => (await q<T>(query))[0];
const taken = (userId: string, email: string) => as(userId, async (tx) => (await tx.execute<{ v: boolean }>(sql`select app.email_change_taken(${email}) as v`))[0]!.v);
const pending = (userId: string) => as(userId, async (tx) => [...(await tx.execute<{ new_email: string }>(sql`select new_email from app.my_pending_email_change()`))]);
const cancel = (userId: string) => as(userId, async (tx) => (await tx.execute<{ v: boolean }>(sql`select app.cancel_email_change() as v`))[0]!.v);
const audit = (userId: string, action: string) =>
  q<{ agency_id: string | null; sub_account_id: string | null; metadata: Record<string, string> }>(
    sql`select agency_id, sub_account_id, metadata from audit_log where entity_id = ${userId} and action = ${action} order by agency_id nulls first, sub_account_id nulls first`,
  );
/** What Supabase Auth does when someone asks to change their email (updateUser / admin generate_link). */
const request = (userId: string, email: string) =>
  t.admin.execute(sql`update auth.users set email_change = ${email}, email_change_token_new = 'hash-new', email_change_token_current = 'hash-cur', email_change_sent_at = now() where id = ${userId}`);
/** What Supabase Auth does once the change is confirmed. */
const confirm = (userId: string) =>
  t.admin.execute(sql`update auth.users set email = email_change, email_change = '', email_change_token_new = '', email_change_token_current = '', email_change_confirm_status = 0 where id = ${userId}`);

beforeAll(async () => {
  t = await createTestDb();
  u.owner = await t.createUser("owner@example.com");
  u.staff = await t.createUser("staff@example.com");
  u.other = await t.createUser("Taken@Example.com");
  u.loner = await t.createUser("loner@example.com");
  agencyId = await as(u.owner, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_agency('Agency', 'agency') as id`))[0]!.id);
  subId = await as(u.owner, async (tx) => (await tx.insert(subAccounts).values({ agencyId, name: "TEST client" }).returning())[0]!.id);
  await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId: subId, userId: u.staff, role: "admin" });
}, 120_000);
afterAll(async () => {
  await t?.cleanup();
});

describe("email change", () => {
  it("says when someone else already signs in with an address, in any case, but not for your own", async () => {
    expect(await taken(u.staff, "taken@example.com")).toBe(true);
    expect(await taken(u.staff, "  TAKEN@example.COM ")).toBe(true);
    expect(await taken(u.staff, "staff@example.com")).toBe(false);
    expect(await taken(u.staff, "fresh@example.com")).toBe(false);
  });

  it("logs a request in every place the person works, shows it only to them, and cancels only their own", async () => {
    await request(u.staff, "staff.new@example.com");
    expect(await pending(u.staff)).toEqual([{ new_email: "staff.new@example.com" }]);
    expect(await pending(u.owner)).toEqual([]);
    const rows = await audit(u.staff, "email_change_requested");
    expect(rows.map((r) => [r.agency_id, r.sub_account_id])).toEqual([[agencyId, subId]]);
    expect(rows[0]!.metadata).toEqual({ from: "staff@example.com", to: "staff.new@example.com" });

    await t.admin.execute(sql`insert into auth.one_time_tokens (user_id, token_type, token_hash) values (${u.staff}, 'email_change_token_new', 'hash-new'), (${u.staff}, 'recovery_token', 'keep')`);
    // Someone else's cancel touches nothing of theirs.
    expect(await cancel(u.owner)).toBe(false);
    expect(await pending(u.staff)).toHaveLength(1);

    expect(await cancel(u.staff)).toBe(true);
    expect(await pending(u.staff)).toEqual([]);
    const user = await one<{ email: string; email_change: string; email_change_token_new: string }>(sql`select email, email_change, email_change_token_new from auth.users where id = ${u.staff}`);
    expect(user).toEqual({ email: "staff@example.com", email_change: "", email_change_token_new: "" });
    expect(await q(sql`select token_type from auth.one_time_tokens where user_id = ${u.staff}`)).toEqual([{ token_type: "recovery_token" }]);
    expect((await audit(u.staff, "email_change_cancelled"))[0]!.metadata).toEqual({ from: "staff@example.com", to: "staff.new@example.com" });
    expect(await cancel(u.staff)).toBe(false);
  });

  it("on confirmation keeps the same account and memberships, updates the profile and moves open invitations", async () => {
    const membershipsBefore = await q(sql`select agency_id, sub_account_id, role_id from memberships where user_id = ${u.staff} order by id`);
    const invite = (email: string, extra: ReturnType<typeof sql>) =>
      one<{ id: string }>(sql`insert into invitations (agency_id, email, agency_role, token_hash, expires_at, accepted_at, revoked_at)
        values (${agencyId}, ${email}, 'staff', ${`tok-${Math.random()}`}, ${extra}) returning id`);
    const open = await invite("staff@example.com", sql`now() + interval '7 days', null, null`);
    const expired = await invite("staff@example.com", sql`now() - interval '1 day', null, null`);
    const revoked = await invite("staff@example.com", sql`now() + interval '7 days', null, now()`);

    await request(u.staff, "staff.new@example.com");
    await confirm(u.staff);

    expect((await one<{ email: string }>(sql`select email from profiles where id = ${u.staff}`))!.email).toBe("staff.new@example.com");
    expect(await q(sql`select agency_id, sub_account_id, role_id from memberships where user_id = ${u.staff} order by id`)).toEqual(membershipsBefore);
    const emails = await q<{ id: string; email: string }>(sql`select id, email from invitations where id in (${open!.id}, ${expired!.id}, ${revoked!.id})`);
    const byId = Object.fromEntries(emails.map((r) => [r.id, r.email]));
    expect(byId[open!.id]).toBe("staff.new@example.com");
    expect(byId[expired!.id]).toBe("staff@example.com");
    expect(byId[revoked!.id]).toBe("staff@example.com");
    const rows = await audit(u.staff, "email_change_confirmed");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.metadata).toEqual({ from: "staff@example.com", to: "staff.new@example.com" });
    expect(await pending(u.staff)).toEqual([]);
    // The old address is free again; the new one is now taken for everyone else.
    expect(await taken(u.owner, "staff@example.com")).toBe(false);
    expect(await taken(u.owner, "staff.new@example.com")).toBe(true);
  });

  it("logs someone who works nowhere yet without an agency", async () => {
    await request(u.loner, "loner.new@example.com");
    const rows = await audit(u.loner, "email_change_requested");
    expect(rows.map((r) => [r.agency_id, r.sub_account_id])).toEqual([[null, null]]);
  });

  it("can't be called signed out, and nobody but the person can read or cancel their change", async () => {
    await expect(t.admin.execute(sql`select app.cancel_email_change()`)).rejects.toThrow();
    const grants = await q<{ fn: string; anon: boolean; authed: boolean }>(sql`
      select p.proname as fn, has_function_privilege('anon', p.oid, 'execute') as anon, has_function_privilege('authenticated', p.oid, 'execute') as authed
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'app' and p.proname in ('email_change_taken', 'my_pending_email_change', 'cancel_email_change', 'log_email_change', 'on_email_change') order by 1`);
    expect(grants).toEqual([
      { fn: "cancel_email_change", anon: false, authed: true },
      { fn: "email_change_taken", anon: false, authed: true },
      { fn: "log_email_change", anon: false, authed: false },
      { fn: "my_pending_email_change", anon: false, authed: true },
      { fn: "on_email_change", anon: false, authed: false },
    ]);
  });
});
