import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withService, withUser, type UserTx } from "../src/client";
import { subAccountMembers, subAccounts } from "../src/schema";
import { createTestDb, type TestDb } from "./helpers";

/**
 * Community Track B (1494): points rewards given automatically when a member's points cross the mark (from active_from
 * on), once retroactively and by hand, with their badge and team alert; channel read locks and lesson reward locks in
 * the portal's functions; the member journey's automatic steps and effort-only mode.
 */

let t: TestDb;
const u = {} as Record<"owner" | "viewer" | "stranger", string>;
let agencyId: string;
let subId: string;
let general: string;
let course: string;
let mod: string;
let basic: string;
let pro: string;

const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const svc = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const q = async <T = Record<string, unknown>>(query: ReturnType<typeof sql>) => [...(await t.admin.execute(query))] as T[];
const one = async <T = Record<string, unknown>>(query: ReturnType<typeof sql>) => (await q<T>(query))[0];
const call = async <T>(query: ReturnType<typeof sql>) => svc(async (tx) => (await tx.execute<{ r: T }>(sql`select ${query} as r`))[0]!.r);
const id = async (query: ReturnType<typeof sql>) => (await one<{ id: string }>(query))!.id;

async function pgError(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
    return undefined;
  } catch (e) {
    const err = e as { code?: string; cause?: { code?: string } };
    return err.cause?.code ?? err.code ?? "unknown";
  }
}

async function member(email: string) {
  const c = await id(sql`insert into contacts (agency_id, sub_account_id, first_name, last_name, email) values (${agencyId}, ${subId}, ${email.split("@")[0]}, 'Tester', ${email}) returning id`);
  await t.admin.execute(sql`insert into community_members (agency_id, sub_account_id, community_id, contact_id) values (${agencyId}, ${subId}, ${general}, ${c})`);
  return c;
}
const ledger = (contact: string, points: number) =>
  t.admin.execute(sql`insert into community_points_ledger (agency_id, sub_account_id, portal_id, contact_id, rule_key, points, source_type, source_id, day)
    values (${agencyId}, ${subId}, ${subId}, ${contact}, 'post', ${points}, 'test', gen_random_uuid(), current_date)`);
const grants = (rewardId: string) =>
  q<{ contact_id: string; grant_source: string }>(sql`select contact_id, grant_source from community_member_rewards where reward_id = ${rewardId} order by grant_source`);
const channelOf = (name: string, lock: ReturnType<typeof sql> = sql`'none', '{}'::uuid[]`) =>
  id(sql`insert into community_channels (agency_id, sub_account_id, community_id, name, read_lock_mode, read_tier_ids) values (${agencyId}, ${subId}, ${general}, ${name}, ${lock}) returning id`);
const post = (channel: string, body: string) =>
  id(sql`insert into community_posts (agency_id, sub_account_id, community_id, channel_id, author_user_id, body) values (${agencyId}, ${subId}, ${general}, ${channel}, ${u.owner}, ${body}) returning id`);
const feedPosts = async (contact: string, channel: string | null = null) => {
  const feed = await call<{ posts: { id: string }[]; channels: { id: string; lock: unknown; can_post: boolean }[] } | null>(
    sql`app.community_feed_page_v2(${subId}, ${contact}, ${general}, ${channel}, 'new', 0, 50, '{}'::jsonb)`,
  );
  return feed!;
};

beforeAll(async () => {
  t = await createTestDb();
  u.owner = await t.createUser("trackb-owner@example.com");
  u.viewer = await t.createUser("trackb-viewer@example.com");
  u.stranger = await t.createUser("trackb-stranger@example.com");
  agencyId = await as(u.owner, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_agency('Agency', 'trackb-agency') as id`))[0]!.id);
  subId = await as(u.owner, async (tx) => (await tx.insert(subAccounts).values({ agencyId, name: "Client" }).returning())[0]!.id);
  await as(u.stranger, (tx) => tx.execute(sql`select app.create_agency('Other', 'trackb-other')`));
  await t.admin.insert(subAccountMembers).values([
    { agencyId, subAccountId: subId, userId: u.viewer, role: "user", modules: ["community"] },
    { agencyId, subAccountId: subId, userId: u.owner, role: "admin", modules: [] }, // reward alerts go only to people on the account
  ]);
  general = (await one<{ id: string }>(sql`select app.ensure_general_community(${subId}) as id`))!.id;
  await t.admin.execute(sql`update communities set status = 'published' where id = ${general}`);
  course = await id(sql`insert into courses (agency_id, sub_account_id, title, status) values (${agencyId}, ${subId}, 'Course', 'published') returning id`);
  mod = await id(sql`insert into course_modules (agency_id, sub_account_id, course_id, title) values (${agencyId}, ${subId}, ${course}, 'M') returning id`);
  basic = await id(sql`insert into community_tiers (agency_id, sub_account_id, portal_id, name, rank) values (${agencyId}, ${subId}, ${subId}, 'Basic', 1) returning id`);
  pro = await id(sql`insert into community_tiers (agency_id, sub_account_id, portal_id, name, rank) values (${agencyId}, ${subId}, ${subId}, 'Pro', 2) returning id`);
}, 120_000);

afterAll(async () => {
  await t?.cleanup();
});

describe("points rewards", () => {
  it("are given automatically when points cross the mark, not to members already past it", async () => {
    const early = await member("early@example.com");
    const later = await member("later@example.com");
    await ledger(early, 150);
    await ledger(later, 50);
    const hundred = await id(sql`insert into community_point_rewards (agency_id, sub_account_id, portal_id, name, min_points, reward_type, team_message)
      values (${agencyId}, ${subId}, ${subId}, 'Hundred club', 100, 'notify_team', 'Send them a welcome note') returning id`);
    await ledger(later, 40);
    expect(await grants(hundred)).toEqual([]);
    await ledger(later, 20);
    expect(await grants(hundred)).toEqual([{ contact_id: later, grant_source: "auto" }]);
    // More points don't give it twice; the member already past it still doesn't have it.
    await ledger(later, 50);
    await ledger(early, 10);
    expect((await grants(hundred)).map((g) => g.contact_id)).toEqual([later]);
    // The team's alert, with the reward's own message.
    const alert = await one<{ title: string; body: string; link: string }>(
      sql`select title, body, link from team_notifications where kind = 'community_reward' and user_id = ${u.owner} and sub_account_id = ${subId}`,
    );
    expect(alert).toMatchObject({ title: "later Tester reached Hundred club", body: "Send them a welcome note" });
    expect(alert!.link).toBe(`/s/${subId}/learning/rewards?tab=earned`);
  });

  it("waits for active_from, and a disabled reward gives nothing", async () => {
    const m = await member("future@example.com");
    const future = await id(sql`insert into community_point_rewards (agency_id, sub_account_id, portal_id, name, min_points, reward_type, team_message, active_from)
      values (${agencyId}, ${subId}, ${subId}, 'Later', 10, 'notify_team', null, now() + interval '1 day') returning id`);
    const off = await id(sql`insert into community_point_rewards (agency_id, sub_account_id, portal_id, name, min_points, reward_type, enabled)
      values (${agencyId}, ${subId}, ${subId}, 'Off', 10, 'notify_team', false) returning id`);
    await ledger(m, 20);
    expect(await grants(future)).toEqual([]);
    expect(await grants(off)).toEqual([]);
  });

  it("a retroactive run gives it once to members already past the mark, as the team", async () => {
    const past = await member("past@example.com");
    const below = await member("below@example.com");
    await ledger(past, 300);
    await ledger(below, 100);
    const badge = await id(sql`insert into community_badges (agency_id, sub_account_id, portal_id, name, criteria) values (${agencyId}, ${subId}, ${subId}, 'Gold', 'manual') returning id`);
    const gold = await id(sql`insert into community_point_rewards (agency_id, sub_account_id, portal_id, name, min_points, reward_type, badge_id)
      values (${agencyId}, ${subId}, ${subId}, 'Gold', 250, 'badge', ${badge}) returning id`);
    expect(await pgError(as(u.stranger, (tx) => tx.execute(sql`select app.point_reward_retroactive(${gold})`)))).toBe("42501");
    const n = await as(u.owner, async (tx) => (await tx.execute<{ n: number }>(sql`select app.point_reward_retroactive(${gold}) as n`))[0]!.n);
    expect(n).toBe(1);
    expect(await grants(gold)).toEqual([{ contact_id: past, grant_source: "retroactive" }]);
    expect(await one(sql`select granted_by from community_member_rewards where reward_id = ${gold}`)).toEqual({ granted_by: u.owner });
    expect(await one(sql`select retroactive_granted_at is not null as done from community_point_rewards where id = ${gold}`)).toEqual({ done: true });
    // The badge comes with it.
    expect(await one(sql`select automatic from community_member_badges where badge_id = ${badge} and contact_id = ${past}`)).toEqual({ automatic: true });
    // Once per reward.
    expect(await pgError(as(u.owner, (tx) => tx.execute(sql`select app.point_reward_retroactive(${gold})`)))).toBe("22023");
    // A manual grant (RLS: as themselves) gives the badge too, not automatic.
    await as(u.owner, (tx) =>
      tx.execute(sql`insert into community_member_rewards (agency_id, sub_account_id, reward_id, contact_id, grant_source, granted_by)
        values (${agencyId}, ${subId}, ${gold}, ${below}, 'manual', ${u.owner})`),
    );
    expect(await one(sql`select automatic, awarded_by from community_member_badges where badge_id = ${badge} and contact_id = ${below}`)).toEqual({
      automatic: false,
      awarded_by: u.owner,
    });
    // No team alert for grants the team made itself.
    expect(await q(sql`select 1 from team_notifications where kind = 'community_reward' and title like '%Gold%'`)).toEqual([]);
  });

  it("the member sees the portal's rewards and which they have", async () => {
    const m = await member("seer@example.com");
    await ledger(m, 120);
    const view = await call<{ points: number; rewards: { name: string; earned_at: string | null; min_points: number }[] }>(sql`app.student_rewards(${subId}, ${m})`);
    expect(view.points).toBe(120);
    const names = view.rewards.map((r) => r.name);
    expect(names).toContain("Hundred club");
    expect(names).not.toContain("Off");
    expect(view.rewards.find((r) => r.name === "Hundred club")!.earned_at).not.toBeNull();
    expect(view.rewards.find((r) => r.name === "Gold")!.earned_at).toBeNull();
  });

  it("the portal's navigation knows it has rewards", async () => {
    const m = await member("nav@example.com");
    const nav = await call<{ journey: boolean; rewards: boolean }>(sql`app.student_growth_nav(${subId}, ${m})`);
    expect(nav.rewards).toBe(true);
  });
});

describe("channel read locks", () => {
  it("a points-reward channel is closed until the member earns its reward", async () => {
    const vip = await channelOf("vip", sql`'points_reward', '{}'::uuid[]`);
    const open = await channelOf("open");
    const unlock = await id(sql`insert into community_point_rewards (agency_id, sub_account_id, portal_id, name, min_points, reward_type, channel_id)
      values (${agencyId}, ${subId}, ${subId}, 'VIP room', 500, 'unlock_channel', ${vip}) returning id`);
    const secret = await post(vip, "secret");
    const hello = await post(open, "hello");
    const m = await member("locked@example.com");
    await ledger(m, 450);

    let feed = await feedPosts(m);
    expect(feed.posts.map((p) => p.id)).toContain(hello);
    expect(feed.posts.map((p) => p.id)).not.toContain(secret);
    const ch = feed.channels.find((c) => c.id === vip)!;
    expect(ch.can_post).toBe(false);
    expect(ch.lock).toEqual({ mode: "points_reward", tiers: null, reward: { id: unlock, name: "VIP room", min_points: 500 }, my_points: 450 });
    expect(feed.channels.find((c) => c.id === open)!.lock).toBeNull();
    expect(await call(sql`app.community_post(${subId}, ${m}, ${secret})`)).toBeNull();
    expect(await call(sql`app.channel_readable(${subId}, ${m}, ${vip})`)).toBe(false);
    expect((await call<{ lock: unknown }>(sql`app.student_channel_info(${subId}, ${m}, ${vip})`)).lock).not.toBeNull();
    // Comments and likes on a locked channel's posts are refused, whichever function adds them.
    expect(await pgError(t.admin.execute(sql`insert into community_comments (agency_id, sub_account_id, post_id, author_contact_id, body) values (${agencyId}, ${subId}, ${secret}, ${m}, 'hi')`))).toBe("42501");
    expect(await pgError(t.admin.execute(sql`insert into community_likes (agency_id, sub_account_id, post_id, contact_id) values (${agencyId}, ${subId}, ${secret}, ${m})`))).toBe("42501");
    // And posts.
    expect(await pgError(t.admin.execute(sql`insert into community_posts (agency_id, sub_account_id, community_id, channel_id, author_contact_id, body) values (${agencyId}, ${subId}, ${general}, ${vip}, ${m}, 'me too')`))).toBe("22023");

    await ledger(m, 60);
    feed = await feedPosts(m);
    expect(feed.posts.map((p) => p.id)).toContain(secret);
    expect(feed.channels.find((c) => c.id === vip)!.lock).toBeNull();
    expect(feed.channels.find((c) => c.id === vip)!.can_post).toBe(true);
    await t.admin.execute(sql`insert into community_comments (agency_id, sub_account_id, post_id, author_contact_id, body) values (${agencyId}, ${subId}, ${secret}, ${m}, 'hi')`);
  });

  it("a tier channel opens for its tiers or a higher one; moderators always read", async () => {
    const pros = await channelOf("pros", sql`'tier', ARRAY[${basic}]::uuid[]`);
    const p = await post(pros, "members only");
    const none = await member("notier@example.com");
    const higher = await member("higher@example.com");
    const moderator = await member("mod@example.com");
    await t.admin.execute(sql`insert into community_member_tiers (agency_id, sub_account_id, portal_id, contact_id, tier_id) values (${agencyId}, ${subId}, ${subId}, ${higher}, ${pro})`);
    await t.admin.execute(sql`insert into community_roles (agency_id, sub_account_id, community_id, contact_id, role) values (${agencyId}, ${subId}, ${general}, ${moderator}, 'moderator')`);
    expect(await call(sql`app.channel_readable(${subId}, ${none}, ${pros})`)).toBe(false);
    expect(await call(sql`app.channel_readable(${subId}, ${higher}, ${pros})`)).toBe(true);
    expect(await call(sql`app.channel_readable(${subId}, ${moderator}, ${pros})`)).toBe(true);
    const lock = (await feedPosts(none, pros)).channels.find((c) => c.id === pros)!.lock as { tiers: { name: string }[] };
    expect(lock.tiers.map((x) => x.name)).toEqual(["Basic"]);
    expect((await feedPosts(none, pros)).posts).toEqual([]);
    expect((await feedPosts(higher, pros)).posts.map((x) => x.id)).toEqual([p]);
  });
});

describe("lesson reward locks", () => {
  it("a reward-locked lesson opens only once the member earned its reward", async () => {
    const locked = await id(sql`insert into course_lessons (agency_id, sub_account_id, course_id, module_id, title, reward_locked, free_preview)
      values (${agencyId}, ${subId}, ${course}, ${mod}, 'Bonus', true, true) returning id`);
    const unlock = await id(sql`insert into community_point_rewards (agency_id, sub_account_id, portal_id, name, min_points, reward_type, lesson_id)
      values (${agencyId}, ${subId}, ${subId}, 'Bonus lesson', 1000, 'unlock_lesson', ${locked}) returning id`);
    const m = await member("learner@example.com");
    const e = await id(sql`insert into course_enrollments (agency_id, sub_account_id, course_id, contact_id) values (${agencyId}, ${subId}, ${course}, ${m}) returning id`);
    expect(await call(sql`app.student_lesson_open(${e}, ${locked})`)).toBe(false);
    expect(await call(sql`app.student_lesson(${subId}, ${m}, ${locked})`)).toBeNull();
    const outline = await call<{ modules: { lessons: { id: string; open: boolean; reward_lock: unknown }[] }[] }>(sql`app.student_course(${subId}, ${m}, ${course})`);
    const l = outline.modules[0]!.lessons.find((x) => x.id === locked)!;
    expect(l.open).toBe(false);
    expect(l.reward_lock).toEqual({ reward: { id: unlock, name: "Bonus lesson", min_points: 1000 }, my_points: 0 });
    // Never a free preview while locked.
    expect(await call<{ lesson: unknown }>(sql`app.student_course_preview(${subId}, ${m}, ${course}, ${locked})`)).toMatchObject({ lesson: null, lessons: [] });

    await ledger(m, 1000);
    expect(await call(sql`app.student_lesson_open(${e}, ${locked})`)).toBe(true);
    expect(await call(sql`app.student_lesson(${subId}, ${m}, ${locked})`)).not.toBeNull();
    const after = await call<{ modules: { lessons: { id: string; reward_lock: unknown }[] }[] }>(sql`app.student_course(${subId}, ${m}, ${course})`);
    expect(after.modules[0]!.lessons.find((x) => x.id === locked)!.reward_lock).toBeNull();
  });
});

describe("member journey", () => {
  it("records automatic steps when met and shows the member their steps", async () => {
    const posts = await channelOf("intros");
    const auto = await id(sql`insert into community_journey_steps (agency_id, sub_account_id, portal_id, phase_name, title, position, completion_type, rule_kind, rule_config)
      values (${agencyId}, ${subId}, ${subId}, 'Start', 'Introduce yourself', 1, 'auto', 'channel_post_count', ${JSON.stringify({ channel_id: posts, count: 1 })}::jsonb) returning id`);
    const manual = await id(sql`insert into community_journey_steps (agency_id, sub_account_id, portal_id, phase_name, title, position, required_tier_id)
      values (${agencyId}, ${subId}, ${subId}, 'Start', 'Book your kickoff call', 2, ${pro}) returning id`);
    const m = await member("journey@example.com");
    let j = await call<{ effort_only: boolean; steps: { id: string; completed_at: string | null; ticked_by: string | null }[] }>(sql`app.student_journey(${subId}, ${m})`);
    // The kickoff step is for Pro members only.
    expect(j.steps.map((s) => s.id)).toEqual([auto]);
    expect(j.steps[0]!.completed_at).toBeNull();
    expect(await call(sql`app.student_journey_tick(${subId}, ${m}, ${manual}, true)`)).toBe(false);
    await t.admin.execute(sql`insert into community_member_tiers (agency_id, sub_account_id, portal_id, contact_id, tier_id) values (${agencyId}, ${subId}, ${subId}, ${m}, ${pro})`);
    // Members tick their own manual steps; not automatic ones.
    expect(await call(sql`app.student_journey_tick(${subId}, ${m}, ${manual}, true)`)).toBe(true);
    expect(await call(sql`app.student_journey_tick(${subId}, ${m}, ${auto}, true)`)).toBe(false);
    j = await call(sql`app.student_journey(${subId}, ${m})`);
    expect(j.steps.map((s) => [s.id, s.ticked_by])).toEqual([[auto, null], [manual, "self"]]);
    expect(await call(sql`app.student_journey_tick(${subId}, ${m}, ${manual}, false)`)).toBe(true);
    // A step the team ticked stays ticked.
    await as(u.owner, (tx) =>
      tx.execute(sql`insert into community_member_journey_progress (agency_id, sub_account_id, step_id, contact_id, completed_source, completed_by)
        values (${agencyId}, ${subId}, ${manual}, ${m}, 'manual', ${u.owner})`),
    );
    expect(await call(sql`app.student_journey_tick(${subId}, ${m}, ${manual}, false)`)).toBe(false);
    await t.admin.execute(sql`insert into community_posts (agency_id, sub_account_id, community_id, channel_id, author_contact_id, body) values (${agencyId}, ${subId}, ${general}, ${posts}, ${m}, 'Hi all')`);
    j = await call(sql`app.student_journey(${subId}, ${m})`);
    expect(j.steps[0]!.completed_at).not.toBeNull();
    expect(await one(sql`select completed_source from community_member_journey_progress where step_id = ${auto} and contact_id = ${m}`)).toEqual({ completed_source: "auto" });
    // The team's sync: as a person with Community; strangers can't.
    expect(await pgError(as(u.stranger, (tx) => tx.execute(sql`select app.journey_sync(${subId}, null)`)))).toBe("42501");
    const n = await as(u.viewer, async (tx) => (await tx.execute<{ n: number }>(sql`select app.journey_sync(${subId}, null) as n`))[0]!.n);
    expect(n).toBe(0);
  });

  it("effort-only mode refuses results steps and hides existing ones from members", async () => {
    const results = await id(sql`insert into community_journey_steps (agency_id, sub_account_id, portal_id, phase_name, title, is_effort_only)
      values (${agencyId}, ${subId}, ${subId}, 'Results', 'Lose 5 kg', false) returning id`);
    await t.admin.execute(sql`insert into community_engagement_settings (agency_id, sub_account_id, portal_id, effort_only_mode) values (${agencyId}, ${subId}, ${subId}, true)
      on conflict (portal_id) do update set effort_only_mode = true`);
    expect(
      await pgError(
        as(u.owner, (tx) =>
          tx.execute(sql`insert into community_journey_steps (agency_id, sub_account_id, portal_id, phase_name, title, is_effort_only)
            values (${agencyId}, ${subId}, ${subId}, 'Results', 'Earn ₹1 lakh', false)`),
        ),
      ),
    ).toBe("22023");
    const effort = await id(sql`insert into community_journey_steps (agency_id, sub_account_id, portal_id, phase_name, title) values (${agencyId}, ${subId}, ${subId}, 'Effort', 'Show up to 4 calls') returning id`);
    expect(await pgError(as(u.owner, (tx) => tx.execute(sql`update community_journey_steps set is_effort_only = false where id = ${effort}`)))).toBe("22023");
    const m = await member("effort@example.com");
    const j = await call<{ effort_only: boolean; steps: { id: string }[] }>(sql`app.student_journey(${subId}, ${m})`);
    expect(j.effort_only).toBe(true);
    expect(j.steps.map((s) => s.id)).toContain(effort);
    expect(j.steps.map((s) => s.id)).not.toContain(results);
    await t.admin.execute(sql`update community_engagement_settings set effort_only_mode = false where portal_id = ${subId}`);
  });
});
