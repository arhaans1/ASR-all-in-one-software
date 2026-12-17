import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withService, withUser, type UserTx } from "../src/client";
import { subAccountMembers, subAccounts } from "../src/schema";
import { createTestDb, type TestDb } from "./helpers";

/**
 * Community Phase 1 (1441/1442, docs/COMMUNITY.md "Tiers", "Channels", "Locked groups"): tiers written as real access
 * (higher includes lower, downgrades, partial and full refunds, other grants kept), posting rules, read-only channels,
 * unread counts, hidden locked groups, upgrade pages, and who may read and change it all.
 */

let t: TestDb;
const u = {} as Record<"owner" | "viewer" | "stranger", string>;
let agencyId: string;
let subId: string;
let general: string;
let groupA: string;
let groupB: string;
let hidden: string;
let course: string;
let basic: string;
let pro: string;
let generalChannel: string;
let groupAChannel: string;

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

const id = async (query: ReturnType<typeof sql>) => (await one<{ id: string }>(query))!.id;
async function newContact(email: string) {
  return id(sql`insert into contacts (agency_id, sub_account_id, first_name, email) values (${agencyId}, ${subId}, 'S', ${email}) returning id`);
}
async function group(name: string, extra = sql``) {
  return id(sql`insert into communities (agency_id, sub_account_id, name, kind, status) values (${agencyId}, ${subId}, ${name}, 'group', 'published') returning id ${extra}`);
}
async function channelOf(communityId: string) {
  return (
    (await one<{ id: string }>(sql`select id from community_channels where community_id = ${communityId} order by team_only, position limit 1`))?.id ??
    id(sql`insert into community_channels (agency_id, sub_account_id, community_id, name) values (${agencyId}, ${subId}, ${communityId}, 'general') returning id`)
  );
}
const giveTier = (contact: string, tier: string, source = "manual") =>
  id(sql`insert into community_member_tiers (agency_id, sub_account_id, portal_id, contact_id, tier_id, source) values (${agencyId}, ${subId}, ${subId}, ${contact}, ${tier}, ${source}) returning id`);
const member = async (contact: string, community: string) =>
  (await one<{ r: boolean }>(sql`select app.community_is_member(${subId}, ${contact}, ${community}) as r`))!.r;
const enrolled = async (contact: string) =>
  !!(await one(sql`select 1 from course_enrollments where course_id = ${course} and contact_id = ${contact} and status = 'active'`));
const source = async (contact: string, community: string) =>
  (await one<{ source: string; status: string }>(sql`select source, status from community_members where community_id = ${community} and contact_id = ${contact}`)) ?? null;
type Space = { groups: { id: string; access: boolean; channels: unknown[] }[]; tier: { name: string } | null };
const space = (contact: string) => call<Space>(sql`app.student_space(${subId}, ${contact})`);

let product: string;
async function order(contact: string, productId: string, extra: { subscription?: string } = {}) {
  const orderId = crypto.randomUUID();
  await t.admin.execute(sql`insert into orders (id, agency_id, sub_account_id, product_id, product_name, contact_id, amount, currency, provider, provider_ref, subscription_id)
    values (${orderId}, ${agencyId}, ${subId}, ${productId}, 'Pro', ${contact}, 10000, 'INR', 'razorpay', ${`plink_${orderId.slice(0, 8)}`}, ${extra.subscription ?? null})`);
  await t.admin.execute(sql`update orders set status = 'paid', paid_at = now() where id = ${orderId}`);
  return orderId;
}
const refund = (orderId: string, amount: number) =>
  t.admin.execute(sql`update orders set refunded_amount = ${amount}, status = case when ${amount} >= amount then 'refunded' else status end where id = ${orderId}`);

beforeAll(async () => {
  t = await createTestDb();
  u.owner = await t.createUser("tiers-owner@example.com");
  u.viewer = await t.createUser("tiers-viewer@example.com");
  u.stranger = await t.createUser("tiers-stranger@example.com");
  agencyId = await as(u.owner, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_agency('Agency', 'agency') as id`))[0]!.id);
  subId = await as(u.owner, async (tx) => (await tx.insert(subAccounts).values({ agencyId, name: "Client" }).returning())[0]!.id);
  await as(u.stranger, (tx) => tx.execute(sql`select app.create_agency('Other', 'other-agency')`));
  await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId: subId, userId: u.viewer, role: "user", modules: ["community"] });
  general = (await one<{ id: string }>(sql`select app.ensure_general_community(${subId}) as id`))!.id;
  await t.admin.execute(sql`update communities set status = 'published' where id = ${general}`);
  groupA = await group("Basics");
  groupB = await group("Inner circle");
  hidden = await group("VIP room");
  await t.admin.execute(sql`update communities set locked_visibility = 'hide' where id = ${hidden}`);
  course = await id(sql`insert into courses (agency_id, sub_account_id, title, status) values (${agencyId}, ${subId}, 'Pro course', 'published') returning id`);
  generalChannel = await channelOf(general);
  groupAChannel = await channelOf(groupA);
  basic = await id(sql`insert into community_tiers (agency_id, sub_account_id, portal_id, name, rank) values (${agencyId}, ${subId}, ${subId}, 'Basic', 1) returning id`);
  pro = await id(sql`insert into community_tiers (agency_id, sub_account_id, portal_id, name, rank, badge_color) values (${agencyId}, ${subId}, ${subId}, 'Pro', 2, '#7c5cff') returning id`);
  await t.admin.execute(sql`insert into community_tier_groups (agency_id, sub_account_id, tier_id, community_id) values (${agencyId}, ${subId}, ${basic}, ${groupA}), (${agencyId}, ${subId}, ${pro}, ${groupB}), (${agencyId}, ${subId}, ${pro}, ${hidden})`);
  await t.admin.execute(sql`insert into community_tier_courses (agency_id, sub_account_id, tier_id, course_id) values (${agencyId}, ${subId}, ${pro}, ${course})`);
  product = await id(sql`insert into products (agency_id, sub_account_id, name, amount) values (${agencyId}, ${subId}, 'Pro membership', 10000) returning id`);
  await t.admin.execute(sql`insert into product_tier_access (product_id, agency_id, sub_account_id, tier_id) values (${product}, ${agencyId}, ${subId}, ${pro})`);
}, 120_000);

afterAll(async () => {
  await t?.cleanup();
});

describe("tiers", () => {
  it("a higher tier includes the lower ones' groups and courses, as 'tier' access", async () => {
    const c = await newContact("pro@example.com");
    await giveTier(c, pro);
    expect(await member(c, groupA)).toBe(true);
    expect(await member(c, groupB)).toBe(true);
    expect(await member(c, hidden)).toBe(true);
    expect(await enrolled(c)).toBe(true);
    expect((await source(c, groupA))!.source).toBe("tier");
    // The main community comes with any access in the portal.
    expect(await member(c, general)).toBe(true);
    const s = await space(c);
    expect(s.tier?.name).toBe("Pro");
    expect(s.groups.find((g) => g.id === hidden)?.access).toBe(true);
  });

  it("a downgrade takes away only what the higher tier alone opened; manual grants stay", async () => {
    const c = await newContact("down@example.com");
    // The team added them to the inner circle by hand before.
    await t.admin.execute(sql`insert into community_members (agency_id, sub_account_id, community_id, contact_id, source) values (${agencyId}, ${subId}, ${groupB}, ${c}, 'manual')`);
    const row = await giveTier(c, pro);
    await t.admin.execute(sql`update community_member_tiers set tier_id = ${basic} where id = ${row}`);
    expect(await member(c, groupA)).toBe(true);
    expect(await member(c, hidden)).toBe(false);
    expect(await enrolled(c)).toBe(false);
    // Their manual membership is untouched.
    expect(await source(c, groupB)).toEqual({ source: "manual", status: "active" });
    // Revoking the last tier leaves the manual grant (and with it, the portal).
    await t.admin.execute(sql`update community_member_tiers set status = 'revoked' where id = ${row}`);
    expect(await member(c, groupA)).toBe(false);
    expect(await member(c, groupB)).toBe(true);
    expect(await member(c, general)).toBe(true);
    expect((await one<{ revoked_at: Date | null }>(sql`select revoked_at from community_member_tiers where id = ${row}`))!.revoked_at).not.toBeNull();
  });

  it("a payment for something a tier already gives takes it over, so it stays when the tier goes", async () => {
    const c = await newContact("bought@example.com");
    const row = await giveTier(c, basic);
    expect((await source(c, groupA))!.source).toBe("tier");
    await t.admin.execute(sql`select app.grant_community(${groupA}, ${c}, 'payment')`);
    expect((await source(c, groupA))!.source).toBe("payment");
    await t.admin.execute(sql`delete from community_member_tiers where id = ${row}`);
    expect(await member(c, groupA)).toBe(true);
  });

  it("other access ending gives tier access back when a tier still covers it", async () => {
    const c = await newContact("cover@example.com");
    await t.admin.execute(sql`select app.grant_community(${groupA}, ${c}, 'payment')`);
    await giveTier(c, basic);
    expect((await source(c, groupA))!.source).toBe("payment");
    await t.admin.execute(sql`update community_members set status = 'removed' where community_id = ${groupA} and contact_id = ${c}`);
    expect(await source(c, groupA)).toEqual({ source: "tier", status: "active" });
  });

  it("buying a tier product gives the tier; a partial refund takes the tier away", async () => {
    const c = await newContact("partial@example.com");
    const o = await order(c, product);
    expect(await member(c, groupB)).toBe(true);
    expect((await one<{ source: string }>(sql`select source from community_member_tiers where order_id = ${o}`))!.source).toBe("payment");
    await refund(o, 5000);
    expect(await member(c, groupB)).toBe(false);
    expect(await enrolled(c)).toBe(false);
  });

  it("a full refund takes the whole portal unless another grant keeps it", async () => {
    await t.admin.execute(sql`update products set community_id = ${groupA} where id = ${product}`);
    try {
      const c = await newContact("full@example.com");
      const o = await order(c, product);
      expect((await source(c, groupA))!.source).toBe("payment");
      expect(await member(c, general)).toBe(true);
      await refund(o, 10000);
      expect(await member(c, groupA)).toBe(false);
      expect(await member(c, groupB)).toBe(false);
      expect(await member(c, general)).toBe(false);

      // With a course from another purchase, they keep the portal (and that course).
      const d = await newContact("full2@example.com");
      const other = await id(sql`insert into courses (agency_id, sub_account_id, title, status) values (${agencyId}, ${subId}, 'Other course', 'published') returning id`);
      await t.admin.execute(sql`select app.grant_course(${other}, ${d}, 'payment')`);
      const o2 = await order(d, product);
      await refund(o2, 10000);
      expect(await member(d, groupB)).toBe(false);
      expect(await member(d, general)).toBe(true);
    } finally {
      await t.admin.execute(sql`update products set community_id = null where id = ${product}`);
    }
  });

  it("refunds of products without a tier don't touch access (as before)", async () => {
    const plain = await id(sql`insert into products (agency_id, sub_account_id, name, amount, community_id) values (${agencyId}, ${subId}, 'Plain', 10000, ${groupA}) returning id`);
    const c = await newContact("plain@example.com");
    const o = await order(c, plain);
    await refund(o, 10000);
    expect(await member(c, groupA)).toBe(true);
  });

  it("a hidden locked group isn't listed or opened for members without it; content never leaks", async () => {
    const c = await newContact("nobody@example.com");
    await giveTier(c, basic);
    const s = await space(c);
    expect(s.groups.map((g) => g.id)).not.toContain(hidden);
    // A shown locked group is listed without its channels.
    const b = s.groups.find((g) => g.id === groupB)!;
    expect(b.access).toBe(false);
    expect(b.channels).toEqual([]);
    expect(await call(sql`app.student_upgrade_page(${subId}, ${c}, ${hidden})`)).toBeNull();
    const page = await call<{ access: boolean; community: { name: string } }>(sql`app.student_upgrade_page(${subId}, ${c}, ${groupB})`);
    expect(page).toMatchObject({ access: false, community: { name: "Inner circle" } });
    expect(await call(sql`app.community_feed_page(${subId}, ${c}, ${groupB}, null, 'new', 0, 30)`)).toBeNull();
  });

  it("tier badges show the effective tier of each person asked for", async () => {
    const c = await newContact("badge@example.com");
    const d = await newContact("nobadge@example.com");
    await giveTier(c, basic);
    await giveTier(c, pro);
    const badges = await call<Record<string, { name: string; color: string | null }>>(sql`app.student_tier_badges(${subId}, ${sql.raw(`array['${c}','${d}']::uuid[]`)})`);
    expect(badges[c]).toMatchObject({ name: "Pro", color: "#7c5cff" });
    expect(badges[d]).toBeUndefined();
  });

  it("tiers open only groups and courses of their own portal", async () => {
    const otherPortal = await id(sql`insert into portals (agency_id, sub_account_id, name) values (${agencyId}, ${subId}, 'Second') returning id`);
    const elsewhere = await id(sql`insert into communities (agency_id, sub_account_id, portal_id, name, kind, status) values (${agencyId}, ${subId}, ${otherPortal}, 'Elsewhere', 'group', 'published') returning id`);
    expect(await pgError(t.admin.execute(sql`insert into community_tier_groups (agency_id, sub_account_id, tier_id, community_id) values (${agencyId}, ${subId}, ${basic}, ${elsewhere})`))).toBe("22023");
    expect(await pgError(t.admin.execute(sql`insert into community_tier_groups (agency_id, sub_account_id, tier_id, community_id) values (${agencyId}, ${subId}, ${basic}, ${general})`))).toBe("22023");
  });

  it("ranks are unique per portal, checked at commit so a reorder can swap them", async () => {
    await t.admin.transaction(async (tx) => {
      await tx.execute(sql`update community_tiers set rank = 2 where id = ${basic}`);
      await tx.execute(sql`update community_tiers set rank = 1 where id = ${pro}`);
    });
    await t.admin.transaction(async (tx) => {
      await tx.execute(sql`update community_tiers set rank = 1 where id = ${basic}`);
      await tx.execute(sql`update community_tiers set rank = 2 where id = ${pro}`);
    });
    expect(await pgError(t.admin.execute(sql`update community_tiers set rank = 2 where id = ${basic}`))).toBe("23505");
  });
});

describe("channels", () => {
  it("posting rules: tier channels from the lowest listed tier up, team channels and read-only channels closed to members", async () => {
    const c = await newContact("poster@example.com");
    await giveTier(c, basic);
    const post = (channel: string) => call<string | null>(sql`app.community_create_post(${subId}, ${c}, ${channel}, '', 'Hello', null)`);
    expect(await post(groupAChannel)).toBeTruthy();
    await t.admin.execute(sql`update community_channels set posting_rule = 'tier', post_tier_ids = array[${pro}]::uuid[] where id = ${groupAChannel}`);
    expect(await pgError(post(groupAChannel))).toBe("22023");
    await t.admin.execute(sql`update community_channels set post_tier_ids = array[${basic}]::uuid[] where id = ${groupAChannel}`);
    expect(await post(groupAChannel)).toBeTruthy();
    // 'team' keeps team_only in step (and the other way round).
    await t.admin.execute(sql`update community_channels set posting_rule = 'team' where id = ${groupAChannel}`);
    expect((await one<{ team_only: boolean }>(sql`select team_only from community_channels where id = ${groupAChannel}`))!.team_only).toBe(true);
    expect(await post(groupAChannel)).toBeNull();
    await t.admin.execute(sql`update community_channels set team_only = false where id = ${groupAChannel}`);
    expect((await one<{ posting_rule: string }>(sql`select posting_rule from community_channels where id = ${groupAChannel}`))!.posting_rule).toBe("all");
    // Read-only: no posts, no comments from members.
    const postId = (await post(groupAChannel))!;
    await t.admin.execute(sql`update community_channels set read_only = true where id = ${groupAChannel}`);
    expect(await pgError(post(groupAChannel))).toBe("22023");
    expect(await pgError(call(sql`app.community_add_comment(${subId}, ${c}, ${postId}, 'Nice')`))).toBe("22023");
    const feed = await call<{ channels: { id: string; can_post: boolean; read_only: boolean }[] }>(sql`app.community_feed_page(${subId}, ${c}, ${groupA}, null, 'new', 0, 30)`);
    expect(feed.channels.find((ch) => ch.id === groupAChannel)).toMatchObject({ can_post: false, read_only: true });
    await t.admin.execute(sql`update community_channels set read_only = false, posting_rule = 'all', post_tier_ids = '{}' where id = ${groupAChannel}`);
  });

  it("unread counts posts by others since the member last opened the channel; muted channels show none", async () => {
    const reader = await newContact("reader@example.com");
    const writer = await newContact("writer@example.com");
    for (const x of [reader, writer]) {
      await t.admin.execute(sql`insert into community_members (agency_id, sub_account_id, community_id, contact_id) values (${agencyId}, ${subId}, ${general}, ${x})`);
    }
    await call(sql`app.student_channel_read(${subId}, ${reader}, ${generalChannel})`);
    for (let i = 0; i < 3; i++) await call(sql`app.community_create_post(${subId}, ${writer}, ${generalChannel}, '', ${`Post ${i}`}, null)`);
    await call(sql`app.community_create_post(${subId}, ${reader}, ${generalChannel}, '', 'Mine', null)`);
    const unread = await call<Record<string, Record<string, number>>>(sql`app.student_channel_unread(${subId}, ${reader})`);
    expect(unread[general]?.[generalChannel]).toBe(3);
    await call(sql`app.student_channel_read(${subId}, ${reader}, ${generalChannel})`);
    expect((await call<Record<string, Record<string, number>>>(sql`app.student_channel_unread(${subId}, ${reader})`))[general]?.[generalChannel]).toBeUndefined();
    await call(sql`app.community_create_post(${subId}, ${writer}, ${generalChannel}, '', 'Again', null)`);
    await call(sql`app.student_channel_mute(${subId}, ${reader}, ${generalChannel}, true)`);
    expect((await call<Record<string, Record<string, number>>>(sql`app.student_channel_unread(${subId}, ${reader})`))[general]).toBeUndefined();
    const info = await call<{ muted: boolean; members: number }>(sql`app.student_channel_info(${subId}, ${reader}, ${generalChannel})`);
    expect(info.muted).toBe(true);
    // Someone outside the community can't read or mark it.
    const outsider = await newContact("outsider@example.com");
    expect(await call(sql`app.student_channel_read(${subId}, ${outsider}, ${groupAChannel})`)).toBe(false);
    expect(await call(sql`app.student_channel_info(${subId}, ${outsider}, ${groupAChannel})`)).toBeNull();
  });

  it("a channel's pinned post must be one of its posts", async () => {
    const c = await newContact("pin@example.com");
    await t.admin.execute(sql`insert into community_members (agency_id, sub_account_id, community_id, contact_id) values (${agencyId}, ${subId}, ${general}, ${c})`);
    const postId = (await call<string>(sql`app.community_create_post(${subId}, ${c}, ${generalChannel}, '', 'Pin me', null)`))!;
    expect(await pgError(t.admin.execute(sql`update community_channels set pinned_post_id = ${postId} where id = ${groupAChannel}`))).toBe("22023");
    await t.admin.execute(sql`update community_channels set pinned_post_id = ${postId} where id = ${generalChannel}`);
    const feed = await call<{ pinned_post: { id: string } | null }>(sql`app.community_feed_page(${subId}, ${c}, ${general}, ${generalChannel}, 'new', 0, 30)`);
    expect(feed.pinned_post?.id).toBe(postId);
  });
});

describe("who may read and change it", () => {
  it("the team reads with Community; only managers change tiers, drafts and pages; other agencies see nothing", async () => {
    const tiers = (user: string) => as(user, (tx) => tx.execute(sql`select id from community_tiers where sub_account_id = ${subId}`)).then((r) => [...r].length);
    expect(await tiers(u.owner)).toBeGreaterThanOrEqual(2);
    expect(await tiers(u.viewer)).toBeGreaterThanOrEqual(2);
    expect(await tiers(u.stranger)).toBe(0);
    expect(await pgError(as(u.viewer, (tx) => tx.execute(sql`insert into community_tiers (agency_id, sub_account_id, portal_id, name, rank) values (${agencyId}, ${subId}, ${subId}, 'Gold', 9)`)))).toBe("42501");
    expect(await pgError(as(u.viewer, (tx) => tx.execute(sql`insert into portal_drafts (agency_id, sub_account_id, portal_id, key, value) values (${agencyId}, ${subId}, ${subId}, 'theme', '{}')`)))).toBe("42501");
    await as(u.owner, (tx) => tx.execute(sql`insert into portal_drafts (agency_id, sub_account_id, portal_id, key, value) values (${agencyId}, ${subId}, ${subId}, 'theme', '{}')`));
    expect(await pgError(as(u.owner, (tx) => tx.execute(sql`insert into portal_drafts (agency_id, sub_account_id, portal_id, key, value) values (${agencyId}, ${subId}, ${subId}, 'nonsense', '{}')`)))).toBe("23514");
    expect(await pgError(as(u.stranger, (tx) => tx.execute(sql`select app.resync_portal_tiers(${subId})`)))).toBe("42501");
    expect(await as(u.owner, async (tx) => (await tx.execute<{ n: number }>(sql`select app.resync_portal_tiers(${subId}) as n`))[0]!.n)).toBeGreaterThan(0);
    // Members' reads are written only by the portal's functions.
    expect(await pgError(as(u.owner, (tx) => tx.execute(sql`insert into community_channel_reads (agency_id, sub_account_id, contact_id, channel_id) select ${agencyId}, ${subId}, id, ${generalChannel} from contacts where sub_account_id = ${subId} limit 1`)))).toBe("42501");
    // The portal's functions aren't the team's or visitors'.
    expect(await pgError(as(u.owner, (tx) => tx.execute(sql`select app.student_channel_unread(${subId}, ${subId})`)))).toBe("42501");
  });
});
