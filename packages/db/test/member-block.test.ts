import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withUser, type UserTx } from "../src/client";
import { subAccountMembers, subAccounts } from "../src/schema";
import { createTestDb, type TestDb } from "./helpers";

/**
 * "Remove member" and "Block from rejoining" (0927/0928, docs/COURSES.md "Remove a member"): one call takes a contact out
 * of every course and community in the account whatever gave the access; a block keeps purchases, automations, join
 * requests and the team from giving it back until unblocked. Nothing is refunded and the team's own access is kept.
 */

let t: TestDb;
const u = {} as Record<"owner" | "admin" | "helper" | "outsider", string>;
let agencyId: string;
let subId: string;
let courseA: string;
let courseB: string;
let group: string;
let general: string;
let customer: string;

const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const q = async <T = Record<string, unknown>>(query: ReturnType<typeof sql>) => [...(await t.admin.execute(query))] as T[];
const one = async <T = Record<string, unknown>>(query: ReturnType<typeof sql>) => (await q<T>(query))[0];

async function pgError(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
    return undefined;
  } catch (e) {
    const err = e as { code?: string; cause?: { code?: string } };
    return err.cause?.code ?? err.code ?? "unknown";
  }
}

const access = (contactId: string) =>
  one<{ courses: number; communities: number }>(sql`select
    (select count(*)::int from course_enrollments where contact_id = ${contactId} and status = 'active') as courses,
    (select count(*)::int from community_members where contact_id = ${contactId} and status = 'active') as communities`);
const runs = (contactId: string) => one<{ n: number }>(sql`select count(*)::int as n from workflow_enrollments where contact_id = ${contactId}`);
const remove = (userId: string, contactId: string, block: boolean) =>
  as(userId, async (tx) => (await tx.execute<{ r: { courses: number; communities: number; blocked: boolean } }>(sql`select app.remove_member(${contactId}, ${block}) as r`))[0]!.r);
const unblock = (userId: string, contactId: string) => as(userId, async (tx) => (await tx.execute<{ r: boolean }>(sql`select app.unblock_member(${contactId}) as r`))[0]!.r);

async function newCustomer(email: string) {
  return (await one<{ id: string }>(
    sql`insert into contacts (agency_id, sub_account_id, first_name, email) values (${agencyId}, ${subId}, 'Spam', ${email}) returning id`,
  ))!.id;
}

beforeAll(async () => {
  t = await createTestDb();
  u.owner = await t.createUser("owner@example.com");
  u.admin = await t.createUser("admin@example.com");
  u.helper = await t.createUser("helper@example.com");
  u.outsider = await t.createUser("outsider@example.com");
  agencyId = await as(u.owner, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_agency('Agency', 'agency') as id`))[0]!.id);
  subId = await as(u.owner, async (tx) => (await tx.insert(subAccounts).values({ agencyId, name: "Client" }).returning())[0]!.id);
  await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId: subId, userId: u.admin, role: "admin" });
  await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId: subId, userId: u.helper, role: "user", modules: ["contacts", "community"] });
  courseA = (await one<{ id: string }>(sql`insert into courses (agency_id, sub_account_id, title, status) values (${agencyId}, ${subId}, 'A', 'published') returning id`))!.id;
  courseB = (await one<{ id: string }>(sql`insert into courses (agency_id, sub_account_id, title, status) values (${agencyId}, ${subId}, 'B', 'published') returning id`))!.id;
  await t.admin.execute(sql`select app.ensure_general_community(${subId})`);
  general = (await one<{ id: string }>(sql`select id from communities where sub_account_id = ${subId} and kind = 'general'`))!.id;
  await t.admin.execute(sql`update communities set status = 'published' where sub_account_id = ${subId}`);
  group = (await one<{ id: string }>(
    sql`insert into communities (agency_id, sub_account_id, name, kind, status, join_mode) values (${agencyId}, ${subId}, 'Open group', 'group', 'published', 'request') returning id`,
  ))!.id;
  for (const type of ["course_access_granted", "community_access_granted"]) {
    await t.admin.execute(
      sql`insert into workflows (agency_id, sub_account_id, name, status, trigger, steps)
          values (${agencyId}, ${subId}, ${type}, 'active', ${JSON.stringify({ type })}::jsonb, '[{"id":"a","type":"add_tag","tag":"x"}]'::jsonb)`,
    );
  }
  customer = await newCustomer("spam@example.com");
  // A purchase, an automation's course, the main community, and access held by a paused subscription.
  await t.admin.execute(sql`select app.grant_course(${courseA}, ${customer}, 'payment')`);
  await t.admin.execute(sql`select app.grant_course(${courseB}, ${customer}, 'automation')`);
  await t.admin.execute(sql`insert into community_members (agency_id, sub_account_id, community_id, contact_id, source) values (${agencyId}, ${subId}, ${general}, ${customer}, 'payment')`);
  await t.admin.execute(
    sql`insert into community_join_requests (agency_id, sub_account_id, community_id, contact_id) values (${agencyId}, ${subId}, ${group}, ${customer})`,
  );
});

afterAll(async () => {
  await t?.cleanup();
});

describe("remove member", () => {
  it("needs Edit courses and Moderate the community; the guard keeps the block to the functions", async () => {
    expect(await pgError(remove(u.helper, customer, true))).toBe("42501");
    expect(await pgError(remove(u.outsider, customer, true))).toBe("42501");
    expect(await pgError(t.admin.execute(sql`select app.remove_member(${customer}, true)`))).toBe("42501");
    expect(await pgError(as(u.owner, (tx) => tx.execute(sql`update contacts set portal_blocked_at = now() where id = ${customer}`)))).toBe("42501");
    expect(await pgError(t.admin.execute(sql`update contacts set portal_blocked_at = now() where id = ${customer}`))).toBe("42501");
    expect(await pgError(t.admin.execute(sql`insert into contacts (agency_id, sub_account_id, email, portal_blocked_at) values (${agencyId}, ${subId}, 'x@example.com', now())`))).toBe("42501");
    expect(await access(customer)).toEqual({ courses: 2, communities: 3 });
  });

  it("removes every course, community and group whatever the source, drops join requests and adds a note; nothing else changes", async () => {
    const before = (await runs(customer))!.n;
    const r = await remove(u.admin, customer, false);
    expect(r).toEqual({ courses: 2, communities: 3, blocked: false });
    expect(await access(customer)).toEqual({ courses: 0, communities: 0 });
    expect((await one<{ n: number }>(sql`select count(*)::int as n from community_join_requests where contact_id = ${customer}`))!.n).toBe(0);
    const note = await one<{ body: string; author_user_id: string }>(sql`select body, author_user_id from contact_notes where contact_id = ${customer} order by created_at desc limit 1`);
    expect(note!.body).toContain("Removed from courses and community: 2 courses and 3 communities and groups.");
    expect(note!.body).toContain("Nothing was refunded.");
    expect(note!.author_user_id).toBe(u.admin);
    expect((await runs(customer))!.n).toBe(before);
    // Not blocked: a later purchase gives access again.
    await t.admin.execute(sql`select app.grant_course(${courseA}, ${customer}, 'payment')`);
    expect((await access(customer))!.courses).toBe(1);
  });

  it("with a block, purchases, automations, bundles and join requests give nothing back; the team is told to unblock", async () => {
    const r = await remove(u.admin, customer, true);
    expect(r.blocked).toBe(true);
    expect(r.courses).toBe(1);
    const c = await one<{ at: string | null; by: string | null }>(sql`select portal_blocked_at as at, portal_blocked_by as by from contacts where id = ${customer}`);
    expect(c!.at).not.toBeNull();
    expect(c!.by).toBe(u.admin);
    const before = (await runs(customer))!.n;
    // Payments and automations (no signed-in person): kept on record, without access, and nothing fails.
    const id = (await one<{ id: string | null }>(sql`select app.grant_course(${courseB}, ${customer}, 'payment') as id`))!.id;
    expect(id).not.toBeNull();
    await t.admin.execute(
      sql`insert into community_members (agency_id, sub_account_id, community_id, contact_id, source) values (${agencyId}, ${subId}, ${general}, ${customer}, 'payment')
          on conflict (community_id, contact_id) do update set status = 'active'`,
    );
    await t.admin.execute(sql`update course_enrollments set status = 'active' where contact_id = ${customer}`);
    await t.admin.execute(
      sql`insert into community_join_requests (agency_id, sub_account_id, community_id, contact_id) values (${agencyId}, ${subId}, ${group}, ${customer})`,
    );
    expect(await access(customer)).toEqual({ courses: 0, communities: 0 });
    expect((await one<{ n: number }>(sql`select count(*)::int as n from community_join_requests where contact_id = ${customer}`))!.n).toBe(0);
    expect((await runs(customer))!.n).toBe(before);
    expect((await one<{ ok: boolean }>(sql`select app.student_has_access(${subId}, ${customer}) as ok`))!.ok).toBe(false);
    // The team, signed in: an error they see.
    expect(
      await pgError(as(u.admin, (tx) => tx.execute(sql`update course_enrollments set status = 'active' where contact_id = ${customer} and course_id = ${courseA}`))),
    ).toBe("P0B01");
    expect(
      await pgError(
        as(u.admin, (tx) =>
          tx.execute(sql`insert into community_members (agency_id, sub_account_id, community_id, contact_id) values (${agencyId}, ${subId}, ${group}, ${customer})`),
        ),
      ),
    ).toBe("P0B01");
  });

  it("unblocking gives nothing back by itself, then access can be given again", async () => {
    expect(await unblock(u.admin, customer)).toBe(true);
    expect(await unblock(u.admin, customer)).toBe(false);
    expect(await access(customer)).toEqual({ courses: 0, communities: 0 });
    expect((await one<{ at: string | null }>(sql`select portal_blocked_at as at from contacts where id = ${customer}`))!.at).toBeNull();
    const note = await one<{ body: string }>(sql`select body from contact_notes where contact_id = ${customer} order by created_at desc limit 1`);
    expect(note!.body).toContain("Unblocked");
    await as(u.admin, (tx) => tx.execute(sql`update course_enrollments set status = 'active' where contact_id = ${customer} and course_id = ${courseA}`));
    expect((await access(customer))!.courses).toBe(1);
  });

  it("never touches the team's own access, and a team member can't be blocked", async () => {
    const staff = await one<{ id: string }>(sql`select id from contacts where sub_account_id = ${subId} and team_user_id = ${u.admin}`);
    expect(staff).toBeDefined();
    const teamBefore = await one<{ n: number }>(sql`select count(*)::int as n from course_enrollments where contact_id = ${staff!.id} and source = 'team' and status = 'active'`);
    expect(teamBefore!.n).toBeGreaterThan(0);
    expect(await pgError(remove(u.owner, staff!.id, true))).toBe("22023");
    const r = await remove(u.owner, staff!.id, false);
    expect(r.courses).toBe(0);
    const teamAfter = await one<{ n: number }>(sql`select count(*)::int as n from course_enrollments where contact_id = ${staff!.id} and source = 'team' and status = 'active'`);
    expect(teamAfter!.n).toBe(teamBefore!.n);
    expect((await one<{ n: number }>(sql`select count(*)::int as n from memberships where user_id = ${u.admin} and status = 'active'`))!.n).toBeGreaterThan(0);
  });
});
