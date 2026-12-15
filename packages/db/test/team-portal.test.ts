import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withService, withUser, type UserTx } from "../src/client";
import { subAccountMembers, subAccounts } from "../src/schema";
import { createTestDb, type TestDb } from "./helpers";

/**
 * Team members in the member portal (0925/0926, docs/COURSES.md "Team in the portal"): people with Courses or Community
 * in a client account get their own portal contact there, with every course and the community, which never starts
 * automations and doesn't count as a member.
 */

let t: TestDb;
const u = {} as Record<"owner" | "admin" | "user" | "outsider", string>;
let agencyId: string;
let subId: string;
let draftCourse: string;
let liveCourse: string;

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

const teamContact = (userId: string) =>
  one<{ id: string; tags: string[]; email: string | null; first_name: string | null; source: string | null }>(
    sql`select id, tags, email, first_name, source from contacts where sub_account_id = ${subId} and team_user_id = ${userId}`,
  );
const enrollments = (contactId: string) =>
  q<{ course_id: string; status: string; source: string }>(
    sql`select course_id, status, source from course_enrollments where contact_id = ${contactId} order by course_id`,
  );
const runs = (contactId: string) => one<{ n: number }>(sql`select count(*)::int as n from workflow_enrollments where contact_id = ${contactId}`);

beforeAll(async () => {
  t = await createTestDb();
  u.owner = await t.createUser("owner@example.com");
  u.admin = await t.createUser("Client.Admin@example.com");
  u.user = await t.createUser("helper@example.com");
  u.outsider = await t.createUser("outsider@example.com");
  agencyId = await as(u.owner, async (tx) => {
    const r = await tx.execute<{ id: string }>(sql`select app.create_agency('Agency', 'agency') as id`);
    return r[0]!.id;
  });
  subId = await as(u.owner, async (tx) => {
    const [row] = await tx.insert(subAccounts).values({ agencyId, name: "Client" }).returning();
    return row!.id;
  });
  draftCourse = (await one<{ id: string }>(sql`insert into courses (agency_id, sub_account_id, title) values (${agencyId}, ${subId}, 'Draft course') returning id`))!.id;
  liveCourse = (await one<{ id: string }>(
    sql`insert into courses (agency_id, sub_account_id, title, status) values (${agencyId}, ${subId}, 'Live course', 'published') returning id`,
  ))!.id;
  // Automations that would start if team access counted.
  for (const type of ["contact_created", "course_access_granted", "community_access_granted", "tag_added", "portal_login", "lesson_completed", "course_started"]) {
    await t.admin.execute(
      sql`insert into workflows (agency_id, sub_account_id, name, status, trigger, steps)
          values (${agencyId}, ${subId}, ${type}, 'active', ${JSON.stringify({ type })}::jsonb, '[{"id":"a","type":"add_tag","tag":"x"}]'::jsonb)`,
    );
  }
});

afterAll(async () => {
  await t?.cleanup();
});

describe("team portal contacts", () => {
  it("an account admin gets a Team contact with every course (drafts too) and the community, and no automations", async () => {
    await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId: subId, userId: u.admin, role: "admin" });
    const c = await teamContact(u.admin);
    expect(c).toBeDefined();
    expect(c!.tags).toEqual(["Team"]);
    expect(c!.email).toBe("client.admin@example.com");
    expect(c!.source).toBe("team");
    const e = await enrollments(c!.id);
    expect(e.map((x) => x.course_id).sort()).toEqual([draftCourse, liveCourse].sort());
    expect(e.every((x) => x.status === "active" && x.source === "team")).toBe(true);
    const general = await one<{ source: string; status: string }>(
      sql`select m.source, m.status from community_members m join communities cm on cm.id = m.community_id where cm.sub_account_id = ${subId} and cm.kind = 'general' and m.contact_id = ${c!.id}`,
    );
    expect(general).toEqual({ source: "team", status: "active" });
    // Course groups follow their course, also as the team.
    const groups = await q<{ source: string }>(
      sql`select m.source from community_members m join communities cm on cm.id = m.community_id where cm.course_id is not null and m.contact_id = ${c!.id}`,
    );
    expect(groups.length).toBe(2);
    expect(groups.every((g) => g.source === "team")).toBe(true);
    expect((await runs(c!.id))!.n).toBe(0);
  });

  it("someone without Courses or Community gets none; adding the module links them, using their existing contact", async () => {
    const [existing] = [
      ...(await t.admin.execute<{ id: string }>(
        sql`insert into contacts (agency_id, sub_account_id, first_name, email, tags) values (${agencyId}, ${subId}, 'Help', 'HELPER@example.com', '{Lead}') returning id`,
      )),
    ];
    await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId: subId, userId: u.user, role: "user", modules: ["contacts"] });
    expect(await teamContact(u.user)).toBeUndefined();
    const before = (await runs(existing!.id))!.n;
    await t.admin.execute(
      sql`update sub_account_members set modules = '{contacts,community}' where user_id = ${u.user} and sub_account_id = ${subId}`,
    );
    const c = await teamContact(u.user);
    expect(c!.id).toBe(existing!.id);
    expect(c!.tags).toEqual(["Lead", "Team"]);
    expect((await enrollments(c!.id)).length).toBe(2);
    expect((await runs(existing!.id))!.n).toBe(before);
  });

  it("new courses and groups come with the team's access", async () => {
    const course = (await one<{ id: string }>(sql`insert into courses (agency_id, sub_account_id, title) values (${agencyId}, ${subId}, 'Third') returning id`))!.id;
    const group = (await one<{ id: string }>(
      sql`insert into communities (agency_id, sub_account_id, name) values (${agencyId}, ${subId}, 'Mastermind') returning id`,
    ))!.id;
    const c = (await teamContact(u.admin))!;
    expect((await enrollments(c.id)).find((e) => e.course_id === course)).toMatchObject({ status: "active", source: "team" });
    const m = await one(sql`select source, status from community_members where community_id = ${group} and contact_id = ${c.id}`);
    expect(m).toEqual({ source: "team", status: "active" });
    expect((await runs(c.id))!.n).toBe(0);
  });

  it("nobody can link a contact to a person by hand", async () => {
    const c = (await one<{ id: string }>(sql`select id from contacts where sub_account_id = ${subId} and team_user_id is null limit 1`)) ??
      (await one<{ id: string }>(sql`insert into contacts (agency_id, sub_account_id, first_name) values (${agencyId}, ${subId}, 'X') returning id`))!;
    expect(await pgError(as(u.owner, (tx) => tx.execute(sql`update contacts set team_user_id = ${u.owner} where id = ${c.id}`)))).toBe("42501");
    expect(
      await pgError(
        as(u.owner, (tx) =>
          tx.execute(sql`insert into contacts (agency_id, sub_account_id, first_name, team_user_id) values (${agencyId}, ${subId}, 'Y', ${u.owner})`),
        ),
      ),
    ).toBe("42501");
    // The internal helpers aren't callable from the app.
    expect(await pgError(as(u.owner, (tx) => tx.execute(sql`select app.team_portal_sync(${subId}, ${u.owner}, true)`)))).toBe("42501");
    expect(await pgError(as(u.owner, (tx) => tx.execute(sql`select app.user_can(${subId}, ${u.owner}, 'courses.view')`)))).toBe("42501");
  });

  it("agency people get theirs when they open the portal; outsiders are refused", async () => {
    expect(await teamContact(u.owner)).toBeUndefined();
    const id = await as(u.owner, async (tx) => (await tx.execute<{ id: string }>(sql`select app.team_portal_contact(${subId}) as id`))[0]!.id);
    expect((await teamContact(u.owner))!.id).toBe(id);
    // Opening it again is the same contact.
    const again = await as(u.owner, async (tx) => (await tx.execute<{ id: string }>(sql`select app.team_portal_contact(${subId}) as id`))[0]!.id);
    expect(again).toBe(id);
    expect(await pgError(as(u.outsider, (tx) => tx.execute(sql`select app.team_portal_contact(${subId})`)))).toBe("42501");
  });

  it("team contacts stay off the leaderboard, out of announcement emails, and don't start portal-login automations, but are on the Members tab", async () => {
    const admin = (await teamContact(u.admin))!;
    const board = await withService(t.admin, async (tx) =>
      (await tx.execute<{ b: { members: number; me: { points: number } } }>(sql`select app.student_leaderboard(${subId}, ${admin.id}, 'all') as b`))[0]!.b,
    );
    expect(board.members).toBe(0);
    expect(board.me.points).toBe(0);
    // The Members tab lists the team with its badge (1157, docs/COMMUNITY.md "Members tab"), and its total is the main
    // community's count (the About card and the team's Community tab).
    const dir = await withService(t.admin, async (tx) =>
      (await tx.execute<{ d: { total: number; members: { contact_id: string; team: boolean }[] } }>(sql`select app.student_members(${subId}, ${admin.id}, null, 50) as d`))[0]!.d,
    );
    expect(dir.members).toContainEqual(expect.objectContaining({ contact_id: admin.id, team: true, me: true }));
    expect(dir.members.every((m) => m.team)).toBe(true);
    expect(dir.total).toBe(dir.members.length);
    const count = await one<{ n: number }>(sql`select app.community_member_count(id) as n from communities where sub_account_id = ${subId} and kind = 'general'`);
    expect(count!.n).toBe(dir.total);
    // The students-only list (leaderboard, announcements, level automations, the public About page) has none of them.
    expect((await one<{ n: number }>(sql`select count(*)::int as n from app.portal_members(${subId})`))!.n).toBe(0);
    const audience = await q(
      sql`select a.contact_id from communities cm, app.community_audience(cm.id) a where cm.sub_account_id = ${subId} and cm.kind = 'general'`,
    );
    expect(audience).toEqual([]);
    await withService(t.admin, (tx) => tx.execute(sql`select app.student_signed_in(${subId}, ${admin.id})`));
    expect((await runs(admin.id))!.n).toBe(0);
  });

  it("the Members directory: roles, chips, last active, filters, sort, profile and location; the team reads it too (1159)", async () => {
    const admin = (await teamContact(u.admin))!;
    const owner = (await teamContact(u.owner))!;
    type Dir = { counts: { members: number; team: number; online: number }; total: number; members: { contact_id: string; role: string | null; handle: string; online: boolean; me: boolean; last_active: string | null; location: string | null }[] };
    const dir = (filter: string, sort = "recent", search: string | null = null) =>
      withService(t.admin, async (tx) =>
        (await tx.execute<{ d: Dir }>(sql`select app.student_member_directory(${subId}, ${admin.id}, ${search}, ${filter}, ${sort}, 50, 0) as d`))[0]!.d,
      );
    // Opening the portal stamps "last active" for the team too, but adds no visit row (portal_visits stays members-only).
    await withService(t.admin, (tx) => tx.execute(sql`select app.student_portal_visit(${subId}, ${admin.id})`));
    expect((await one<{ n: number }>(sql`select count(*)::int as n from portal_visits where contact_id = ${admin.id}`))!.n).toBe(0);
    const all = await dir("all");
    const count = await one<{ n: number }>(sql`select app.community_member_count(id) as n from communities where sub_account_id = ${subId} and kind = 'general'`);
    expect(all.counts.members).toBe(count!.n);
    expect(all.counts.team).toBe(all.counts.members);
    expect(all.counts.online).toBe(1);
    const me = all.members.find((m) => m.me)!;
    expect(me).toMatchObject({ contact_id: admin.id, online: true });
    expect(me.handle).toMatch(/-[0-9a-f]{4}$/);
    // Recently active first.
    expect(all.members[0]!.contact_id).toBe(admin.id);
    expect(all.members.find((m) => m.contact_id === owner.id)?.role).toBe("owner");
    expect((await dir("online")).members.map((m) => m.contact_id)).toEqual([admin.id]);
    expect((await dir("all", "name", "zzz-nobody")).total).toBe(0);
    // Location: saved on My profile, shown on the card, searchable; the profile page is one card.
    await withService(t.admin, (tx) => tx.execute(sql`select app.student_save_location(${subId}, ${admin.id}, ${"  Chennai,\n India "})`));
    const found = await dir("all", "newest", "chennai");
    expect(found.members.map((m) => [m.contact_id, m.location])).toEqual([[admin.id, "Chennai, India"]]);
    const card = await withService(t.admin, async (tx) =>
      (await tx.execute<{ c: { contact_id: string; me: boolean } | null }>(sql`select app.student_member(${subId}, ${admin.id}, ${owner.id}) as c`))[0]!.c,
    );
    expect(card).toMatchObject({ contact_id: owner.id, me: false });
    const nobody = await withService(t.admin, async (tx) =>
      (await tx.execute<{ c: unknown }>(sql`select app.student_member(${subId}, ${admin.id}, gen_random_uuid()) as c`))[0]!.c,
    );
    expect(nobody).toBeNull();
    // The team's own read (MCP list_portal_members); outsiders are refused, and the portal functions aren't theirs to call.
    const team = await as(u.owner, async (tx) => (await tx.execute<{ d: Dir }>(sql`select app.team_member_directory(${subId}, null, 'team', 'name', 10, 0) as d`))[0]!.d);
    expect(team.counts).toEqual(all.counts);
    expect(team.members.some((m) => m.me)).toBe(false);
    expect(await pgError(as(u.outsider, (tx) => tx.execute(sql`select app.team_member_directory(${subId}, null, 'all', 'recent', 10, 0)`)))).toBe("42501");
    expect(await pgError(as(u.owner, (tx) => tx.execute(sql`select app.student_member_directory(${subId}, ${admin.id}, null, 'all', 'recent', 10, 0)`)))).toBe("42501");
    expect(await pgError(as(u.owner, (tx) => tx.execute(sql`select app.student_save_location(${subId}, ${admin.id}, 'X')`)))).toBe("42501");
    expect(await pgError(as(u.owner, (tx) => tx.execute(sql`select * from app.portal_directory(${subId})`)))).toBe("42501");
  });

  it("the team's own name and email come from their login, not the CRM contact; the overview counts the Members tab's people (1160)", async () => {
    const admin = (await teamContact(u.admin))!;
    const before = (await one<{ first_name: string | null; last_name: string | null; email: string | null }>(sql`select first_name, last_name, email from contacts where id = ${admin.id}`))!;
    await t.admin.execute(sql`update profiles set full_name = ${"  Google   Reviewer "} where id = ${u.admin}`);
    // A form or someone on the team changes the CRM contact: the portal still shows the person's own login.
    await t.admin.execute(sql`update contacts set first_name = 'Someone', last_name = 'Else', email = 'other@example.com' where id = ${admin.id}`);
    type Home = { student: { first_name: string | null; name: string | null; email: string | null } };
    const home = await withService(t.admin, async (tx) =>
      (await tx.execute<{ h: Home }>(sql`select app.student_home(${subId}, ${admin.id}) as h`))[0]!.h,
    );
    expect(home.student).toEqual({ first_name: "Google", name: "Google Reviewer", email: "Client.Admin@example.com" });
    expect((await one<{ n: string }>(sql`select app.member_display_name(${admin.id}) as n`))!.n).toBe("Google R");
    // Without a name on the login, the contact's name is the fallback.
    await t.admin.execute(sql`update profiles set full_name = null where id = ${u.admin}`);
    expect((await one<{ n: string }>(sql`select app.member_display_name(${admin.id}) as n`))!.n).toBe("Someone E");
    // A member (no app login) keeps the contact's own name and email.
    const member = (await one<{ id: string }>(
      sql`insert into contacts (agency_id, sub_account_id, first_name, last_name, email) values (${agencyId}, ${subId}, 'Riya', 'Shah', 'riya@example.com') returning id`,
    ))!.id;
    await t.admin.execute(sql`insert into course_enrollments (agency_id, sub_account_id, course_id, contact_id) values (${agencyId}, ${subId}, ${liveCourse}, ${member})`);
    const memberHome = await withService(t.admin, async (tx) =>
      (await tx.execute<{ h: Home }>(sql`select app.student_home(${subId}, ${member}) as h`))[0]!.h,
    );
    expect(memberHome.student).toEqual({ first_name: "Riya", name: "Riya Shah", email: "riya@example.com" });
    // Whose login a portal session belongs to: the team member's, none for a member; app_service only.
    const teamUser = (c: string) => withService(t.admin, async (tx) => (await tx.execute<{ u: string | null }>(sql`select app.student_team_user(${subId}, ${c}) as u`))[0]!.u);
    expect(await teamUser(admin.id)).toBe(u.admin);
    expect(await teamUser(member)).toBeNull();
    expect(await pgError(as(u.owner, (tx) => tx.execute(sql`select app.student_team_user(${subId}, ${admin.id})`)))).toBe("42501");
    // The overview: everyone on the Members tab (the team's portal profiles too), as the About card counts them.
    type Counts = { members: number; team: number; active: number };
    const counts = await as(u.owner, async (tx) => (await tx.execute<{ c: Counts }>(sql`select app.team_portal_counts(${subId}) as c`))[0]!.c);
    const people = await one<{ n: number; team: number }>(sql`select count(*)::int as n, count(*) filter (where team)::int as team from app.portal_people(${subId})`);
    const about = await one<{ n: number }>(sql`select app.community_member_count(id) as n from communities where sub_account_id = ${subId} and kind = 'general'`);
    expect(counts.members).toBe(people!.n);
    expect(counts.members).toBe(about!.n);
    expect(counts.team).toBe(people!.team);
    expect(counts.members - counts.team).toBe(1);
    expect(counts.active).toBeGreaterThanOrEqual(1);
    expect(await as(u.outsider, async (tx) => (await tx.execute<{ c: Counts | null }>(sql`select app.team_portal_counts(${subId}) as c`))[0]!.c)).toBeNull();
    await t.admin.execute(sql`delete from course_enrollments where contact_id = ${member}`);
    await t.admin.execute(sql`delete from contacts where id = ${member}`);
    await t.admin.execute(sql`update contacts set first_name = ${before.first_name}, last_name = ${before.last_name}, email = ${before.email} where id = ${admin.id}`);
  });

  it("Members tab v2: full names, the Admins filter, photos and a fuller profile page (1161)", async () => {
    const admin = (await teamContact(u.admin))!;
    const general = (await one<{ id: string }>(sql`select id from communities where sub_account_id = ${subId} and kind = 'general'`))!.id;
    const member = (await one<{ id: string }>(
      sql`insert into contacts (agency_id, sub_account_id, first_name, last_name) values (${agencyId}, ${subId}, 'Riya', 'Shah') returning id`,
    ))!.id;
    await t.admin.execute(sql`insert into course_enrollments (agency_id, sub_account_id, course_id, contact_id) values (${agencyId}, ${subId}, ${liveCourse}, ${member})`);
    type Card = { contact_id: string; name: string; handle: string; avatar_url: string | null };
    type Dir = { filter: string; counts: { members: number; admins: number; team: number; online: number }; members: Card[] };
    const dir = (filter: string) =>
      withService(t.admin, async (tx) => (await tx.execute<{ d: Dir }>(sql`select app.student_member_directory(${subId}, ${admin.id}, null, ${filter}, 'name', 50, 0) as d`))[0]!.d);
    // Full names on the Members tab (posts keep the short one), and the @handle made from it.
    const all = await dir("all");
    const riya = all.members.find((m) => m.contact_id === member)!;
    expect(riya.name).toBe("Riya Shah");
    expect(riya.handle).toMatch(/^riya-shah-[0-9a-f]{4}$/);
    expect((await one<{ n: string }>(sql`select app.member_display_name(${member}) as n`))!.n).toBe("Riya S");
    // "Admins" is the team chip; 'team' still works for older links and callers.
    expect(all.counts.admins).toBe(all.counts.team);
    const admins = await dir("admins");
    expect(admins.filter).toBe("admins");
    expect(admins.members.map((m) => m.contact_id).sort()).toEqual((await dir("team")).members.map((m) => m.contact_id).sort());
    expect(admins.members.some((m) => m.contact_id === member)).toBe(false);

    // Photos: only this member's own folder in this account's media bucket; null removes it and hands back the old one.
    const media = `https://x.supabase.co/storage/v1/object/public/media/${subId}/community/${member}`;
    const save = (url: string | null) =>
      withService(t.admin, async (tx) => (await tx.execute<{ r: { previous: string | null } | null }>(sql`select app.student_save_avatar(${subId}, ${member}, ${url}) as r`))[0]!.r);
    expect(await save(`${media}/a.webp`)).toEqual({ previous: null });
    expect(await save(`${media}/b.webp`)).toEqual({ previous: `${media}/a.webp` });
    expect((await dir("all")).members.find((m) => m.contact_id === member)!.avatar_url).toBe(`${media}/b.webp`);
    expect(await pgError(save(`https://x.supabase.co/storage/v1/object/public/media/${subId}/community/${admin.id}/c.webp`))).toBe("22023");
    expect(await pgError(save("http://example.com/me.png"))).toBe("22023");
    type Profile = { avatar_url: string | null; full_name: string };
    const profile = await withService(t.admin, async (tx) => (await tx.execute<{ p: Profile }>(sql`select app.student_profile(${subId}, ${member}) as p`))[0]!.p);
    expect(profile).toMatchObject({ avatar_url: `${media}/b.webp`, full_name: "Riya Shah" });
    expect(await pgError(as(u.owner, (tx) => tx.execute(sql`select app.student_save_avatar(${subId}, ${member}, null)`)))).toBe("42501");

    // The profile page: groups and courses both people are in, and posts where the viewer can read them.
    const group = (await one<{ id: string }>(
      sql`insert into communities (agency_id, sub_account_id, name, kind, status) values (${agencyId}, ${subId}, 'Riya only', 'group', 'published') returning id`,
    ))!.id;
    await t.admin.execute(sql`insert into community_members (agency_id, sub_account_id, community_id, contact_id) values (${agencyId}, ${subId}, ${group}, ${member})`);
    const channel = (cm: string) => one<{ id: string }>(sql`insert into community_channels (agency_id, sub_account_id, community_id, name) values (${agencyId}, ${subId}, ${cm}, 'General') returning id`);
    const post = async (cm: string, title: string) =>
      t.admin.execute(sql`insert into community_posts (agency_id, sub_account_id, community_id, channel_id, author_contact_id, title, body, like_count)
        values (${agencyId}, ${subId}, ${cm}, ${(await channel(cm))!.id}, ${member}, ${title}, 'Hello', 2)`);
    await post(general, "Hi all");
    await post(group, "Secret");
    type Details = Card & { communities: { id: string; kind: string }[]; courses: { id: string }[]; posts: { title: string; community_name: string }[]; post_count: number; likes_received: number };
    // Another member is the viewer (the team's portal identity is in every group).
    const viewer = (await one<{ id: string }>(
      sql`insert into contacts (agency_id, sub_account_id, first_name, last_name) values (${agencyId}, ${subId}, 'Dev', 'Rao') returning id`,
    ))!.id;
    await t.admin.execute(sql`insert into course_enrollments (agency_id, sub_account_id, course_id, contact_id) values (${agencyId}, ${subId}, ${liveCourse}, ${viewer})`);
    const seen = await withService(t.admin, async (tx) => (await tx.execute<{ c: Details }>(sql`select app.student_member(${subId}, ${viewer}, ${member}) as c`))[0]!.c);
    expect(seen.name).toBe("Riya Shah");
    // The main community first, then shared groups (the course's own group too); not the group only Riya is in.
    expect(seen.communities[0]!.id).toBe(general);
    expect(seen.communities.map((c) => c.id)).not.toContain(group);
    expect(seen.courses.map((c) => c.id)).toEqual([liveCourse]);
    expect(seen.posts.map((x) => x.title)).toEqual(["Hi all"]);
    expect(seen).toMatchObject({ post_count: 1, likes_received: 2 });
    // Their own page shows everything of theirs.
    const own = await withService(t.admin, async (tx) => (await tx.execute<{ c: Details }>(sql`select app.student_member(${subId}, ${member}, ${member}) as c`))[0]!.c);
    expect(own.communities[0]!.id).toBe(general);
    expect(own.communities.map((c) => c.id)).toContain(group);
    expect(own.post_count).toBe(2);
    // The team (MCP get_portal_member) sees all of it; outsiders are refused.
    const team = await as(u.owner, async (tx) => (await tx.execute<{ c: Details }>(sql`select app.team_member(${subId}, ${member}) as c`))[0]!.c);
    expect(team.communities.map((c) => c.id)).toContain(group);
    expect(team.posts.map((x) => x.title).sort()).toEqual(["Hi all", "Secret"]);
    expect(await pgError(as(u.outsider, (tx) => tx.execute(sql`select app.team_member(${subId}, ${member})`)))).toBe("42501");
    expect(await pgError(as(u.owner, (tx) => tx.execute(sql`select app.member_profile_details(${subId}, null, ${member})`)))).toBe("42501");

    await t.admin.execute(sql`delete from communities where id = ${group}`);
    await t.admin.execute(sql`delete from community_posts where author_contact_id = ${member}`);
    await t.admin.execute(sql`delete from community_channels where community_id = ${general} and name = 'General'`);
    await t.admin.execute(sql`delete from member_profiles where contact_id = ${member}`);
    await t.admin.execute(sql`delete from course_enrollments where contact_id in (${member}, ${viewer})`);
    await t.admin.execute(sql`delete from contacts where id in (${member}, ${viewer})`);
  });

  it("Members tab: headline and links on profiles, the old single link read as one (1162)", async () => {
    const admin = (await teamContact(u.admin))!;
    const member = (await one<{ id: string }>(
      sql`insert into contacts (agency_id, sub_account_id, first_name, last_name) values (${agencyId}, ${subId}, 'Asha', 'Iyer') returning id`,
    ))!.id;
    await t.admin.execute(sql`insert into course_enrollments (agency_id, sub_account_id, course_id, contact_id) values (${agencyId}, ${subId}, ${liveCourse}, ${member})`);
    type Card = { contact_id: string; headline: string | null; link: string | null; links: string[] };
    const card = async () =>
      (await withService(t.admin, async (tx) => (await tx.execute<{ c: Card }>(sql`select app.student_member(${subId}, ${admin.id}, ${member}) as c`))[0]!.c))!;
    const save = (headline: string | null, links: unknown) =>
      withService(t.admin, async (tx) => (await tx.execute<{ ok: boolean }>(sql`select app.student_save_about(${subId}, ${member}, ${headline}, ${JSON.stringify(links)}::jsonb) as ok`))[0]!.ok);

    // Nothing saved yet: no headline, no links.
    expect(await card()).toMatchObject({ headline: null, links: [] });
    // A profile saved before 1162 has only `link`: it reads as their one link.
    await withService(t.admin, (tx) => tx.execute(sql`select app.student_save_profile(${subId}, ${member}, 'Hi', 'https://old.example.com', true, true)`));
    expect((await card()).links).toEqual(["https://old.example.com"]);

    // Saving: spaces tidied, only web addresses kept, repeats dropped, at most 5; the first is also `link`.
    expect(
      await save("  Yoga   teacher in Pune ", ["https://a.example.com", "javascript:alert(1)", "https://a.example.com", 7, "http://b.example.com", "https://c.example.com", "https://d.example.com", "https://e.example.com", "https://f.example.com"]),
    ).toBe(true);
    const c = await card();
    expect(c.headline).toBe("Yoga teacher in Pune");
    expect(c.links).toEqual(["https://a.example.com", "http://b.example.com", "https://c.example.com", "https://d.example.com", "https://e.example.com"]);
    expect(c.link).toBe("https://a.example.com");
    // The Members tab searches headlines; My profile reads them back.
    const found = await withService(t.admin, async (tx) => (await tx.execute<{ d: { members: Card[] } }>(sql`select app.student_member_directory(${subId}, ${admin.id}, 'pune', 'all', 'name', 50, 0) as d`))[0]!.d);
    expect(found.members.map((m) => m.contact_id)).toEqual([member]);
    const profile = await withService(t.admin, async (tx) => (await tx.execute<{ p: Card }>(sql`select app.student_profile(${subId}, ${member}) as p`))[0]!.p);
    expect(profile).toMatchObject({ headline: "Yoga teacher in Pune", links: c.links });
    // Clearing: an empty headline and no links leave nothing to show.
    expect(await save("", [])).toBe(true);
    expect(await card()).toMatchObject({ headline: null, links: [], link: null });
    // Not a list, and not as a signed-in team member (only the server, after the signed student session).
    expect(await pgError(save("x", { a: 1 }))).toBe("22023");
    expect(await pgError(as(u.owner, (tx) => tx.execute(sql`select app.student_save_about(${subId}, ${member}, 'x', '[]'::jsonb)`)))).toBe("42501");
    // The table refuses a sixth link or a long headline written any other way.
    expect(await pgError(t.admin.execute(sql`update member_profiles set links = '["a","b","c","d","e","f"]'::jsonb where contact_id = ${member}`))).toBe("23514");
    expect(await pgError(t.admin.execute(sql`update member_profiles set headline = ${"x".repeat(81)} where contact_id = ${member}`))).toBe("23514");

    await t.admin.execute(sql`delete from member_profiles where contact_id = ${member}`);
    await t.admin.execute(sql`delete from course_enrollments where contact_id = ${member}`);
    await t.admin.execute(sql`delete from contacts where id = ${member}`);
  });

  it("profiles made only for the team don't count against the plan and aren't sent broadcasts; a linked customer still is", async () => {
    const admin = (await teamContact(u.admin))!;
    const owner = (await teamContact(u.owner))!;
    const linked = (await teamContact(u.user))!; // their contact was there before (source isn't "team")
    const total = (await one<{ n: number }>(sql`select count(*)::int as n from contacts where agency_id = ${agencyId}`))!.n;
    const usage = await as(u.owner, async (tx) => (await tx.execute<{ u: { contacts: number } }>(sql`select app.agency_usage(${agencyId}, now()) as u`))[0]!.u);
    expect(Number(usage.contacts)).toBe(total - 2);

    const b = (await one<{ id: string }>(
      sql`insert into broadcasts (agency_id, sub_account_id, name, subject, body) values (${agencyId}, ${subId}, 'News', 'Hi', 'Hello') returning id`,
    ))!.id;
    await as(u.owner, (tx) => tx.execute(sql`select app.start_broadcast(${b}, 'https://app.test', null, null)`));
    const to = (await q<{ contact_id: string }>(sql`select contact_id from broadcast_recipients where broadcast_id = ${b}`)).map((r) => r.contact_id);
    expect(to).toContain(linked.id);
    expect(to).not.toContain(admin.id);
    expect(to).not.toContain(owner.id);
  });

  it("losing access unlinks the contact and ends only the team's access; a purchase stays", async () => {
    const c = (await teamContact(u.user))!;
    // A payment for a course they had as the team makes it their own.
    await t.admin.execute(sql`select app.grant_course(${liveCourse}, ${c.id}, 'order')`);
    await t.admin.execute(sql`update sub_account_members set modules = '{contacts}' where user_id = ${u.user} and sub_account_id = ${subId}`);
    expect(await teamContact(u.user)).toBeUndefined();
    const after = await one<{ team_user_id: string | null; tags: string[] }>(sql`select team_user_id, tags from contacts where id = ${c.id}`);
    expect(after).toEqual({ team_user_id: null, tags: ["Lead"] });
    const e = await enrollments(c.id);
    expect(e.find((x) => x.course_id === liveCourse)).toMatchObject({ status: "active", source: "order" });
    expect(e.filter((x) => x.course_id !== liveCourse).every((x) => x.status === "revoked")).toBe(true);
    const members = await q<{ status: string; source: string }>(
      sql`select m.status, m.source from community_members m join communities cm on cm.id = m.community_id where m.contact_id = ${c.id} and cm.course_id is null`,
    );
    expect(members.every((m) => m.status === "removed")).toBe(true);
  });

  it("never the other way: a course or community member doesn't become someone on the team", async () => {
    const before = await one<{ m: number; p: number }>(sql`select (select count(*)::int from memberships) as m, (select count(*)::int from profiles) as p`);
    const [student] = [
      ...(await t.admin.execute<{ id: string }>(
        sql`insert into contacts (agency_id, sub_account_id, first_name, email) values (${agencyId}, ${subId}, 'Meera', 'meera@example.com') returning id`,
      )),
    ];
    await t.admin.execute(sql`select app.grant_course(${liveCourse}, ${student!.id}, 'order')`);
    await t.admin.execute(
      sql`insert into community_members (agency_id, sub_account_id, community_id, contact_id)
          select ${agencyId}, ${subId}, id, ${student!.id} from communities where sub_account_id = ${subId} and kind = 'general'`,
    );
    await withService(t.admin, (tx) => tx.execute(sql`select app.student_signed_in(${subId}, ${student!.id})`));
    const after = await one<{ m: number; p: number }>(sql`select (select count(*)::int from memberships) as m, (select count(*)::int from profiles) as p`);
    expect(after).toEqual(before);
    expect(await one(sql`select team_user_id from contacts where id = ${student!.id}`)).toEqual({ team_user_id: null });
    // Even with the same email as someone on the team without Courses or Community, a member stays just a member.
    await t.admin.execute(sql`update contacts set email = null where id = ${student!.id}`);
    const staffOnly = await t.createUser("staff.only@example.com");
    await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId: subId, userId: staffOnly, role: "user", modules: ["contacts"] });
    const [same] = [
      ...(await t.admin.execute<{ id: string }>(
        sql`insert into contacts (agency_id, sub_account_id, first_name, email) values (${agencyId}, ${subId}, 'Staff', 'staff.only@example.com') returning id`,
      )),
    ];
    expect(await one(sql`select team_user_id from contacts where id = ${same!.id}`)).toEqual({ team_user_id: null });
  });

  it("removing someone from the account unlinks them too", async () => {
    const c = (await teamContact(u.admin))!;
    await t.admin.execute(sql`delete from sub_account_members where user_id = ${u.admin} and sub_account_id = ${subId}`);
    expect(await teamContact(u.admin)).toBeUndefined();
    expect((await enrollments(c.id)).every((e) => e.status === "revoked")).toBe(true);
    // Adding them back links the same contact again.
    await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId: subId, userId: u.admin, role: "admin" });
    expect((await teamContact(u.admin))!.id).toBe(c.id);
    expect((await enrollments(c.id)).every((e) => e.status === "active" && e.source === "team")).toBe(true);
    expect((await runs(c.id))!.n).toBe(0);
  });
});
