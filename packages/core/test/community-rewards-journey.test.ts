import { withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addLesson,
  addModule,
  adjustMemberPoints,
  communityFeed,
  createAgency,
  createCourse,
  createSubAccount,
  deleteJourneyStep,
  enrollByEmail,
  ensureGeneralCommunity,
  grantRewardManually,
  grantRewardRetroactively,
  journeyOverview,
  journeyPhases,
  journeyResultWord,
  listChannelLocks,
  listJourneySteps,
  listLessonLocks,
  listPointRewards,
  listRewardGrants,
  markJourneyStep,
  memberJourneyProgress,
  revokeMemberReward,
  saveBadge,
  saveJourneyStep,
  savePointReward,
  setChannelReadLock,
  studentJourney,
  studentRewards,
  studentTickJourneyStep,
  unmarkJourneyStep,
  updateCourse,
  UserFacingError,
} from "../src";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let courseId: string;
let lesson: string;
let priya: string;
let asha: string;
let generalId: string;
let generalChannel: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const contactId = async (email: string) => (await t.admin.execute<{ id: string }>(sql`select id from contacts where email = ${email}`))[0]!.id;
const points = (contact: string, n: number) => as((tx) => adjustMemberPoints(tx, scope(), { contactId: contact, points: String(n), note: "test" }));

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
  courseId = await as((tx) => createCourse(tx, scope(), "Bootcamp"));
  await as((tx) => updateCourse(tx, subAccountId, courseId, { title: "Bootcamp", description: "", coverImageUrl: "", status: "published" }));
  await as((tx) => addModule(tx, { agencyId, subAccountId }, courseId, "Week 1"));
  const mod = (await t.admin.execute<{ id: string }>(sql`select id from course_modules where course_id = ${courseId}`))[0]!.id;
  lesson = await as((tx) => addLesson(tx, { agencyId, subAccountId }, courseId, mod, "Bonus"));
  for (const [email, name] of [["priya@example.com", "Priya Sharma"], ["asha@example.com", "Asha Rao"]] as const) {
    await as((tx) => enrollByEmail(tx, scope(), courseId, { email, name }));
  }
  [priya, asha] = [await contactId("priya@example.com"), await contactId("asha@example.com")];
  generalId = (await as((tx) => ensureGeneralCommunity(tx, { agencyId, subAccountId })))!;
  generalChannel = (await server((tx) => communityFeed(tx, subAccountId, priya, generalId, null)))!.channels.find((c) => c.name === "General")!.id;
});

afterAll(async () => {
  await t?.cleanup();
});

describe("points rewards", () => {
  it("an unlock-channel reward locks the channel and opens it when points cross the mark", async () => {
    await points(asha, 300);
    const r = await as((tx) => savePointReward(tx, scope(), { name: "Inner circle", minPoints: 200, rewardType: "unlock_channel", channelId: generalChannel }));
    expect(r.locked).toBe("channel");
    expect(r.retroactive).toBeNull();
    const locks = await as((tx) => listChannelLocks(tx, subAccountId));
    expect(locks.find((c) => c.id === generalChannel)).toMatchObject({ mode: "points_reward", rewards: [{ name: "Inner circle", minPoints: 200 }] });

    const ch = async (who: string) => (await server((tx) => communityFeed(tx, subAccountId, who, generalId, null)))!.channels.find((c) => c.id === generalChannel)!;
    expect(((await ch(priya)) as { lock?: { reward: { min_points: number } } }).lock?.reward.min_points).toBe(200);
    // Asha was already past it when the reward started: not automatic.
    expect(((await ch(asha)) as { lock?: unknown }).lock).not.toBeNull();

    await points(priya, 150);
    await points(priya, 60);
    expect(((await ch(priya)) as { lock?: unknown }).lock).toBeNull();
    const list = await as((tx) => listPointRewards(tx, subAccountId));
    expect(list.find((x) => x.id === r.id)).toMatchObject({ earned: 1, pastMark: 1, target: "#General" });

    // The one-time catch-up gives it to Asha; a second run is refused.
    expect(await as((tx) => grantRewardRetroactively(tx, subAccountId, r.id))).toBe(1);
    await expect(as((tx) => grantRewardRetroactively(tx, subAccountId, r.id))).rejects.toThrow(UserFacingError);
    const grants = await as((tx) => listRewardGrants(tx, subAccountId, { rewardId: r.id }));
    expect(grants.map((g) => [g.member, g.grantSource]).sort()).toEqual([["Asha Rao", "retroactive"], ["Priya Sharma", "auto"]]);
    // Unlock for everyone again.
    await as((tx) => setChannelReadLock(tx, subAccountId, generalChannel, { mode: "none" }));
  });

  it("can be given to members already past the mark when it's created, and by hand", async () => {
    const badgeId = await as((tx) => saveBadge(tx, scope(), { name: "Star", criteria: "manual" }));
    const r = await as((tx) => savePointReward(tx, scope(), { name: "Star", minPoints: 100, rewardType: "badge", badgeId: badgeId! }, { retroactive: true }));
    expect(r.retroactive).toBe(2);
    const priyaView = await server((tx) => studentRewards(tx, subAccountId, priya));
    expect(priyaView!.rewards.find((x) => x.id === r.id)).toMatchObject({ type: "badge", badge: { name: "Star" } });
    expect(priyaView!.rewards.find((x) => x.id === r.id)!.earned_at).not.toBeNull();
    expect(await as((tx) => revokeMemberReward(tx, subAccountId, r.id, asha))).toEqual({ revoked: true });
    expect(await as((tx) => grantRewardManually(tx, scope(), r.id, asha))).toEqual({ granted: true });
    expect((await as((tx) => listRewardGrants(tx, subAccountId, { contactId: asha, rewardId: r.id })))[0]!.grantSource).toBe("manual");
  });

  it("an unlock-lesson reward locks the lesson", async () => {
    const r = await as((tx) => savePointReward(tx, scope(), { name: "Bonus", minPoints: 10_000, rewardType: "unlock_lesson", lessonId: lesson }));
    expect(r.locked).toBe("lesson");
    expect(await as((tx) => listLessonLocks(tx, subAccountId))).toEqual([{ id: lesson, title: "Bonus", course: "Bootcamp", locked: true, rewards: [{ id: r.id, name: "Bonus", minPoints: 10_000 }] }]);
    await expect(as((tx) => savePointReward(tx, scope(), { name: "x", minPoints: 5, rewardType: "unlock_lesson" }))).rejects.toThrow(/lesson/);
  });

  it("a tier lock needs tiers", async () => {
    await expect(as((tx) => setChannelReadLock(tx, subAccountId, generalChannel, { mode: "tier", tierIds: [] }))).rejects.toThrow(/tier/);
  });
});

describe("member journey", () => {
  it("builds steps in phases, records automatic ones and lets members tick manual ones", async () => {
    const intro = await as((tx) =>
      saveJourneyStep(tx, scope(), { phaseName: "Week 1", title: "Say hello", completionType: "auto", ruleKind: "channel_post_count", ruleConfig: { channel_id: generalChannel, count: "1" } }),
    );
    const call = await as((tx) => saveJourneyStep(tx, scope(), { phaseName: "Week 1", title: "Book your kickoff call" }));
    const later = await as((tx) => saveJourneyStep(tx, scope(), { phaseName: "Week 2", title: "Finish the first lesson", completionType: "auto", ruleKind: "lesson_completed", ruleConfig: { lesson_id: lesson } }));
    const steps = await as((tx) => listJourneySteps(tx, subAccountId));
    expect(journeyPhases(steps).map((p) => [p.phase, p.steps.map((s) => s.id)])).toEqual([
      ["Week 1", [intro.id, call.id]],
      ["Week 2", [later.id]],
    ]);
    await expect(as((tx) => saveJourneyStep(tx, scope(), { phaseName: "X", title: "Y", completionType: "auto" }))).rejects.toThrow();

    await t.admin.execute(sql`insert into community_posts (agency_id, sub_account_id, community_id, channel_id, author_contact_id, body) values (${agencyId}, ${subAccountId}, ${generalId}, ${generalChannel}, ${priya}, 'Hi')`);
    const j = await server((tx) => studentJourney(tx, subAccountId, priya));
    expect(j!.steps.map((s) => [s.title, s.completed_at !== null])).toEqual([
      ["Say hello", true],
      ["Book your kickoff call", false],
      ["Finish the first lesson", false],
    ]);
    expect(await server((tx) => studentTickJourneyStep(tx, subAccountId, priya, call.id, true))).toBe(true);
    expect(await server((tx) => studentTickJourneyStep(tx, subAccountId, priya, intro.id, false))).toBe(false);

    // The team: one member's progress (with a sync), ticking a step for them, and the overview.
    const progress = await as((tx) => memberJourneyProgress(tx, subAccountId, asha));
    expect(progress).toEqual([]);
    expect(await as((tx) => markJourneyStep(tx, scope(), call.id, asha, "Booked on the call"))).toEqual({ marked: true });
    expect((await as((tx) => memberJourneyProgress(tx, subAccountId, asha)))[0]).toMatchObject({ stepId: call.id, source: "manual", note: "Booked on the call" });
    const overview = await as((tx) => journeyOverview(tx, subAccountId));
    expect(overview.find((o) => o.contactId === priya)?.completed).toBe(2);
    expect(await as((tx) => unmarkJourneyStep(tx, subAccountId, call.id, asha))).toEqual({ unmarked: 1 });
    await as((tx) => deleteJourneyStep(tx, subAccountId, later.id));
  });

  it("effort-only mode refuses steps about health numbers or money", async () => {
    expect(journeyResultWord("Lose 5 kg by week 4")).toBe("kg");
    expect(journeyResultWord("Hit ₹1 lakh in sales")).toBe("₹");
    expect(journeyResultWord("Post your weekly win")).toBeNull();
    expect(journeyResultWord("Earn your first badge")).toBeNull();
    await t.admin.execute(sql`insert into community_engagement_settings (agency_id, sub_account_id, portal_id, effort_only_mode) values (${agencyId}, ${subAccountId}, ${subAccountId}, true)
      on conflict (portal_id) do update set effort_only_mode = true`);
    await expect(as((tx) => saveJourneyStep(tx, scope(), { phaseName: "Results", title: "Reach your target weight" }))).rejects.toThrow(/Effort-only/);
    await expect(as((tx) => saveJourneyStep(tx, scope(), { phaseName: "Results", title: "Track a win", isEffortOnly: false }))).rejects.toThrow(/Effort-only/);
    const ok = await as((tx) => saveJourneyStep(tx, scope(), { phaseName: "Effort", title: "Join 4 live calls", completionType: "auto", ruleKind: "events_attended", ruleConfig: { count: 4 } }));
    expect(ok.id).toBeTruthy();
    await t.admin.execute(sql`update community_engagement_settings set effort_only_mode = false where portal_id = ${subAccountId}`);
  });
});
