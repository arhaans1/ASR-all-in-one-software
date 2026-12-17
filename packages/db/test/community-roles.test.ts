import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withService, withUser, type UserTx } from "../src/client";
import { subAccountMembers, subAccounts } from "../src/schema";
import { createTestDb, type TestDb } from "./helpers";

/**
 * Roles and moderation in the portal (0937/0938, docs/COMMUNITY.md "Roles and moderation"): the account's owner is
 * owner, other team contacts with "Moderate the community" are admins, the team can make a member a moderator of one
 * community, and owners, admins and moderators moderate in the portal through app.student_mod_*.
 */

let t: TestDb;
const u = {} as Record<"owner" | "admin" | "viewer", string>;
let agencyId: string;
let subId: string;
let general: string;
let group: string;
let channel: string;
let groupChannel: string;
let ownerC: string;
let adminC: string;
let viewerC: string;
let mod: string;
let member: string;
let other: string;

const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const svc = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const q = async <T = Record<string, unknown>>(query: ReturnType<typeof sql>) => [...(await t.admin.execute(query))] as T[];
const one = async <T = Record<string, unknown>>(query: ReturnType<typeof sql>) => (await q<T>(query))[0];
const call = async <T>(query: ReturnType<typeof sql>) => svc(async (tx) => (await tx.execute<{ r: T }>(sql`select ${query} as r`))[0]!.r);

async function pgError(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
    return undefined;
  } catch (e) {
    const err = e as { code?: string; cause?: { code?: string } };
    return err.cause?.code ?? err.code ?? "unknown";
  }
}

const teamContact = async (userId: string) => (await one<{ id: string }>(sql`select id from contacts where sub_account_id = ${subId} and team_user_id = ${userId}`))!.id;
async function newContact(email: string) {
  const id = (await one<{ id: string }>(sql`insert into contacts (agency_id, sub_account_id, first_name, email) values (${agencyId}, ${subId}, 'S', ${email}) returning id`))!.id;
  for (const c of [general, group]) {
    await t.admin.execute(sql`insert into community_members (agency_id, sub_account_id, community_id, contact_id) values (${agencyId}, ${subId}, ${c}, ${id})`);
  }
  return id;
}
async function post(communityId: string, channelId: string, author: { contact?: string; user?: string }, poll = false) {
  return (await one<{ id: string }>(
    sql`insert into community_posts (agency_id, sub_account_id, community_id, channel_id, author_contact_id, author_user_id, body, poll_options)
        values (${agencyId}, ${subId}, ${communityId}, ${channelId}, ${author.contact ?? null}, ${author.user ?? null}, 'Hello',
                ${poll ? sql`array['A','B']` : sql`null`}) returning id`,
  ))!.id;
}
const role = (communityId: string, contactId: string) => one<{ r: string | null }>(sql`select app.community_role(${communityId}, ${contactId}) as r`).then((x) => x!.r);

beforeAll(async () => {
  t = await createTestDb();
  u.owner = await t.createUser("owner@example.com");
  u.admin = await t.createUser("admin@example.com");
  u.viewer = await t.createUser("viewer@example.com");
  agencyId = await as(u.owner, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_agency('Agency', 'agency') as id`))[0]!.id);
  subId = await as(u.owner, async (tx) => (await tx.insert(subAccounts).values({ agencyId, name: "Client" }).returning())[0]!.id);
  general = (await one<{ id: string }>(sql`select app.ensure_general_community(${subId}) as id`))!.id;
  await t.admin.execute(sql`update communities set status = 'published' where id = ${general}`);
  group = (await one<{ id: string }>(
    sql`insert into communities (agency_id, sub_account_id, name, kind, status) values (${agencyId}, ${subId}, 'Mastermind', 'group', 'published') returning id`,
  ))!.id;
  channel = (await one<{ id: string }>(sql`select id from community_channels where community_id = ${general} and not team_only order by position limit 1`))?.id ??
    (await one<{ id: string }>(sql`insert into community_channels (agency_id, sub_account_id, community_id, name) values (${agencyId}, ${subId}, ${general}, 'general') returning id`))!.id;
  groupChannel = (await one<{ id: string }>(sql`select id from community_channels where community_id = ${group} order by position limit 1`))?.id ??
    (await one<{ id: string }>(sql`insert into community_channels (agency_id, sub_account_id, community_id, name) values (${agencyId}, ${subId}, ${group}, 'general') returning id`))!.id;
  await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId: subId, userId: u.admin, role: "admin" });
  await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId: subId, userId: u.viewer, role: "user", modules: ["community"] });
  ownerC = (await as(u.owner, async (tx) => (await tx.execute<{ id: string }>(sql`select app.team_portal_contact(${subId}) as id`))[0]!.id))!;
  adminC = await teamContact(u.admin);
  viewerC = await teamContact(u.viewer);
  mod = await newContact("mod@example.com");
  member = await newContact("member@example.com");
  other = await newContact("other@example.com");
});

afterAll(async () => {
  await t?.cleanup();
});

describe("community roles", () => {
  it("the owner is owner, admins are admin, other team contacts are team, members have none", async () => {
    expect(await role(general, ownerC)).toBe("owner");
    expect(await role(group, ownerC)).toBe("owner");
    expect(await role(group, adminC)).toBe("admin");
    const viewerCanModerate = (await one<{ r: boolean }>(sql`select app.user_can(${subId}, ${u.viewer}, 'community.moderate') as r`))!.r;
    expect(await role(group, viewerC)).toBe(viewerCanModerate ? "admin" : "team");
    expect(await role(group, member)).toBeNull();
  });

  it("RLS: the community module reads, moderators write; audited; anon and the portal can't touch it", async () => {
    await as(u.admin, (tx) =>
      tx.execute(sql`insert into community_roles (agency_id, sub_account_id, community_id, contact_id, role) values (${agencyId}, ${subId}, ${group}, ${mod}, 'moderator')`),
    );
    expect(await role(group, mod)).toBe("moderator");
    expect(await role(general, mod)).toBeNull();
    expect(await as(u.viewer, async (tx) => (await tx.execute(sql`select * from community_roles`)).length)).toBe(1);
    const viewerCanModerate = (await one<{ r: boolean }>(sql`select app.user_can(${subId}, ${u.viewer}, 'community.moderate') as r`))!.r;
    if (!viewerCanModerate) {
      expect(
        await pgError(as(u.viewer, (tx) => tx.execute(sql`insert into community_roles (agency_id, sub_account_id, community_id, contact_id) values (${agencyId}, ${subId}, ${general}, ${member})`))),
      ).toBe("42501");
    }
    expect(await pgError(t.admin.execute(sql`insert into community_roles (agency_id, sub_account_id, community_id, contact_id, role) values (${agencyId}, ${subId}, ${general}, ${member}, 'boss')`))).toBe("23514");
    const audit = await one<{ n: number }>(sql`select count(*)::int as n from audit_log where entity_type = 'community_roles'`);
    expect(audit!.n).toBeGreaterThan(0);
    const grants = await one<{ anon: boolean; authed: boolean }>(
      sql`select has_table_privilege('anon', 'community_roles', 'select') as anon,
                 has_function_privilege('authenticated', 'app.student_mod_delete_post(uuid, uuid, uuid)', 'execute') as authed`,
    );
    expect(grants).toEqual({ anon: false, authed: false });
  });

  it("the portal shows the viewer's role and the badges", async () => {
    const r = await call<{ me: string | null; roles: Record<string, string> }>(sql`app.student_community_roles(${subId}, ${mod}, ${group})`);
    expect(r.me).toBe("moderator");
    expect(r.roles[ownerC]).toBe("owner");
    expect(r.roles[adminC]).toBe("admin");
    expect(r.roles[mod]).toBe("moderator");
    expect(r.roles[member]).toBeUndefined();
    expect((await call<{ me: string | null }>(sql`app.student_community_roles(${subId}, ${mod}, ${general})`)).me).toBeNull();
    expect((await call<{ me: string | null }>(sql`app.student_community_roles(${subId}, ${member}, ${group})`)).me).toBeNull();
  });

  it("moderators pin, close polls and delete members' posts and comments, but not the team's", async () => {
    const p = await post(group, groupChannel, { contact: member });
    const pollPost = await post(group, groupChannel, { user: u.owner }, true);
    // A member can't moderate.
    expect(await call(sql`app.student_mod_pin(${subId}, ${other}, ${p}, true)`)).toBe(false);
    expect(await call(sql`app.student_mod_delete_post(${subId}, ${other}, ${p})`)).toBeNull();
    // A moderator of the group, not of the main community.
    expect(await call(sql`app.student_mod_pin(${subId}, ${mod}, ${p}, true)`)).toBe(true);
    expect((await one<{ pinned: boolean }>(sql`select pinned from community_posts where id = ${p}`))!.pinned).toBe(true);
    expect(await call(sql`app.student_mod_close_poll(${subId}, ${other}, ${pollPost}, true)`)).toBe(false);
    expect(await call(sql`app.student_mod_close_poll(${subId}, ${mod}, ${pollPost}, true)`)).toBe(true);
    expect((await one<{ closed: boolean }>(sql`select poll_closed_at is not null as closed from community_posts where id = ${pollPost}`))!.closed).toBe(true);
    expect(await call(sql`app.student_mod_close_poll(${subId}, ${mod}, ${p}, true)`)).toBe(false);
    const inGeneral = await post(general, channel, { contact: member });
    expect(await call(sql`app.student_mod_pin(${subId}, ${mod}, ${inGeneral}, true)`)).toBe(false);

    const comment = (await one<{ id: string }>(
      sql`insert into community_comments (agency_id, sub_account_id, post_id, author_contact_id, body) values (${agencyId}, ${subId}, ${p}, ${other}, 'Hi') returning id`,
    ))!.id;
    const teamComment = (await one<{ id: string }>(
      sql`insert into community_comments (agency_id, sub_account_id, post_id, author_contact_id, body) values (${agencyId}, ${subId}, ${p}, ${adminC}, 'Team here') returning id`,
    ))!.id;
    expect(await call(sql`app.student_mod_delete_comment(${subId}, ${mod}, ${teamComment})`)).toBe(false);
    expect(await call(sql`app.student_mod_delete_comment(${subId}, ${mod}, ${comment})`)).toBe(true);
    // Owners and admins can remove the team's too.
    expect(await call(sql`app.student_mod_delete_comment(${subId}, ${ownerC}, ${teamComment})`)).toBe(true);

    const teamPost = await post(group, groupChannel, { user: u.owner });
    const teamContactPost = await post(group, groupChannel, { contact: adminC });
    expect(await call(sql`app.student_mod_delete_post(${subId}, ${mod}, ${teamPost})`)).toBeNull();
    expect(await call(sql`app.student_mod_delete_post(${subId}, ${mod}, ${teamContactPost})`)).toBeNull();
    expect(await call(sql`app.student_mod_delete_post(${subId}, ${mod}, ${p})`)).toBe("");
    expect(await one(sql`select id from community_posts where id = ${p}`)).toBeUndefined();
    expect(await call(sql`app.student_mod_delete_post(${subId}, ${adminC}, ${teamPost})`)).toBe("");
  });

  it("moderators approve and decline waiting posts and join requests", async () => {
    const pending = async (body: string) =>
      (await one<{ id: string }>(
        sql`insert into community_pending_posts (agency_id, sub_account_id, community_id, channel_id, author_contact_id, body, image_url)
            values (${agencyId}, ${subId}, ${group}, ${groupChannel}, ${member}, ${body}, ${body === "img" ? "https://x/img.webp" : null}) returning id`,
      ))!.id;
    const a = await pending("approve me");
    const d = await pending("img");
    const outsider = (await one<{ id: string }>(sql`insert into contacts (agency_id, sub_account_id, first_name) values (${agencyId}, ${subId}, 'New') returning id`))!.id;
    const req = (await one<{ id: string }>(
      sql`insert into community_join_requests (agency_id, sub_account_id, community_id, contact_id) values (${agencyId}, ${subId}, ${group}, ${outsider}) returning id`,
    ))!.id;

    expect(await call(sql`app.student_mod_queue(${subId}, ${member}, ${group})`)).toBeNull();
    const queue = await call<{ posts: { id: string }[]; requests: { id: string }[] }>(sql`app.student_mod_queue(${subId}, ${mod}, ${group})`);
    expect(queue.posts.map((x) => x.id)).toEqual([a, d]);
    expect(queue.requests.map((x) => x.id)).toEqual([req]);

    expect(await call(sql`app.student_mod_decide_post(${subId}, ${member}, ${a}, true)`)).toBeNull();
    const ok = await call<{ ok: boolean; post_id: string }>(sql`app.student_mod_decide_post(${subId}, ${mod}, ${a}, true)`);
    expect((await one<{ body: string; author_contact_id: string }>(sql`select body, author_contact_id from community_posts where id = ${ok.post_id}`))).toEqual({
      body: "approve me",
      author_contact_id: member,
    });
    expect(await call(sql`app.student_mod_decide_post(${subId}, ${mod}, ${d}, false)`)).toEqual({ ok: true, image_url: "https://x/img.webp", images: [], files: [] });
    expect(await call(sql`app.student_mod_decide_post(${subId}, ${mod}, ${d}, false)`)).toBeNull();

    // With approval on, a moderator's own post goes straight up; a member's waits.
    await t.admin.execute(sql`update communities set post_approval = true where id = ${group}`);
    expect(await call<{ pending: boolean }>(sql`app.community_submit_post(${subId}, ${mod}, ${groupChannel}, null, 'From the mod', null)`)).toMatchObject({ pending: false });
    expect(await call<{ pending: boolean }>(sql`app.community_submit_post(${subId}, ${member}, ${groupChannel}, null, 'From a member', null)`)).toMatchObject({ pending: true });
    await t.admin.execute(sql`update communities set post_approval = false where id = ${group}`);
    expect(await call(sql`app.student_mod_decide_join(${subId}, ${member}, ${req}, true)`)).toBe(false);
    expect(await call(sql`app.student_mod_decide_join(${subId}, ${mod}, ${req}, true)`)).toBe(true);
    expect(await one(sql`select status, source from community_members where community_id = ${group} and contact_id = ${outsider}`)).toEqual({ status: "active", source: "join" });
  });

  it("a moderator who leaves the group can't moderate it any more; removing the role ends it too", async () => {
    const p = await post(group, groupChannel, { contact: member });
    await t.admin.execute(sql`update community_members set status = 'removed' where community_id = ${group} and contact_id = ${mod}`);
    expect(await call(sql`app.student_mod_pin(${subId}, ${mod}, ${p}, true)`)).toBe(false);
    await t.admin.execute(sql`update community_members set status = 'active' where community_id = ${group} and contact_id = ${mod}`);
    expect(await call(sql`app.student_mod_pin(${subId}, ${mod}, ${p}, true)`)).toBe(true);
    await as(u.admin, (tx) => tx.execute(sql`delete from community_roles where contact_id = ${mod}`));
    expect(await call(sql`app.student_mod_pin(${subId}, ${mod}, ${p}, false)`)).toBe(false);
  });
});
