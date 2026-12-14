import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withUser } from "../src/client";
import { subAccounts } from "../src/schema";
import { createTestDb, type TestDb } from "./helpers";

/** Sorting the feed and older posts (1156, docs/COMMUNITY.md "Sorting and older posts"): the portal's paged read. */

let t: TestDb;
let agencyId: string;
let subId: string;
let groupId: string;
let channelId: string;
let otherChannel: string;
let student: string;
let outsider: string;
const posts: Record<string, string> = {};

type Feed = { sort: string; offset: number; has_more: boolean; posts: { id: string; pinned: boolean; active_at: string | null }[] };
const one = async <T = Record<string, unknown>>(query: ReturnType<typeof sql>) => [...(await t.admin.execute(query))][0] as T;
const page = async (sort: string | null, offset: number, limit: number, contact = student, channel: string | null = null) =>
  (await one<{ f: Feed | null }>(sql`select app.community_feed_page(${subId}, ${contact}, ${groupId}, ${channel}::uuid, ${sort}, ${offset}::int, ${limit}::int) as f`)).f;
const names = (f: Feed | null) => f!.posts.map((p) => Object.keys(posts).find((k) => posts[k] === p.id));

beforeAll(async () => {
  t = await createTestDb();
  const owner = await t.createUser("owner@example.com");
  agencyId = await withUser(t.admin, { sub: owner }, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_agency('Agency', 'agency') as id`))[0]!.id);
  subId = await withUser(t.admin, { sub: owner }, async (tx) => (await tx.insert(subAccounts).values({ agencyId, name: "Client" }).returning())[0]!.id);
  groupId = (await one<{ id: string }>(sql`insert into communities (agency_id, sub_account_id, name, kind, status) values (${agencyId}, ${subId}, 'Circle', 'group', 'published') returning id`)).id;
  channelId = (await one<{ id: string }>(sql`insert into community_channels (agency_id, sub_account_id, community_id, name) values (${agencyId}, ${subId}, ${groupId}, 'Wins') returning id`)).id;
  otherChannel = (await one<{ id: string }>(sql`insert into community_channels (agency_id, sub_account_id, community_id, name) values (${agencyId}, ${subId}, ${groupId}, 'Questions') returning id`)).id;
  student = (await one<{ id: string }>(sql`insert into contacts (agency_id, sub_account_id, email) values (${agencyId}, ${subId}, 'asha@example.com') returning id`)).id;
  outsider = (await one<{ id: string }>(sql`insert into contacts (agency_id, sub_account_id, email) values (${agencyId}, ${subId}, 'ravi@example.com') returning id`)).id;
  await t.admin.execute(sql`insert into community_members (agency_id, sub_account_id, community_id, contact_id) values (${agencyId}, ${subId}, ${groupId}, ${student})`);
  // a: oldest, pinned. b: most liked. c: old but with the latest comment. d, e: newest (e in another channel).
  const add = async (key: string, hoursAgo: number, likes: number, pinned = false, channel = channelId) => {
    posts[key] = (await one<{ id: string }>(sql`insert into community_posts (agency_id, sub_account_id, community_id, channel_id, author_contact_id, body, pinned, created_at)
      values (${agencyId}, ${subId}, ${groupId}, ${channel}, ${student}, ${key}, ${pinned}, now() - make_interval(hours => ${hoursAgo})) returning id`)).id;
    await t.admin.execute(sql`update community_posts set like_count = ${likes} where id = ${posts[key]}`);
  };
  await add("a", 50, 0, true);
  await add("b", 40, 9);
  await add("c", 30, 1);
  await add("d", 2, 3);
  await add("e", 1, 0, false, otherChannel);
  await t.admin.execute(sql`insert into community_comments (agency_id, sub_account_id, post_id, author_contact_id, body, created_at) values (${agencyId}, ${subId}, ${posts.c}, ${student}, 'still going', now() - interval '10 minutes')`);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("community feed pages", () => {
  it("sorts by newest (pinned first), latest activity and most likes", async () => {
    expect(names(await page("new", 0, 10))).toEqual(["a", "e", "d", "c", "b"]);
    expect(names(await page("active", 0, 10))).toEqual(["a", "c", "e", "d", "b"]);
    const top = await page("top", 0, 10);
    expect(names(top)).toEqual(["b", "d", "c", "e", "a"]);
    expect(top!.sort).toBe("top");
    // Unknown sorts are the newest first; active_at is only filled for the activity sort.
    const odd = await page("hot'; drop table x", 0, 10);
    expect(odd!.sort).toBe("new");
    expect(odd!.posts.every((p) => p.active_at === null)).toBe(true);
    const active = await page("active", 0, 10);
    expect(new Date(active!.posts.find((p) => p.id === posts.c)!.active_at!).getTime()).toBeGreaterThan(Date.now() - 3_600_000);
  });

  it("pages without overlap and says whether more follow", async () => {
    const first = await page("new", 0, 2);
    const second = await page("new", 2, 2);
    const third = await page("new", 4, 2);
    expect([first, second, third].map((f) => f!.has_more)).toEqual([true, true, false]);
    expect([...names(first), ...names(second), ...names(third)]).toEqual(["a", "e", "d", "c", "b"]);
    expect(third!.offset).toBe(4);
    expect((await page("new", 50, 2))!.posts).toEqual([]);
    // Bad numbers are clamped: negative offset is 0, limit at least 1 and at most 100.
    const clamped = await page(null, -5, 0);
    expect(clamped!.offset).toBe(0);
    expect(clamped!.posts).toHaveLength(1);
  });

  it("keeps the channel filter, the old function's answer and membership", async () => {
    expect(names(await page("top", 0, 10, student, otherChannel))).toEqual(["e"]);
    const old = (await one<{ f: Feed }>(sql`select app.community_feed(${subId}, ${student}, ${groupId}, null, 3) as f`)).f;
    expect(names(old)).toEqual(["a", "e", "d"]);
    expect(old.has_more).toBe(true);
    expect(await page("new", 0, 10, outsider)).toBeNull();
  });

  it("is for the server only", async () => {
    const rows = await t.admin.execute<{ role: string; ok: boolean }>(sql`select r as role, has_function_privilege(r, 'app.community_feed_page(uuid,uuid,uuid,uuid,text,int,int)', 'execute') as ok
      from unnest(array['anon', 'authenticated', 'app_service']) r`);
    expect(Object.fromEntries([...rows].map((r) => [r.role, r.ok]))).toEqual({ anon: false, authenticated: false, app_service: true });
  });
});
