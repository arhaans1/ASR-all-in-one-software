import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withUser, type UserTx } from "../src/client";
import { subAccountMembers, subAccounts } from "../src/schema";
import { createTestDb, type TestDb } from "./helpers";

/**
 * "Post as" and "Change author" (1496): owners and admins write team posts, comments and scheduled posts as anyone on
 * the account's team, move one item or everything a person wrote to someone else (with a count-only preview), and
 * every change is in the activity log. Nobody else can, nothing else about the post changes, and no points move.
 */

let t: TestDb;
const u = {} as Record<"owner" | "staff" | "stranger", string>;
let agencyId: string;
let subId: string;
let general: string;
let group: string;
let channel: string;
let groupChannel: string;

const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const q = async <T = Record<string, unknown>>(query: ReturnType<typeof sql>) => [...(await t.admin.execute(query))] as T[];
const one = async <T = Record<string, unknown>>(query: ReturnType<typeof sql>) => (await q<T>(query))[0];
const id = async (query: ReturnType<typeof sql>) => (await one<{ id: string }>(query))!.id;
const asRow = async <T>(userId: string, query: ReturnType<typeof sql>) => as(userId, async (tx) => (await tx.execute<{ r: T }>(sql`select ${query} as r`))[0]!.r);

async function pgError(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
    return undefined;
  } catch (e) {
    const err = e as { code?: string; cause?: { code?: string } };
    return err.cause?.code ?? err.code ?? "unknown";
  }
}

const teamPost = (by: string, author: string, community = general, ch = channel) =>
  as(by, async (tx) => (await tx.execute<{ id: string }>(sql`insert into community_posts (agency_id, sub_account_id, community_id, channel_id, author_user_id, body)
    values (${agencyId}, ${subId}, ${community}, ${ch}, ${author}, 'Hello') returning id`))[0]!.id);
const teamComment = (by: string, author: string, postId: string) =>
  as(by, async (tx) => (await tx.execute<{ id: string }>(sql`insert into community_comments (agency_id, sub_account_id, post_id, author_user_id, body)
    values (${agencyId}, ${subId}, ${postId}, ${author}, 'Nice') returning id`))[0]!.id);
const scheduled = (by: string, author: string, community = general, ch = channel) =>
  as(by, async (tx) => (await tx.execute<{ id: string }>(sql`insert into community_scheduled_posts (agency_id, sub_account_id, community_id, channel_id, author_user_id, body, publish_at)
    values (${agencyId}, ${subId}, ${community}, ${ch}, ${author}, 'Later', now() + interval '1 day') returning id`))[0]!.id);

beforeAll(async () => {
  t = await createTestDb();
  u.owner = await t.createUser("pa-owner@example.com");
  u.staff = await t.createUser("pa-staff@example.com");
  u.stranger = await t.createUser("pa-stranger@example.com");
  agencyId = await as(u.owner, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_agency('Agency', 'pa-agency') as id`))[0]!.id);
  subId = await as(u.owner, async (tx) => (await tx.insert(subAccounts).values({ agencyId, name: "Client" }).returning())[0]!.id);
  await as(u.stranger, (tx) => tx.execute(sql`select app.create_agency('Other', 'pa-other')`));
  await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId: subId, userId: u.staff, role: "user", modules: ["community"] });
  await t.admin.execute(sql`update profiles set full_name = 'Olivia Owner' where id = ${u.owner}`);
  await t.admin.execute(sql`update profiles set full_name = 'Sam Staff' where id = ${u.staff}`);
  general = (await one<{ id: string }>(sql`select app.ensure_general_community(${subId}) as id`))!.id;
  group = await id(sql`insert into communities (agency_id, sub_account_id, portal_id, name, kind) select agency_id, sub_account_id, portal_id, 'Group', 'group' from communities where id = ${general} returning id`);
  channel = await id(sql`insert into community_channels (agency_id, sub_account_id, community_id, name) values (${agencyId}, ${subId}, ${general}, 'chat') returning id`);
  groupChannel = await id(sql`insert into community_channels (agency_id, sub_account_id, community_id, name) values (${agencyId}, ${subId}, ${group}, 'chat') returning id`);
}, 120_000);

afterAll(async () => {
  await t?.cleanup();
});

describe("post as", () => {
  it("the staff member here isn't an owner or admin", async () => {
    expect(await asRow<boolean>(u.staff, sql`app.can_manage_sub_account(${subId}::uuid)`)).toBe(false);
    expect(await asRow<boolean>(u.owner, sql`app.can_manage_sub_account(${subId}::uuid)`)).toBe(true);
  });

  it("owners and admins post, comment and schedule as anyone on the team", async () => {
    const p = await teamPost(u.owner, u.staff);
    expect((await one<{ a: string }>(sql`select author_user_id as a from community_posts where id = ${p}`))!.a).toBe(u.staff);
    const c = await teamComment(u.owner, u.staff, p);
    expect((await one<{ a: string }>(sql`select author_user_id as a from community_comments where id = ${c}`))!.a).toBe(u.staff);
    const s = await scheduled(u.owner, u.staff);
    expect((await one<{ a: string }>(sql`select author_user_id as a from community_scheduled_posts where id = ${s}`))!.a).toBe(u.staff);
  });

  it("nobody posts as someone off the team; staff only ever post as themselves", async () => {
    expect(await pgError(teamPost(u.owner, u.stranger))).toBe("42501");
    expect(await pgError(teamPost(u.staff, u.owner))).toBe("42501");
    const p = await teamPost(u.staff, u.staff);
    expect(await pgError(teamComment(u.staff, u.owner, p))).toBe("42501");
    expect(await pgError(scheduled(u.staff, u.owner))).toBe("42501");
    // A writer or moderator can move their scheduled post, but not hand it to someone else.
    const s = await scheduled(u.staff, u.staff);
    expect(await pgError(as(u.staff, (tx) => tx.execute(sql`update community_scheduled_posts set author_user_id = ${u.owner} where id = ${s}`)))).toBe("42501");
    await as(u.staff, (tx) => tx.execute(sql`update community_scheduled_posts set publish_at = now() + interval '2 days' where id = ${s}`));
  });
});

describe("change author", () => {
  it("changes only the author of a post, a comment and a scheduled post, and logs who changed what", async () => {
    const p = await teamPost(u.owner, u.owner);
    await t.admin.execute(sql`update community_posts set pinned = true, created_at = now() - interval '3 days' where id = ${p}`);
    const c = await teamComment(u.owner, u.owner, p);
    const before = await one(sql`select title, body, image_url, pinned, created_at, like_count, comment_count, channel_id from community_posts where id = ${p}`);
    const points = await one<{ n: number }>(sql`select count(*)::int as n from community_points_ledger where sub_account_id = ${subId}`);

    const r = await asRow<{ changed: boolean; from_user_id: string; to_user_id: string }>(u.owner, sql`app.community_change_author(${subId}::uuid, 'post', ${p}::uuid, ${u.staff}::uuid)`);
    expect(r).toEqual({ changed: true, from_user_id: u.owner, to_user_id: u.staff });
    expect(await one(sql`select title, body, image_url, pinned, created_at, like_count, comment_count, channel_id from community_posts where id = ${p}`)).toEqual(before);
    expect((await one<{ a: string }>(sql`select author_user_id as a from community_posts where id = ${p}`))!.a).toBe(u.staff);
    await asRow(u.owner, sql`app.community_change_author(${subId}::uuid, 'comment', ${c}::uuid, ${u.staff}::uuid)`);
    expect((await one<{ a: string }>(sql`select author_user_id as a from community_comments where id = ${c}`))!.a).toBe(u.staff);
    const s = await scheduled(u.owner, u.owner);
    const at = (await one<{ at: Date }>(sql`select publish_at as at from community_scheduled_posts where id = ${s}`))!.at;
    await asRow(u.owner, sql`app.community_change_author(${subId}::uuid, 'scheduled', ${s}::uuid, ${u.staff}::uuid)`);
    expect(await one(sql`select author_user_id as a, publish_at as at from community_scheduled_posts where id = ${s}`)).toEqual({ a: u.staff, at });
    // Already by them: nothing changes.
    expect(await asRow(u.owner, sql`app.community_change_author(${subId}::uuid, 'post', ${p}::uuid, ${u.staff}::uuid)`)).toMatchObject({ changed: false });

    expect((await one<{ n: number }>(sql`select count(*)::int as n from community_points_ledger where sub_account_id = ${subId}`))!.n).toBe(points!.n);
    const log = await q<{ entity_type: string; label: string; actor: string; to: string }>(sql`
      select entity_type, metadata->>'label' as label, actor_user_id as actor, metadata->>'to_user_id' as to from audit_log
      where entity_id in (${p}, ${c}, ${s}) and metadata ? 'label' order by entity_type`);
    expect(log).toEqual([
      { entity_type: "community_comments", label: "Author: Olivia Owner → Sam Staff", actor: u.owner, to: u.staff },
      { entity_type: "community_posts", label: "Author: Olivia Owner → Sam Staff", actor: u.owner, to: u.staff },
      { entity_type: "community_scheduled_posts", label: "Author: Olivia Owner → Sam Staff", actor: u.owner, to: u.staff },
    ]);
  });

  it("only owners and admins, only to the team, and never a member's post", async () => {
    const p = await teamPost(u.owner, u.owner);
    expect(await pgError(asRow(u.staff, sql`app.community_change_author(${subId}::uuid, 'post', ${p}::uuid, ${u.staff}::uuid)`))).toBe("42501");
    expect(await pgError(asRow(u.stranger, sql`app.community_change_author(${subId}::uuid, 'post', ${p}::uuid, ${u.stranger}::uuid)`))).toBe("42501");
    expect(await pgError(asRow(u.owner, sql`app.community_change_author(${subId}::uuid, 'post', ${p}::uuid, ${u.stranger}::uuid)`))).toBe("22023");
    const contact = await id(sql`insert into contacts (agency_id, sub_account_id, first_name, email) values (${agencyId}, ${subId}, 'Mia', 'mia@example.com') returning id`);
    await t.admin.execute(sql`insert into community_members (agency_id, sub_account_id, community_id, contact_id) values (${agencyId}, ${subId}, ${general}, ${contact})`);
    const mp = await id(sql`insert into community_posts (agency_id, sub_account_id, community_id, channel_id, author_contact_id, body) values (${agencyId}, ${subId}, ${general}, ${channel}, ${contact}, 'Mine') returning id`);
    expect(await pgError(asRow(u.owner, sql`app.community_change_author(${subId}::uuid, 'post', ${mp}::uuid, ${u.owner}::uuid)`))).toBe("22023");
    expect(await pgError(asRow(u.owner, sql`app.community_change_author(${subId}::uuid, 'post', gen_random_uuid(), ${u.owner}::uuid)`))).toBe("P0002");
    // The table itself still won't take an author change from anyone.
    expect(await pgError(as(u.owner, (tx) => tx.execute(sql`update community_posts set author_user_id = ${u.staff} where id = ${p}`)))).toBe("42501");
  });
});

describe("transfer posts", () => {
  it("previews the exact counts, then moves everything one person wrote (whole account or one community)", async () => {
    await t.admin.execute(sql`delete from community_posts where sub_account_id = ${subId}`);
    await t.admin.execute(sql`delete from community_scheduled_posts where sub_account_id = ${subId}`);
    const p1 = await teamPost(u.owner, u.staff);
    await teamPost(u.owner, u.staff, group, groupChannel);
    await teamComment(u.owner, u.staff, p1);
    await scheduled(u.owner, u.staff, group, groupChannel);
    await teamPost(u.owner, u.owner); // someone else's: never moves

    const transfer = (preview: boolean, community: string | null = null, by = u.owner) =>
      asRow<{ posts: number; replies: number; scheduled: number; moved: boolean }>(by,
        sql`app.community_transfer_posts(${subId}::uuid, ${u.staff}::uuid, ${u.owner}::uuid, ${community}::uuid, ${preview})`);
    expect(await pgError(transfer(true, null, u.staff))).toBe("42501");
    expect(await transfer(true)).toEqual({ posts: 2, replies: 1, scheduled: 1, moved: false });
    expect(await transfer(true, group)).toEqual({ posts: 1, replies: 0, scheduled: 1, moved: false });
    // Previews change nothing.
    expect((await one<{ n: number }>(sql`select count(*)::int as n from community_posts where author_user_id = ${u.staff}`))!.n).toBe(2);

    expect(await transfer(false, group)).toEqual({ posts: 1, replies: 0, scheduled: 1, moved: true });
    expect(await transfer(true)).toEqual({ posts: 1, replies: 1, scheduled: 0, moved: false });
    expect(await transfer(false)).toEqual({ posts: 1, replies: 1, scheduled: 0, moved: true });
    expect(await transfer(true)).toEqual({ posts: 0, replies: 0, scheduled: 0, moved: false });
    expect((await one<{ n: number }>(sql`select count(*)::int as n from community_posts where sub_account_id = ${subId} and author_user_id = ${u.owner}`))!.n).toBe(3);

    const log = await q<{ label: string; entity: string | null }>(sql`
      select metadata->>'label' as label, entity_id as entity from audit_log where entity_type = 'community_author_transfers' and sub_account_id = ${subId} order by created_at, id`);
    expect(log).toEqual([
      { label: "Sam Staff → Olivia Owner: 1 post, 0 comments and replies, 1 scheduled post in Group", entity: group },
      { label: "Sam Staff → Olivia Owner: 1 post, 1 comment or reply, 0 scheduled posts (whole account)", entity: null },
    ]);
  });

  it("refuses the same person twice, someone off the team, or another account's community", async () => {
    expect(await pgError(asRow(u.owner, sql`app.community_transfer_posts(${subId}::uuid, ${u.owner}::uuid, ${u.owner}::uuid, null, true)`))).toBe("22023");
    expect(await pgError(asRow(u.owner, sql`app.community_transfer_posts(${subId}::uuid, ${u.owner}::uuid, ${u.stranger}::uuid, null, true)`))).toBe("22023");
    expect(await pgError(asRow(u.owner, sql`app.community_transfer_posts(${subId}::uuid, ${u.staff}::uuid, ${u.owner}::uuid, gen_random_uuid(), true)`))).toBe("P0002");
  });
});
