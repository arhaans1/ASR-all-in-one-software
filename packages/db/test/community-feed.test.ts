import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withService, withUser, type UserTx } from "../src/client";
import { subAccountMembers, subAccounts } from "../src/schema";
import { createTestDb, type TestDb } from "./helpers";

/**
 * Community Phase 2 (1443-1445, docs/COMMUNITY.md "Rich posts"): reactions kept in step with likes, images, files,
 * link cards and tags on posts, member polls with several answers, reports, hiding, saved posts and the new search.
 * Members reach all of it through app.* functions that only app_service may call; the team reads with RLS.
 */

let t: TestDb;
const u = {} as Record<"owner" | "viewer" | "outsider", string>;
let agencyId: string;
let subId: string;
let otherSub: string;
let portalId: string;
let general: string;
let group: string;
let locked: string;
let channel: string;
let groupChannel: string;
let lockedChannel: string;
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
async function pgMessage(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
    return undefined;
  } catch (e) {
    const err = e as { message?: string; cause?: { message?: string } };
    return err.cause?.message ?? err.message;
  }
}

async function newContact(email: string, communities: string[]) {
  const id = (await one<{ id: string }>(sql`insert into contacts (agency_id, sub_account_id, first_name, email) values (${agencyId}, ${subId}, 'S', ${email}) returning id`))!.id;
  for (const c of communities) {
    await t.admin.execute(sql`insert into community_members (agency_id, sub_account_id, community_id, contact_id) values (${agencyId}, ${subId}, ${c}, ${id})`);
  }
  return id;
}
async function post(communityId: string, channelId: string, author: { contact?: string; user?: string }, body = "Hello") {
  return (await one<{ id: string }>(
    sql`insert into community_posts (agency_id, sub_account_id, community_id, channel_id, author_contact_id, author_user_id, body)
        values (${agencyId}, ${subId}, ${communityId}, ${channelId}, ${author.contact ?? null}, ${author.user ?? null}, ${body}) returning id`,
  ))!.id;
}
async function comment(postId: string, author: string, body = "Nice") {
  return (await one<{ id: string }>(
    sql`insert into community_comments (agency_id, sub_account_id, post_id, author_contact_id, body) values (${agencyId}, ${subId}, ${postId}, ${author}, ${body}) returning id`,
  ))!.id;
}
async function channelOf(communityId: string) {
  return (
    (await one<{ id: string }>(sql`select id from community_channels where community_id = ${communityId} and not team_only order by position limit 1`))?.id ??
    (await one<{ id: string }>(
      sql`insert into community_channels (agency_id, sub_account_id, community_id, name) values (${agencyId}, ${subId}, ${communityId}, 'general') returning id`,
    ))!.id
  );
}
const imageUrl = (contact: string, n = 1) => `https://x.supabase.co/storage/v1/object/public/media/${subId}/community/${contact}/${String(n).padStart(8, "0")}-0000-4000-8000-000000000000.webp`;
const filePath = (contact: string, n = 1) => `${subId}/${contact}/${String(n).padStart(8, "0")}-0000-4000-8000-000000000000.pdf`;
type Feed = { posts: { id: string; reactions: { total: number; mine: string | null; top: string[] }; saved: boolean; tags: { slug: string }[]; media: { id: string; kind: string; url: string | null }[] }[]; is_moderator: boolean };
const feed = (contact: string, community: string, filters: Record<string, unknown> = {}) =>
  call<Feed | null>(sql`app.community_feed_page_v2(${subId}, ${contact}, ${community}, null, 'new', 0, 50, ${JSON.stringify(filters)}::jsonb)`);
const ids = (f: Feed | null) => (f?.posts ?? []).map((p) => p.id);

beforeAll(async () => {
  t = await createTestDb();
  u.owner = await t.createUser("owner@example.com");
  u.viewer = await t.createUser("viewer@example.com");
  u.outsider = await t.createUser("outsider@example.com");
  agencyId = await as(u.owner, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_agency('Agency', 'agency') as id`))[0]!.id);
  subId = await as(u.owner, async (tx) => (await tx.insert(subAccounts).values({ agencyId, name: "Client" }).returning())[0]!.id);
  otherSub = await as(u.owner, async (tx) => (await tx.insert(subAccounts).values({ agencyId, name: "Other" }).returning())[0]!.id);
  general = (await one<{ id: string }>(sql`select app.ensure_general_community(${subId}) as id`))!.id;
  await t.admin.execute(sql`update communities set status = 'published' where id = ${general}`);
  portalId = (await one<{ p: string }>(sql`select portal_id as p from communities where id = ${general}`))!.p;
  group = (await one<{ id: string }>(
    sql`insert into communities (agency_id, sub_account_id, name, kind, status) values (${agencyId}, ${subId}, 'Mastermind', 'group', 'published') returning id`,
  ))!.id;
  locked = (await one<{ id: string }>(
    sql`insert into communities (agency_id, sub_account_id, name, kind, status) values (${agencyId}, ${subId}, 'Inner circle', 'group', 'published') returning id`,
  ))!.id;
  channel = await channelOf(general);
  groupChannel = await channelOf(group);
  lockedChannel = await channelOf(locked);
  await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId: subId, userId: u.viewer, role: "user", modules: ["community"] });
  await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId: otherSub, userId: u.outsider, role: "admin" });
  mod = await newContact("mod@example.com", [general, group]);
  member = await newContact("member@example.com", [general, group]);
  other = await newContact("other@example.com", [general]);
  await t.admin.execute(sql`insert into community_roles (agency_id, sub_account_id, community_id, contact_id, role) values (${agencyId}, ${subId}, ${general}, ${mod}, 'moderator')`);
  await t.admin.execute(sql`insert into community_roles (agency_id, sub_account_id, community_id, contact_id, role) values (${agencyId}, ${subId}, ${group}, ${mod}, 'moderator')`);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("community feed (phase 2)", () => {
  it("anon gets nothing; the portal functions are app_service's only", async () => {
    const tables = [
      "community_post_media", "community_post_links", "community_tags", "community_post_tags", "community_reactions", "community_reports",
      "community_hidden_posts", "community_saved_posts", "community_moderation_hides", "community_post_stats", "community_poll_settings",
      "community_poll_choices", "community_pending_post_extras", "community_feed_settings",
    ];
    for (const tb of tables) {
      const r = await one<{ s: boolean; i: boolean; rls: boolean }>(
        sql`select has_table_privilege('anon', ${tb}, 'select') as s, has_table_privilege('anon', ${tb}, 'insert') as i,
                   (select relrowsecurity from pg_class where oid = ${tb}::regclass) as rls`,
      );
      expect({ tb, ...r }).toEqual({ tb, s: false, i: false, rls: true });
    }
    for (const fn of [
      "app.community_react(uuid, uuid, text, uuid, text)", "app.community_submit_rich_post(uuid, uuid, uuid, text, text, jsonb)",
      "app.student_search_v2(uuid, uuid, text, jsonb)", "app.community_feed_page_v2(uuid, uuid, uuid, uuid, text, integer, integer, jsonb)",
      "app.student_post_file(uuid, uuid, uuid)", "app.community_report(uuid, uuid, text, uuid, text, text)", "app.student_saved_posts(uuid, uuid, integer, integer)",
    ]) {
      const r = await one<{ anon: boolean; authed: boolean; svc: boolean }>(
        sql`select has_function_privilege('anon', ${fn}, 'execute') as anon, has_function_privilege('authenticated', ${fn}, 'execute') as authed,
                   has_function_privilege('app_service', ${fn}, 'execute') as svc`,
      );
      expect({ fn, ...r }).toEqual({ fn, anon: false, authed: false, svc: true });
    }
  });

  it("reactions and likes stay in step, both ways; one reaction per member", async () => {
    const p = await post(general, channel, { contact: other });
    // A like from the old portal makes a heart reaction.
    await t.admin.execute(sql`insert into community_likes (agency_id, sub_account_id, post_id, contact_id) values (${agencyId}, ${subId}, ${p}, ${member})`);
    expect(await one(sql`select emoji from community_reactions where post_id = ${p} and contact_id = ${member}`)).toEqual({ emoji: "like" });
    // Changing it to another emoji takes the like away; the count follows.
    let s = await call<{ total: number; mine: string; counts: Record<string, number> }>(sql`app.community_react(${subId}, ${member}, 'post', ${p}, 'celebrate')`);
    expect(s).toMatchObject({ total: 1, mine: "celebrate", counts: { celebrate: 1 } });
    expect(await one(sql`select like_count from community_posts where id = ${p}`)).toEqual({ like_count: 0 });
    expect((await q(sql`select 1 from community_likes where post_id = ${p}`)).length).toBe(0);
    // A heart writes the like row; the same emoji again takes it back.
    s = await call(sql`app.community_react(${subId}, ${member}, 'post', ${p}, 'like')`);
    expect(s.mine).toBe("like");
    expect(await one(sql`select like_count from community_posts where id = ${p}`)).toEqual({ like_count: 1 });
    s = await call(sql`app.community_react(${subId}, ${member}, 'post', ${p}, 'like')`);
    expect(s).toMatchObject({ total: 0, mine: null });
    expect(await one(sql`select like_count from community_posts where id = ${p}`)).toEqual({ like_count: 0 });
    // Unliking in the old portal removes the heart.
    await t.admin.execute(sql`insert into community_likes (agency_id, sub_account_id, post_id, contact_id) values (${agencyId}, ${subId}, ${p}, ${other})`);
    await t.admin.execute(sql`delete from community_likes where post_id = ${p} and contact_id = ${other}`);
    expect((await q(sql`select 1 from community_reactions where post_id = ${p}`)).length).toBe(0);
    // Comments too.
    const c = await comment(p, other);
    await call(sql`app.community_react(${subId}, ${member}, 'comment', ${c}, 'like')`);
    expect(await one(sql`select like_count from community_comments where id = ${c}`)).toEqual({ like_count: 1 });
    await call(sql`app.community_react(${subId}, ${member}, 'comment', ${c}, 'laugh')`);
    expect(await one(sql`select like_count from community_comments where id = ${c}`)).toEqual({ like_count: 0 });
    // Only known emoji; never someone outside the community; one row per member.
    expect(await pgError(call(sql`app.community_react(${subId}, ${member}, 'post', ${p}, 'angry')`))).toBe("22023");
    const outsider = await newContact("x@example.com", []);
    expect(await call(sql`app.community_react(${subId}, ${outsider}, 'post', ${p}, 'love')`)).toBeNull();
    await call(sql`app.community_react(${subId}, ${member}, 'post', ${p}, 'love')`);
    await call(sql`app.community_react(${subId}, ${other}, 'post', ${p}, 'love')`);
    expect(await pgError(t.admin.execute(sql`insert into community_reactions (agency_id, sub_account_id, post_id, contact_id, emoji) values (${agencyId}, ${subId}, ${p}, ${member}, 'like')`))).toBe("23505");
    const who = await call<{ emoji: string; contact_id: string }[]>(sql`app.community_reactors(${subId}, ${mod}, 'post', ${p})`);
    expect(who.map((w) => w.contact_id).sort()).toEqual([member, other].sort());
    // The team reads reactions but never writes them.
    expect(await as(u.viewer, async (tx) => (await tx.execute(sql`select 1 from community_reactions where post_id = ${p}`)).length)).toBe(2);
    expect(await pgError(as(u.owner, (tx) => tx.execute(sql`delete from community_reactions where post_id = ${p}`)))).toBe("42501");
    expect(await as(u.outsider, async (tx) => (await tx.execute(sql`select 1 from community_reactions`)).length)).toBe(0);
  });

  it("rich posts: images (10), files (5), link card, tags (3) and a member poll; checked in the database", async () => {
    const tags: string[] = [];
    for (const name of ["Wins", "Questions", "Ideas", "Help"]) {
      tags.push((await as(u.owner, async (tx) => (await tx.execute<{ id: string }>(
        sql`insert into community_tags (agency_id, sub_account_id, portal_id, name, slug) values (${agencyId}, ${subId}, ${portalId}, ${name}, ${name.toLowerCase()}) returning id`,
      ))[0]!.id)));
    }
    const images = Array.from({ length: 3 }, (_, i) => ({ url: imageUrl(member, i + 1), width: 800, height: 600 }));
    const extras = {
      images,
      files: [{ path: filePath(member), name: "Notes.pdf", size: 1200, mime: "application/pdf" }],
      link: { url: "https://example.com/a", title: "Example", description: "A page", image_url: "https://example.com/a.png", site_name: "Example" },
      poll: { options: ["Yes", "No", "Maybe"], multiple: true },
      tag_ids: tags.slice(0, 2),
    };
    const r = await call<{ id: string; pending: boolean }>(sql`app.community_submit_rich_post(${subId}, ${member}, ${channel}, 'Title', 'Body text', ${JSON.stringify(extras)}::jsonb)`);
    expect(r.pending).toBe(false);
    const row = await one<{ image_url: string; poll_options: string[] }>(sql`select image_url, poll_options from community_posts where id = ${r.id}`);
    expect(row).toEqual({ image_url: images[0]!.url, poll_options: ["Yes", "No", "Maybe"] });
    const card = await call<{ media: { kind: string; url: string | null; name: string | null }[]; link: { title: string }; tags: { slug: string }[] }>(
      sql`app.community_post(${subId}, ${other}, ${r.id})`,
    );
    expect(card.media.map((m) => m.kind)).toEqual(["image", "image", "image", "file"]);
    expect(card.media[3]).toMatchObject({ url: null, name: "Notes.pdf" }); // the storage path stays on the server
    expect(card.link.title).toBe("Example");
    expect(card.tags.map((x) => x.slug)).toEqual(["questions", "wins"]); // by position, then name
    // The file opens only for people who can open the post.
    const fileId = (await one<{ id: string }>(sql`select id from community_post_media where post_id = ${r.id} and kind = 'file'`))!.id;
    expect(await call(sql`app.student_post_file(${subId}, ${other}, ${fileId})`)).toMatchObject({ path: filePath(member), name: "Notes.pdf" });
    const stranger = await newContact("stranger@example.com", []); // no portal access at all
    expect(await call(sql`app.student_post_file(${subId}, ${stranger}, ${fileId})`)).toBeNull();
    // Too many images, files or tags; someone else's upload; tags of another portal.
    const tooMany = (k: string, v: unknown) => pgMessage(call(sql`app.community_submit_rich_post(${subId}, ${member}, ${channel}, null, 'x', ${JSON.stringify({ [k]: v })}::jsonb)`));
    expect(await tooMany("images", Array.from({ length: 11 }, (_, i) => ({ url: imageUrl(member, i + 1) })))).toMatch(/10 images/);
    expect(await tooMany("files", Array.from({ length: 6 }, (_, i) => ({ path: filePath(member, i + 1), name: "a.pdf", size: 10 })))).toMatch(/5 files/);
    expect(await tooMany("tag_ids", tags)).toMatch(/3 tags/);
    expect(await tooMany("images", [{ url: imageUrl(other) }])).toMatch(/image not allowed/);
    expect(await tooMany("files", [{ path: filePath(other), name: "a.pdf", size: 10 }])).toMatch(/file not allowed/);
    expect(await tooMany("files", [{ path: filePath(member), name: "a.pdf", size: 26214401 }])).toMatch(/file not allowed/);
    expect(await tooMany("poll", { options: ["Only one"] })).toMatch(/2 to 6/);
    expect(await tooMany("link", { url: "javascript:alert(1)" })).toMatch(/link/);
    // The database limits hold for the team too.
    for (let i = 3; i < 10; i++) {
      await t.admin.execute(sql`insert into community_post_media (agency_id, sub_account_id, post_id, kind, url, position) values (${agencyId}, ${subId}, ${r.id}, 'image', ${imageUrl(member, i + 1)}, ${i})`);
    }
    expect(await pgError(t.admin.execute(sql`insert into community_post_media (agency_id, sub_account_id, post_id, kind, url, position) values (${agencyId}, ${subId}, ${r.id}, 'image', ${imageUrl(member, 11)}, 10)`))).toBe("22023");
    await t.admin.execute(sql`insert into community_post_tags (agency_id, sub_account_id, post_id, tag_id) values (${agencyId}, ${subId}, ${r.id}, ${tags[2]})`);
    expect(await pgError(t.admin.execute(sql`insert into community_post_tags (agency_id, sub_account_id, post_id, tag_id) values (${agencyId}, ${subId}, ${r.id}, ${tags[3]})`))).toBe("22023");
    // Filters: by tag, type, and only the tag's posts.
    expect(ids(await feed(other, general, { tag: "wins" }))).toEqual([r.id]);
    expect(ids(await feed(other, general, { type: "file" }))).toEqual([r.id]);
    expect(ids(await feed(other, general, { type: "poll" }))).toEqual([r.id]);
    expect(ids(await feed(other, general, { type: "text" }))).not.toContain(r.id);
    // The team reads it with RLS; another account doesn't.
    expect(await as(u.viewer, async (tx) => (await tx.execute(sql`select 1 from community_post_media where post_id = ${r.id}`)).length)).toBe(11);
    expect(await as(u.outsider, async (tx) => (await tx.execute(sql`select 1 from community_post_media`)).length)).toBe(0);
    expect(await as(u.outsider, async (tx) => (await tx.execute(sql`select 1 from community_tags`)).length)).toBe(0);
    // Tags are audited.
    expect((await one<{ n: number }>(sql`select count(*)::int as n from audit_log where entity_type = 'community_tags'`))!.n).toBeGreaterThan(0);
  });

  it("member polls: several answers, a closing time, and off when the portal turns them off", async () => {
    const r = await call<{ id: string }>(
      sql`app.community_submit_rich_post(${subId}, ${member}, ${channel}, null, 'Pick days', ${JSON.stringify({ poll: { options: ["Mon", "Tue", "Wed"], multiple: true } })}::jsonb)`,
    );
    await call(sql`app.community_poll_vote(${subId}, ${other}, ${r.id}, 0)`);
    await call(sql`app.community_poll_vote(${subId}, ${other}, ${r.id}, 2)`);
    await call(sql`app.community_poll_vote(${subId}, ${member}, ${r.id}, 2)`);
    let polls = await call<{ counts: number[]; total: number; mine_list: number[]; multiple: boolean }[]>(sql`app.community_polls(${subId}, ${other}, array[${r.id}]::uuid[])`);
    expect(polls[0]).toMatchObject({ counts: [1, 0, 2], total: 2, mine_list: [0, 2], multiple: true });
    await call(sql`app.community_poll_vote(${subId}, ${other}, ${r.id}, 0)`); // unticks
    polls = await call(sql`app.community_polls(${subId}, ${other}, array[${r.id}]::uuid[])`);
    expect(polls[0]).toMatchObject({ counts: [0, 0, 2], mine_list: [2] });
    // Closing time passes: closed.
    await t.admin.execute(sql`update community_poll_settings set closes_at = now() - interval '1 minute' where post_id = ${r.id}`);
    expect(await pgError(call(sql`app.community_poll_vote(${subId}, ${other}, ${r.id}, 1)`))).toBe("55000");
    expect((await call<{ closed: boolean }[]>(sql`app.community_polls(${subId}, ${other}, array[${r.id}]::uuid[])`))[0]!.closed).toBe(true);
    // Single-choice polls still work the old way.
    const s = await call<{ id: string }>(sql`app.community_submit_rich_post(${subId}, ${member}, ${channel}, null, 'One', ${JSON.stringify({ poll: { options: ["A", "B"] } })}::jsonb)`);
    await call(sql`app.community_poll_vote(${subId}, ${other}, ${s.id}, 1)`);
    await call(sql`app.community_poll_vote(${subId}, ${other}, ${s.id}, 0)`);
    expect((await call<{ counts: number[]; mine: number }[]>(sql`app.community_polls(${subId}, ${other}, array[${s.id}]::uuid[])`))[0]).toMatchObject({ counts: [1, 0], mine: 0 });
    // The portal turns member polls off.
    await as(u.owner, (tx) => tx.execute(sql`insert into community_feed_settings (agency_id, sub_account_id, portal_id, member_polls) values (${agencyId}, ${subId}, ${portalId}, false)`));
    expect(await pgMessage(call(sql`app.community_submit_rich_post(${subId}, ${member}, ${channel}, null, 'x', ${JSON.stringify({ poll: { options: ["A", "B"] } })}::jsonb)`))).toMatch(/turned off/);
    expect(await call<{ member_polls: boolean }>(sql`app.student_feed_options(${subId}, ${member})`)).toMatchObject({ member_polls: false });
    // Old member polls keep working when the setting changes later.
    await call(sql`app.community_poll_vote(${subId}, ${member}, ${s.id}, 1)`);
    await as(u.owner, (tx) => tx.execute(sql`update community_feed_settings set member_polls = true where portal_id = ${portalId}`));
  });

  it("blocked words and approval hold posts with their extras; approving brings them along, declining hands back the files", async () => {
    await as(u.owner, (tx) => tx.execute(sql`update community_feed_settings set blocked_words = array['badword'] where portal_id = ${portalId}`));
    const extras = { images: [{ url: imageUrl(member, 1) }], files: [{ path: filePath(member, 2), name: "a.pdf", size: 10, mime: "application/pdf" }] };
    const held = await call<{ id: string; pending: boolean; held: boolean }>(sql`app.community_submit_rich_post(${subId}, ${member}, ${channel}, null, 'A BadWord here', ${JSON.stringify(extras)}::jsonb)`);
    expect(held).toMatchObject({ pending: true, held: true });
    // A moderator's own post isn't held.
    expect((await call<{ pending: boolean }>(sql`app.community_submit_rich_post(${subId}, ${mod}, ${channel}, null, 'badword', '{}'::jsonb)`)).pending).toBe(false);
    // The author sees what to remove if they delete it.
    expect(await call(sql`app.student_pending_files(${subId}, ${member}, ${held.id})`)).toEqual({ images: [imageUrl(member, 1)], files: [filePath(member, 2)] });
    expect(await call(sql`app.student_pending_files(${subId}, ${other}, ${held.id})`)).toBeNull();
    const ok = await call<{ ok: boolean; post_id: string }>(sql`app.student_mod_decide_post(${subId}, ${mod}, ${held.id}, true)`);
    expect((await q(sql`select kind from community_post_media where post_id = ${ok.post_id} order by kind`)).map((x) => x.kind)).toEqual(["file", "image"]);
    const held2 = await call<{ id: string }>(sql`app.community_submit_rich_post(${subId}, ${member}, ${channel}, null, 'badword again', ${JSON.stringify(extras)}::jsonb)`);
    expect(await call(sql`app.student_mod_decide_post(${subId}, ${mod}, ${held2.id}, false)`)).toEqual({
      ok: true, image_url: imageUrl(member, 1), images: [imageUrl(member, 1)], files: [filePath(member, 2)],
    });
    // The team's approval brings extras too.
    const held3 = await call<{ id: string }>(sql`app.community_submit_rich_post(${subId}, ${member}, ${channel}, null, 'badword three', ${JSON.stringify({ poll: { options: ["A", "B"], multiple: true } })}::jsonb)`);
    const id = await as(u.owner, async (tx) => (await tx.execute<{ id: string }>(sql`select app.community_approve_post(${subId}, ${held3.id}) as id`))[0]!.id);
    expect(await one(sql`select multiple from community_poll_settings where post_id = ${id}`)).toEqual({ multiple: true });
    await as(u.owner, (tx) => tx.execute(sql`update community_feed_settings set blocked_words = '{}' where portal_id = ${portalId}`));
  });

  it("reports: one open report per member and thing; moderators resolve them all at once", async () => {
    const p = await post(general, channel, { contact: other }, "spammy");
    const r1 = await call<{ id: string; created: boolean }>(sql`app.community_report(${subId}, ${member}, 'post', ${p}, 'spam', 'Selling stuff')`);
    expect(r1.created).toBe(true);
    const again = await call<{ id: string; created: boolean }>(sql`app.community_report(${subId}, ${member}, 'post', ${p}, 'other', null)`);
    expect(again).toEqual({ id: r1.id, created: false });
    expect(await pgError(t.admin.execute(sql`insert into community_reports (agency_id, sub_account_id, reporter_contact_id, target_type, post_id, reason) values (${agencyId}, ${subId}, ${member}, 'post', ${p}, 'spam')`))).toBe("23505");
    await call(sql`app.community_report(${subId}, ${mod}, 'post', ${p}, 'harassment', null)`);
    expect(await pgMessage(call(sql`app.community_report(${subId}, ${other}, 'post', ${p}, 'spam', null)`))).toMatch(/yourself/);
    expect(await pgError(call(sql`app.community_report(${subId}, ${member}, 'post', ${p}, 'boring', null)`))).toBe("22023");
    // Reports about members go to the main community's moderators.
    await call(sql`app.community_report(${subId}, ${member}, 'member', ${other}, 'harassment', null)`);
    const queue = await call<{ target_type: string; target_id: string; reports: number; reasons: string[] }[]>(sql`app.student_mod_reports(${subId}, ${mod}, ${general})`);
    expect(queue.find((x) => x.target_id === p)).toMatchObject({ reports: 2 });
    expect(queue.find((x) => x.target_type === "member")).toMatchObject({ target_id: other });
    expect(await call(sql`app.student_mod_reports(${subId}, ${member}, ${general})`)).toBeNull();
    expect(await call(sql`app.student_mod_reports(${subId}, ${mod}, ${group})`)).toEqual([]);
    // Resolving closes both reports about the post.
    expect(await call(sql`app.student_mod_resolve_report(${subId}, ${member}, ${r1.id}, 'resolved')`)).toBe(false);
    expect(await call(sql`app.student_mod_resolve_report(${subId}, ${mod}, ${r1.id}, 'dismissed')`)).toBe(true);
    expect((await q(sql`select status from community_reports where post_id = ${p}`)).map((x) => x.status)).toEqual(["dismissed", "dismissed"]);
    // A new report after it was closed is fine.
    expect((await call<{ created: boolean }>(sql`app.community_report(${subId}, ${member}, 'post', ${p}, 'spam', null)`)).created).toBe(true);
    // The team reads reports, resolves them, but can't write or delete them.
    expect(await as(u.viewer, async (tx) => (await tx.execute(sql`select 1 from community_reports where post_id = ${p}`)).length)).toBe(3);
    expect(await pgError(as(u.owner, (tx) => tx.execute(sql`insert into community_reports (agency_id, sub_account_id, reporter_contact_id, target_type, post_id, reason) values (${agencyId}, ${subId}, ${other}, 'post', ${p}, 'spam')`)))).toBe("42501");
    expect(await pgError(as(u.owner, (tx) => tx.execute(sql`update community_reports set note = 'x' where post_id = ${p}`)))).toBe("42501");
    await as(u.owner, (tx) => tx.execute(sql`update community_reports set status = 'resolved', resolved_by_user_id = ${u.owner}, resolved_at = now() where post_id = ${p} and status = 'open'`));
    expect((await q(sql`select status from community_reports where post_id = ${p} and status = 'open'`)).length).toBe(0);
    expect(await as(u.outsider, async (tx) => (await tx.execute(sql`select 1 from community_reports`)).length)).toBe(0);
  });

  it("hiding: members hide a post for themselves; moderators hide posts and comments from everyone else", async () => {
    const p = await post(general, channel, { contact: other }, "hide me");
    const c = await comment(p, other, "rude comment");
    await call(sql`app.community_hide_for_me(${subId}, ${member}, ${p}, true)`);
    expect(ids(await feed(member, general))).not.toContain(p);
    expect(ids(await feed(other, general))).toContain(p);
    await call(sql`app.community_hide_for_me(${subId}, ${member}, ${p}, false)`);
    expect(ids(await feed(member, general))).toContain(p);
    // Moderator hides the comment: gone for members, there for moderators, marked hidden.
    expect(await call(sql`app.student_mod_hide(${subId}, ${member}, 'comment', ${c}, true)`)).toBe(false);
    expect(await call(sql`app.student_mod_hide(${subId}, ${mod}, 'comment', ${c}, true)`)).toBe(true);
    const asMember = await call<{ comments: { id: string }[] }>(sql`app.community_post(${subId}, ${member}, ${p})`);
    expect(asMember.comments.map((x) => x.id)).not.toContain(c);
    const asMod = await call<{ comments: { id: string; hidden: boolean }[] }>(sql`app.community_post(${subId}, ${mod}, ${p})`);
    expect(asMod.comments.find((x) => x.id === c)?.hidden).toBe(true);
    // And the post: the feed, the post page, search and reactions skip it for members.
    await call(sql`app.student_mod_hide(${subId}, ${mod}, 'post', ${p}, true)`);
    expect(ids(await feed(member, general))).not.toContain(p);
    expect(ids(await feed(mod, general))).toContain(p);
    expect(await call(sql`app.community_post(${subId}, ${member}, ${p})`)).toBeNull();
    expect(await call(sql`app.community_react(${subId}, ${member}, 'post', ${p}, 'like')`)).toBeNull();
    const found = await call<{ posts: { id: string }[] }>(sql`app.student_search_v2(${subId}, ${member}, 'hide me', '{}'::jsonb)`);
    expect(found.posts.map((x) => x.id)).not.toContain(p);
    await call(sql`app.student_mod_hide(${subId}, ${mod}, 'post', ${p}, false)`);
    expect(ids(await feed(member, general))).toContain(p);
    // The team hides with its own session (RLS, audited); private member hides stay unreadable.
    await as(u.owner, (tx) => tx.execute(sql`insert into community_moderation_hides (agency_id, sub_account_id, post_id, hidden_by_user_id) values (${agencyId}, ${subId}, ${p}, ${u.owner})`));
    expect(await pgError(as(u.owner, (tx) => tx.execute(sql`insert into community_moderation_hides (agency_id, sub_account_id, comment_id, hidden_by_user_id) values (${agencyId}, ${subId}, ${c}, ${u.viewer})`)))).toBeDefined();
    await call(sql`app.community_hide_for_me(${subId}, ${member}, ${p}, true)`);
    expect(await as(u.owner, async (tx) => (await tx.execute(sql`select 1 from community_hidden_posts`)).length)).toBe(0);
  });

  it("saved posts are private to the member and drop out when they lose access", async () => {
    const p = await post(group, groupChannel, { contact: other }, "group tip");
    const q1 = await post(general, channel, { contact: other }, "general tip");
    await call(sql`app.community_save_post(${subId}, ${member}, ${p}, true)`);
    await call(sql`app.community_save_post(${subId}, ${member}, ${q1}, true)`);
    let saved = await call<{ posts: { id: string; saved: boolean }[] }>(sql`app.student_saved_posts(${subId}, ${member}, 0, 20)`);
    expect(saved.posts.map((x) => x.id)).toEqual([q1, p]);
    expect(saved.posts.every((x) => x.saved)).toBe(true);
    expect(ids(await feed(member, general, { saved: true }))).toEqual([q1]);
    // Someone outside the group can't save its post.
    expect(await call(sql`app.community_save_post(${subId}, ${other}, ${p}, true)`)).toBeNull();
    // Leaving the group hides it from Saved.
    await t.admin.execute(sql`delete from community_members where community_id = ${group} and contact_id = ${member}`);
    saved = await call(sql`app.student_saved_posts(${subId}, ${member}, 0, 20)`);
    expect(saved.posts.map((x) => x.id)).toEqual([q1]);
    await t.admin.execute(sql`insert into community_members (agency_id, sub_account_id, community_id, contact_id) values (${agencyId}, ${subId}, ${group}, ${member})`);
    // The team can't read anyone's saved posts.
    expect(await as(u.owner, async (tx) => (await tx.execute(sql`select 1 from community_saved_posts`)).length)).toBe(0);
    await call(sql`app.community_save_post(${subId}, ${member}, ${q1}, false)`);
    expect((await call<{ posts: unknown[] }>(sql`app.student_saved_posts(${subId}, ${member}, 0, 20)`)).posts.length).toBe(1);
  });

  it("search v2: only what the member can open, with tabs and filters", async () => {
    const inGroup = await post(group, groupChannel, { contact: mod }, "zebra strategy in the group");
    const inLocked = await post(locked, lockedChannel, { user: u.owner }, "zebra secrets of the inner circle");
    const inGeneral = await post(general, channel, { contact: mod }, "zebra basics");
    await comment(inGeneral, other, "zebra comment");
    const all = await call<{ posts: { id: string }[]; comments: unknown[]; members: unknown[] }>(sql`app.student_search_v2(${subId}, ${member}, 'zebra', '{}'::jsonb)`);
    expect(all.posts.map((x) => x.id).sort()).toEqual([inGroup, inGeneral].sort());
    expect(all.posts.map((x) => x.id)).not.toContain(inLocked);
    expect(all.comments.length).toBe(1);
    // Someone who isn't in the group doesn't see its posts.
    expect((await call<{ posts: { id: string }[] }>(sql`app.student_search_v2(${subId}, ${other}, 'zebra', '{}'::jsonb)`)).posts.map((x) => x.id)).toEqual([inGeneral]);
    // One tab, one group.
    const onlyPosts = await call<{ kind: string; posts: { id: string }[]; comments: unknown[] }>(
      sql`app.student_search_v2(${subId}, ${member}, 'zebra', ${JSON.stringify({ kind: "posts", community_id: group })}::jsonb)`,
    );
    expect(onlyPosts).toMatchObject({ kind: "posts", comments: [] });
    expect(onlyPosts.posts.map((x) => x.id)).toEqual([inGroup]);
    // LIKE wildcards are literal; too short is nothing; no access is nothing.
    expect((await call<{ posts: unknown[] }>(sql`app.student_search_v2(${subId}, ${member}, '%%', '{}'::jsonb)`)).posts).toEqual([]);
    expect(await call(sql`app.student_search_v2(${subId}, ${member}, 'z', '{}'::jsonb)`)).toBeNull();
    const nobody = await newContact("nobody@example.com", []);
    expect(await call(sql`app.student_search_v2(${subId}, ${nobody}, 'zebra', '{}'::jsonb)`)).toBeNull();
    // The old search still answers.
    expect(await call(sql`app.student_search(${subId}, ${member}, 'zebra')`)).not.toBeNull();
  });

  it("a member's posts on their profile; views count once per open", async () => {
    const p = await post(general, channel, { contact: other }, "my own post");
    const gp = await post(group, groupChannel, { contact: other }, "my group post");
    await t.admin.execute(sql`insert into community_members (agency_id, sub_account_id, community_id, contact_id) values (${agencyId}, ${subId}, ${group}, ${other}) on conflict do nothing`);
    const mine = await call<{ posts: { id: string }[] }>(sql`app.student_member_posts(${subId}, ${member}, ${other}, 0, 50)`);
    expect(mine.posts.map((x) => x.id)).toEqual(expect.arrayContaining([p, gp]));
    const strangerView = await newContact("viewer2@example.com", [general]);
    const seen = await call<{ posts: { id: string }[] }>(sql`app.student_member_posts(${subId}, ${strangerView}, ${other}, 0, 50)`);
    expect(seen.posts.map((x) => x.id)).not.toContain(gp);
    await call(sql`app.community_post_view(${subId}, ${member}, ${p})`);
    await call(sql`app.community_post_view(${subId}, ${member}, ${p})`);
    expect(await one(sql`select view_count from community_post_stats where post_id = ${p}`)).toEqual({ view_count: 2 });
    // The old feed function still answers, with the new fields.
    const old = await call<{ posts: { id: string; reactions: unknown }[] }>(sql`app.community_feed_page(${subId}, ${member}, ${general}, null, 'new', 0, 50)`);
    expect(old.posts.find((x) => x.id === p)?.reactions).toBeDefined();
  });
});
