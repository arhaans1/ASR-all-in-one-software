import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withAnon, withService, withUser, type UserTx } from "../src/client";
import { communityInvites, subAccountMembers, subAccounts } from "../src/schema";
import { createTestDb, type TestDb } from "./helpers";

/**
 * Invite links (1002/1003, 1004: who joined by which link; docs/COURSES.md "Invite links"): account managers make links for the main community or a
 * group without a course; anyone with a link joins until it's off, past its date or out of uses. The token and the
 * count are the database's own; removed, blocked and team identities never get in this way.
 */

let t: TestDb;
const u = {} as Record<"owner" | "admin" | "helper" | "outsider", string>;
let agencyId: string;
let subId: string;
let otherSub: string;
let general: string;
let group: string;
let courseGroup: string;

const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const svc = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const one = async <T = Record<string, unknown>>(query: ReturnType<typeof sql>) => ([...(await t.admin.execute(query))] as T[])[0];

async function pgError(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
    return undefined;
  } catch (e) {
    const err = e as { code?: string; cause?: { code?: string } };
    return err.cause?.code ?? err.code ?? "unknown";
  }
}

const makeLink = (userId: string, communityId: string, extra: Partial<typeof communityInvites.$inferInsert> = {}) =>
  as(userId, async (tx) => (await tx.insert(communityInvites).values({ agencyId, subAccountId: subId, communityId, ...extra }).returning())[0]!);
const visitorJoin = (token: string, email: string, sub = subId) =>
  svc(async (tx) => (await tx.execute<{ r: string }>(sql`select app.portal_invite_join(${sub}::uuid, ${token}, 'Asha', 'K', ${email}) as r`))[0]!.r);
const memberJoin = (contactId: string, token: string) =>
  svc(async (tx) => (await tx.execute<{ r: string }>(sql`select app.student_invite_join(${subId}::uuid, ${contactId}::uuid, ${token}) as r`))[0]!.r);
const page = (token: string, sub = subId) =>
  svc(async (tx) => (await tx.execute<{ r: { state: string; name: string; kind: string } | null }>(sql`select app.portal_invite(${sub}::uuid, ${token}) as r`))[0]!.r);
const member = (communityId: string, email: string) =>
  one<{ status: string; source: string }>(sql`select m.status, m.source from community_members m join contacts c on c.id = m.contact_id
    where m.community_id = ${communityId} and c.email = ${email}`);
const uses = async (id: string) => (await one<{ uses: number }>(sql`select uses from community_invites where id = ${id}`))!.uses;

beforeAll(async () => {
  t = await createTestDb();
  u.owner = await t.createUser("owner@example.com");
  u.admin = await t.createUser("admin@example.com");
  u.helper = await t.createUser("helper@example.com");
  u.outsider = await t.createUser("outsider@example.com");
  agencyId = await as(u.owner, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_agency('Agency', 'agency') as id`))[0]!.id);
  subId = await as(u.owner, async (tx) => (await tx.insert(subAccounts).values({ agencyId, name: "Client" }).returning())[0]!.id);
  otherSub = await as(u.owner, async (tx) => (await tx.insert(subAccounts).values({ agencyId, name: "Other" }).returning())[0]!.id);
  await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId: subId, userId: u.admin, role: "admin" });
  await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId: subId, userId: u.helper, role: "user", modules: ["contacts", "community"] });
  await t.admin.execute(sql`select app.ensure_general_community(${subId})`);
  general = (await one<{ id: string }>(sql`select id from communities where sub_account_id = ${subId} and kind = 'general'`))!.id;
  await t.admin.execute(sql`update communities set status = 'published' where sub_account_id = ${subId}`);
  group = (await one<{ id: string }>(
    sql`insert into communities (agency_id, sub_account_id, name, kind, status) values (${agencyId}, ${subId}, 'Closed group', 'group', 'published') returning id`,
  ))!.id;
  const course = (await one<{ id: string }>(sql`insert into courses (agency_id, sub_account_id, title, status) values (${agencyId}, ${subId}, 'Course', 'published') returning id`))!.id;
  // Every course has its own group.
  courseGroup = (await one<{ id: string }>(sql`select id from communities where course_id = ${course}`))!.id;
});

afterAll(async () => {
  await t?.cleanup();
});

describe("invite links: who manages them", () => {
  it("account managers make, change and delete links; Community members read them; others see nothing", async () => {
    const link = await makeLink(u.admin, group, { label: "Launch" });
    expect(link.token).toMatch(/^[0-9a-f]{32}$/);
    expect(link.uses).toBe(0);
    expect(link.createdBy).toBe(u.admin);
    // A Community member reads them but can't make, change or delete one.
    expect((await as(u.helper, (tx) => tx.select().from(communityInvites))).map((r) => r.label)).toEqual(["Launch"]);
    expect(await pgError(makeLink(u.helper, group))).toBe("42501");
    expect(await as(u.helper, (tx) => tx.update(communityInvites).set({ label: "Mine" }).returning())).toEqual([]);
    expect(await as(u.helper, (tx) => tx.delete(communityInvites).returning())).toEqual([]);
    // Another agency and visitors: nothing.
    expect(await as(u.outsider, (tx) => tx.select().from(communityInvites))).toEqual([]);
    expect(await pgError(as(u.outsider, (tx) => tx.insert(communityInvites).values({ agencyId, subAccountId: subId, communityId: group })))).toBe("42501");
    expect(await withAnon(t.admin, (tx) => tx.select().from(communityInvites)).catch(() => [])).toEqual([]);
    // The token and the count are the database's own, even for an admin.
    const forced = await makeLink(u.admin, group, { token: "0".repeat(32), uses: 7, createdBy: u.helper });
    expect(forced).toMatchObject({ uses: 0, createdBy: u.admin });
    expect(forced.token).toMatch(/^[0-9a-f]{32}$/);
    expect(forced.token).not.toBe("0".repeat(32));
    await t.admin.execute(sql`delete from community_invites where id = ${forced.id}`);
    expect(await pgError(as(u.admin, (tx) => tx.update(communityInvites).set({ uses: 5 }).returning()))).toBe("42501");
    expect(await pgError(as(u.admin, (tx) => tx.update(communityInvites).set({ token: "0".repeat(32) }).returning()))).toBe("42501");
    // Limits and turning off are the admin's.
    const [changed] = await as(u.admin, (tx) => tx.update(communityInvites).set({ label: "Launch week", maxUses: 3 }).returning());
    expect(changed).toMatchObject({ label: "Launch week", maxUses: 3 });
    // A course's group comes with the course: no links.
    expect(await pgError(makeLink(u.admin, courseGroup))).toBe("22023");
    // Logged.
    expect((await one<{ n: number }>(sql`select count(*)::int as n from audit_log where entity_type = 'community_invites' and entity_id = ${link.id}`))!.n).toBeGreaterThanOrEqual(2);
    expect((await as(u.admin, (tx) => tx.delete(communityInvites).returning())).length).toBe(1);
  });

  it("the portal's functions are for the server only", async () => {
    const link = await makeLink(u.admin, group);
    for (const call of [
      sql`select app.portal_invite(${subId}::uuid, ${link.token})`,
      sql`select app.portal_invite_join(${subId}::uuid, ${link.token}, 'A', 'B', 'x@example.com')`,
      sql`select app.student_invite_join(${subId}::uuid, gen_random_uuid(), ${link.token})`,
      sql`select app.invite_admit(${link.id}::uuid, gen_random_uuid())`,
    ]) {
      expect(await pgError(as(u.admin, (tx) => tx.execute(call)))).toBe("42501");
      expect(await pgError(withAnon(t.admin, (tx) => tx.execute(call)))).toBe("42501");
    }
    expect(await pgError(svc((tx) => tx.execute(sql`select app.invite_admit(${link.id}::uuid, gen_random_uuid())`)))).toBe("42501");
    await t.admin.delete(communityInvites);
  });
});

describe("invite links: joining", () => {
  it("a visitor joins a closed group by its link, is added as a contact once, and the link counts the use", async () => {
    const link = await makeLink(u.admin, group, { maxUses: 2 });
    expect(await page(link.token)).toMatchObject({ state: "ok", name: "Closed group", kind: "group" });
    // Only in its own account.
    expect(await page(link.token, otherSub)).toBeNull();
    expect(await visitorJoin(link.token, "new@example.com", otherSub)).toBe("invalid");
    expect(await visitorJoin(link.token, "New@Example.com")).toBe("joined");
    expect(await member(group, "new@example.com")).toEqual({ status: "active", source: "invite" });
    expect((await one<{ source: string; n: number }>(sql`select min(source) as source, count(*)::int as n from contacts where email = 'new@example.com'`))).toEqual({ source: "Community: invite link", n: 1 });
    // Already in: same answer as a new member would get a sign-in link for, and no use counted.
    expect(await visitorJoin(link.token, "new@example.com")).toBe("member");
    expect(await uses(link.id)).toBe(1);
    // The group gives portal access.
    const c = (await one<{ id: string }>(sql`select id from contacts where email = 'new@example.com'`))!.id;
    expect((await one<{ ok: boolean }>(sql`select app.student_has_access(${subId}, ${c}) as ok`))!.ok).toBe(true);
    // The last use, then it's used up.
    expect(await visitorJoin(link.token, "second@example.com")).toBe("joined");
    expect(await page(link.token)).toMatchObject({ state: "used_up" });
    expect(await visitorJoin(link.token, "third@example.com")).toBe("invalid");
    expect(await one(sql`select 1 from contacts where email = 'third@example.com'`)).toBeUndefined();
    expect(await uses(link.id)).toBe(2);
  });

  it("links that are off or past their date let nobody in; a draft space shows no page", async () => {
    const off = await makeLink(u.admin, group, { disabledAt: undefined });
    await as(u.admin, (tx) => tx.update(communityInvites).set({ disabledAt: new Date() }).where(sql`id = ${off.id}`));
    expect(await page(off.token)).toMatchObject({ state: "off" });
    expect(await visitorJoin(off.token, "off@example.com")).toBe("invalid");
    const past = await makeLink(u.admin, group, { expiresAt: new Date(Date.now() - 60_000) });
    expect(await page(past.token)).toMatchObject({ state: "expired" });
    expect(await visitorJoin(past.token, "past@example.com")).toBe("invalid");
    const soon = await makeLink(u.admin, general, { expiresAt: new Date(Date.now() + 86_400_000) });
    expect(await page(soon.token)).toMatchObject({ state: "ok", kind: "general" });
    await t.admin.execute(sql`update communities set status = 'draft' where id = ${group}`);
    try {
      const live = await makeLink(u.admin, group);
      expect(await page(live.token)).toBeNull();
      expect(await visitorJoin(live.token, "draft@example.com")).toBe("invalid");
    } finally {
      await t.admin.execute(sql`update communities set status = 'published' where id = ${group}`);
    }
    expect(await page("f".repeat(32))).toBeNull();
  });

  it("a signed-in member joins with one click; a waiting join request is answered; removed, blocked and team identities stay out", async () => {
    const link = await makeLink(u.admin, group);
    const asker = (await one<{ id: string }>(sql`insert into contacts (agency_id, sub_account_id, first_name, email) values (${agencyId}, ${subId}, 'Ask', 'ask@example.com') returning id`))!.id;
    await t.admin.execute(sql`insert into community_members (agency_id, sub_account_id, community_id, contact_id, source) values (${agencyId}, ${subId}, ${general}, ${asker}, 'manual')`);
    await t.admin.execute(sql`insert into community_join_requests (agency_id, sub_account_id, community_id, contact_id) values (${agencyId}, ${subId}, ${group}, ${asker})`);
    expect(await memberJoin(asker, link.token)).toBe("joined");
    expect(await member(group, "ask@example.com")).toEqual({ status: "active", source: "invite" });
    expect((await one<{ n: number }>(sql`select count(*)::int as n from community_join_requests where contact_id = ${asker}`))!.n).toBe(0);
    expect(await memberJoin(asker, link.token)).toBe("member");
    // Removed from the group by the team: not back by a link.
    await t.admin.execute(sql`update community_members set status = 'removed' where community_id = ${group} and contact_id = ${asker}`);
    expect(await memberJoin(asker, link.token)).toBe("closed");
    expect(await visitorJoin(link.token, "ask@example.com")).toBe("closed");
    // Blocked from the portal (Remove member + Block): not by email either.
    const blocked = (await one<{ id: string }>(sql`insert into contacts (agency_id, sub_account_id, first_name, email) values (${agencyId}, ${subId}, 'Blocked', 'blocked@example.com') returning id`))!.id;
    await as(u.admin, (tx) => tx.execute(sql`select app.remove_member(${blocked}, true)`));
    expect(await visitorJoin(link.token, "blocked@example.com")).toBe("closed");
    expect(await member(group, "blocked@example.com")).toBeUndefined();
    // A contact of another account isn't a member here.
    const elsewhere = (await one<{ id: string }>(sql`insert into contacts (agency_id, sub_account_id, first_name, email) values (${agencyId}, ${otherSub}, 'X', 'x@example.com') returning id`))!.id;
    expect(await memberJoin(elsewhere, link.token)).toBe("invalid");
    // Bad emails are refused before anything is written.
    expect(await pgError(visitorJoin(link.token, "not-an-email"))).toBe("22023");
  });

  it("joining the main community by a link counts as an About page join", async () => {
    const link = await makeLink(u.admin, general);
    expect(await visitorJoin(link.token, "about@example.com")).toBe("joined");
    expect((await one<{ joins: number }>(sql`select coalesce(sum(joins), 0)::int as joins from portal_about_stats where sub_account_id = ${subId}`))!.joins).toBe(1);
  });
});

describe("invite links: who joined by which link (1004)", () => {
  it("records the link on the membership, keeps members when it's deleted, and only takes the space's own links", async () => {
    const link = await makeLink(u.admin, group, { label: "Podcast" });
    const other = await makeLink(u.admin, general, { label: "Main" });
    expect(await visitorJoin(link.token, "podcast@example.com")).toBe("joined");
    const row = (await one<{ invite_id: string | null; id: string }>(sql`select m.id, m.invite_id from community_members m join contacts c on c.id = m.contact_id
      where m.community_id = ${group} and c.email = 'podcast@example.com'`))!;
    expect(row.invite_id).toBe(link.id);
    // The team reads it under RLS, as the Members tab and the link's card do.
    const seen = await as(u.helper, (tx) =>
      tx.execute<{ invite_id: string }>(sql`select invite_id from community_members where id = ${row.id}`),
    );
    expect([...seen][0]!.invite_id).toBe(link.id);
    // The team can't point a membership at another space's link, or at another account's.
    expect(await pgError(as(u.admin, (tx) => tx.execute(sql`update community_members set invite_id = ${other.id} where id = ${row.id}`)))).toBe("22023");
    // Deleting the link keeps the member and clears the link.
    await as(u.admin, (tx) => tx.delete(communityInvites).where(sql`id = ${link.id}`));
    expect(await one(sql`select status, invite_id from community_members where id = ${row.id}`)).toEqual({ status: "active", invite_id: null });
  });
});
