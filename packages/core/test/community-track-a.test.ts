import { withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  awardCustomPointAction,
  createAgency,
  createSubAccount,
  deleteLevel,
  effortOnlyConflicts,
  ensureGeneralCommunity,
  getEngagementSettings,
  getLevels,
  getPointsRules,
  listChannelPointsRules,
  listLevelSteps,
  markEventAttendance,
  memberPointsLog,
  POINTS_RULE_KEYS,
  saveChannelPointsRule,
  portalLevelLooks,
  saveCustomPointAction,
  saveLevel,
  saveLevelStep,
  setEngagementSettings,
  setLevels,
  studentEngagement,
  unmarkEventAttendance,
} from "../src";

// Track A (docs/COMMUNITY.md): effort-only mode, the new rules, channel points, custom actions, levels up to 20 with
// steps and tiers, and attendance marked by hand.

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let general: string;
let wins: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const one = async <T>(q: ReturnType<typeof sql>) => (await t.admin.execute<T & Record<string, unknown>>(q))[0]!;
async function member(email: string) {
  const { id } = await one<{ id: string }>(sql`insert into contacts (agency_id, sub_account_id, first_name, email) values (${agencyId}, ${subAccountId}, 'M', ${email}) returning id`);
  await t.admin.execute(sql`insert into community_members (agency_id, sub_account_id, community_id, contact_id) values (${agencyId}, ${subAccountId}, ${general}, ${id})`);
  return id;
}

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr-ta" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Fit Club" }));
  general = (await as((tx) => ensureGeneralCommunity(tx, { agencyId, subAccountId })))!;
  await t.admin.execute(sql`update communities set status = 'published' where id = ${general}`);
  wins = (await one<{ id: string }>(sql`insert into community_channels (agency_id, sub_account_id, community_id, name) values (${agencyId}, ${subAccountId}, ${general}, 'wins') returning id`)).id;
}, 120_000);

afterAll(async () => {
  await t?.cleanup();
});

describe("points", () => {
  it("has the four new rules with their defaults", async () => {
    expect(POINTS_RULE_KEYS.slice(-4)).toEqual(["intro_post", "module_completed", "course_completed", "replay_watched"]);
    const rules = await as((tx) => getPointsRules(tx, subAccountId));
    expect(rules.find((r) => r.key === "intro_post")).toMatchObject({ points: 5, enabled: true });
  });

  it("channel rules and custom actions show by name in the member's log", async () => {
    await as((tx) => saveChannelPointsRule(tx, scope(), { channelId: wins, points: 4, dailyCap: 8 }));
    expect(await as((tx) => listChannelPointsRules(tx, subAccountId))).toMatchObject([{ channelName: "wins", points: 4, dailyCap: 8, countsAsCheckin: false }]);
    const action = await as((tx) => saveCustomPointAction(tx, scope(), { label: "Shared a win", points: 3 }));
    expect(action.actionKey).toBe("shared_a_win");
    await expect(as((tx) => saveCustomPointAction(tx, scope(), { label: "Zero", points: 0 }))).rejects.toThrow("At least 1 point");
    const m = await member("log@example.com");
    await t.admin.execute(sql`insert into community_posts (agency_id, sub_account_id, community_id, channel_id, author_contact_id, body) values (${agencyId}, ${subAccountId}, ${general}, ${wins}, ${m}, 'Won!')`);
    expect(await as((tx) => awardCustomPointAction(tx, scope(), { contactId: m, actionKey: "shared_a_win", note: "Nice" }))).toBe(3);
    await expect(as((tx) => awardCustomPointAction(tx, scope(), { contactId: m, actionKey: "nope" }))).rejects.toThrow("no such action");
    const log = await as((tx) => memberPointsLog(tx, subAccountId, m));
    expect(log.entries.map((e) => e.label).sort()).toEqual(["Post in #wins", "Shared a win", "Write your introduction post"]);
    expect(log.total).toBe(4 + 3 + 5);
  });
});

describe("levels up to 20", () => {
  it("keeps steps with their level, moves later levels down, and checks points only among points levels", async () => {
    const tier = (await one<{ id: string }>(sql`insert into community_tiers (agency_id, sub_account_id, portal_id, name, rank) values (${agencyId}, ${subAccountId}, ${subAccountId}, 'VIP', 1) returning id`)).id;
    const levels = Array.from({ length: 12 }, (_, i) => ({ level: i + 1, name: `L${i + 1}`, minPoints: i * 10 }));
    await as((tx) => setLevels(tx, scope(), levels));
    await as((tx) => saveLevel(tx, scope(), { level: 5, unlockMode: "steps", minPoints: 0 }));
    await as((tx) => saveLevel(tx, scope(), { level: 7, requiredTierId: tier }));
    await expect(as((tx) => saveLevel(tx, scope(), { level: 6, minPoints: 5 }))).rejects.toThrow("Level 6 needs more points than level 4");
    await as((tx) => saveLevelStep(tx, scope(), { level: 5, kind: "checkin_streak", days: 3 }));
    await expect(as((tx) => saveLevelStep(tx, scope(), { level: 4, kind: "checkin_streak", days: 3 }))).rejects.toThrow("unlocks by points");
    await expect(as((tx) => saveLevelStep(tx, scope(), { level: 5, kind: "channel_post_count", target: crypto.randomUUID() }))).rejects.toThrow(
      "Pick a channel of this portal",
    );
    // Renaming all levels keeps level 5's mode and its step.
    await as((tx) => setLevels(tx, scope(), levels.map((l) => ({ ...l, name: `New ${l.level}`, ...(l.level === 5 ? { minPoints: 0 } : {}) }))));
    let now = await as((tx) => getLevels(tx, subAccountId));
    expect(now.levels[4]).toMatchObject({ name: "New 5", unlockMode: "steps" });
    expect(now.levels[6]).toMatchObject({ requiredTierId: tier });
    // How a level looks is kept by a save that leaves it out, and cleared by an empty one.
    await as((tx) => saveLevel(tx, scope(), { level: 7, icon: "rocket", badge: "gold_trophy", badgeImageUrl: "https://example.com/b.png", description: "Pros only", reward: "A free call" }));
    await as((tx) => setLevels(tx, scope(), now.levels.map((l) => ({ level: l.level, name: l.name, minPoints: l.minPoints }))));
    now = await as((tx) => getLevels(tx, subAccountId));
    expect(now.levels[6]).toMatchObject({ icon: "rocket", badge: "gold_trophy", badgeImageUrl: "https://example.com/b.png", description: "Pros only", reward: "A free call" });
    await as((tx) => saveLevel(tx, scope(), { level: 7, icon: null, badgeImageUrl: "", reward: null }));
    now = await as((tx) => getLevels(tx, subAccountId));
    expect(now.levels[6]).toMatchObject({ icon: null, badge: "gold_trophy", badgeImageUrl: null, description: "Pros only", reward: null });
    await expect(as((tx) => saveLevel(tx, scope(), { level: 7, badgeImageUrl: "javascript:alert(1)" }))).rejects.toThrow();
    expect((await as((tx) => listLevelSteps(tx, subAccountId))).map((s) => s.level)).toEqual([5]);
    // Removing level 3: 5 becomes 4, with its step.
    await as((tx) => deleteLevel(tx, scope(), 3));
    now = await as((tx) => getLevels(tx, subAccountId));
    expect(now.levels).toHaveLength(11);
    expect(now.levels[3]).toMatchObject({ name: "New 5", unlockMode: "steps" });
    expect((await as((tx) => listLevelSteps(tx, subAccountId))).map((s) => s.level)).toEqual([4]);
    // Up to 20 levels.
    await as((tx) => setLevels(tx, scope(), Array.from({ length: 20 }, (_, i) => ({ level: i + 1, name: `L${i + 1}`, minPoints: i * 10 }))));
    expect((await as((tx) => getLevels(tx, subAccountId))).levels).toHaveLength(20);
    await expect(as((tx) => saveLevel(tx, scope(), { name: "Too many" }))).rejects.toThrow("At most 20 levels");
  });
});

describe("the feed's right rail", () => {
  it("saves its order and hidden boxes, and other widget saves keep them", async () => {
    const rail = [{ key: "leaderboard" as const, show: true }, { key: "groups" as const, show: false }];
    await as((tx) => setEngagementSettings(tx, scope(), { widgets: { rail } }));
    await as((tx) => setEngagementSettings(tx, scope(), { widgets: { countdown: { enabled: true } } }));
    expect((await as((tx) => getEngagementSettings(tx, subAccountId))).widgets.rail!.slice(0, 2)).toEqual(rail);
    expect((await server((tx) => portalLevelLooks(tx, subAccountId))).rail.slice(0, 3)).toEqual([...rail, { key: "about", show: true }]);
  });
});

describe("effort-only mode", () => {
  it("keeps level steps to effort, and shows members the team's note", async () => {
    await as((tx) => saveLevel(tx, scope(), { level: 2, unlockMode: "both" }));
    const income = await as((tx) => saveCustomPointAction(tx, scope(), { label: "Hit income goal", points: 10, isEffortOnly: false }));
    await as((tx) => saveLevelStep(tx, scope(), { level: 2, kind: "custom_action", target: income.actionKey }));
    expect(await as((tx) => effortOnlyConflicts(tx, subAccountId))).toEqual(["level 2: Hit income goal"]);
    await expect(as((tx) => setEngagementSettings(tx, scope(), { effortOnlyMode: true }))).rejects.toThrow("count results, not effort");
    await t.admin.execute(sql`delete from community_level_requirements where portal_id = ${subAccountId} and kind = 'custom_action'`);
    await as((tx) => setEngagementSettings(tx, scope(), { effortOnlyMode: true, winsChannelId: wins, effortOnlyNotice: "We celebrate showing up." }));
    expect(await as((tx) => getEngagementSettings(tx, subAccountId))).toMatchObject({ effortOnlyMode: true, winsChannelId: wins, effortOnlyNotice: "We celebrate showing up." });
    await expect(as((tx) => saveLevelStep(tx, scope(), { level: 2, kind: "custom_action", target: income.actionKey }))).rejects.toThrow("counts a result");
    await expect(as((tx) => saveLevelStep(tx, scope(), { level: 2, kind: "app_event", target: "weight_logged", effortOnlySafe: false }))).rejects.toThrow(
      "only count effort",
    );
    await as((tx) => saveLevelStep(tx, scope(), { level: 2, kind: "events_attended", count: 2 }));
    const effort = await as((tx) => saveCustomPointAction(tx, scope(), { label: "Did the workout", points: 2 }));
    await as((tx) => saveLevelStep(tx, scope(), { level: 2, kind: "custom_action", target: effort.actionKey }));
    await expect(as((tx) => saveCustomPointAction(tx, scope(), { id: effort.id, isEffortOnly: false }))).rejects.toThrow("has to stay an effort action");
    await expect(as((tx) => setEngagementSettings(tx, scope(), { winsChannelId: crypto.randomUUID() }))).rejects.toThrow();
    const m = await member("panel@example.com");
    expect(await server((tx) => studentEngagement(tx, subAccountId, m))).toMatchObject({ effort_only: true, effort_only_notice: "We celebrate showing up." });
  });
});

describe("attendance by hand", () => {
  it("marks members for a past date once, and unmarks them", async () => {
    const ev = (
      await one<{ id: string }>(sql`insert into community_events (agency_id, sub_account_id, community_id, title, starts_at, duration_minutes, join_type, location)
        values (${agencyId}, ${subAccountId}, ${general}, 'Call', date_trunc('minute', now()) - interval '1 day', 60, 'link', 'https://zoom.us/j/1') returning id`)
    ).id;
    const at = new Date((await one<{ s: string }>(sql`select starts_at::text as s from community_events where id = ${ev}`)).s);
    const [a, b] = [await member("a@example.com"), await member("b@example.com")];
    expect(await as((tx) => markEventAttendance(tx, scope(), { eventId: ev, occursAt: at, contactIds: [a, b], note: "On the call" }))).toEqual({ added: 2, already: 0 });
    expect(await as((tx) => markEventAttendance(tx, scope(), { eventId: ev, occursAt: at, contactIds: [a] }))).toEqual({ added: 0, already: 1 });
    await expect(as((tx) => markEventAttendance(tx, scope(), { eventId: ev, occursAt: new Date(at.getTime() + 3600_000), contactIds: [a] }))).rejects.toThrow(
      "Pick one of this event's dates",
    );
    expect(await as((tx) => unmarkEventAttendance(tx, scope(), { eventId: ev, occursAt: at, contactIds: [b] }))).toEqual({ removed: 1 });
    const pts = await one<{ n: number }>(sql`select coalesce(sum(points), 0)::int as n from community_points_ledger where contact_id = ${b} and rule_key = 'event_attended'`);
    expect(pts.n).toBe(0);
  });
});
