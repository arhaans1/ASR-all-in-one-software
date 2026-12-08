import { withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createCourse,
  createSubAccount,
  deleteScheduledPost,
  enrollByEmail,
  eventInputValue,
  getCommunity,
  getCourse,
  listScheduledPosts,
  postScheduledNow,
  rescheduleTeamPost,
  runScheduledCommunityPosts,
  saveCommunityEvent,
  scheduleTeamPost,
  setSubAccountFeature,
  updateCourse,
} from "../src";

// Scheduled community posts (docs/COMMUNITY.md "Scheduled posts").
let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let groupId: string;
let channelId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>, user = owner) => withUser(t.admin, { sub: user }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const at = (minutes: number) => eventInputValue(new Date(Date.now() + minutes * 60_000), "Asia/Kolkata");
const posts = () => t.admin.execute<{ id: string; title: string | null; body: string; author_user_id: string; poll_options: string[] | null; channel_id: string }>(sql`select id, title, body, author_user_id, poll_options, channel_id from community_posts where community_id = ${groupId} order by created_at`);
const makeDue = (id: string) => t.admin.execute(sql`update community_scheduled_posts set publish_at = now() - interval '1 minute' where id = ${id}`);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
  const courseId = await as((tx) => createCourse(tx, scope(), "Bootcamp"));
  await as((tx) => updateCourse(tx, subAccountId, courseId, { title: "Bootcamp", description: "", coverImageUrl: "", status: "published" }));
  groupId = (await as((tx) => getCourse(tx, subAccountId, courseId)))!.group!.id;
  await t.admin.execute(sql`update communities set status = 'published' where id = ${groupId}`);
  channelId = (await as((tx) => getCommunity(tx, subAccountId, groupId)))!.channels[0]!.id;
  await as((tx) => enrollByEmail(tx, scope(), courseId, { email: "priya@example.com", name: "Priya Sharma" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("scheduled community posts", () => {
  it("need a time from a minute to a year ahead, on the account's clock", async () => {
    const input = { channelId, title: "", body: "Hello", publishAt: "" };
    await expect(as((tx) => scheduleTeamPost(tx, scope(), groupId, { ...input, publishAt: "tomorrow" }))).rejects.toThrow("Pick the date and time to post it.");
    await expect(as((tx) => scheduleTeamPost(tx, scope(), groupId, { ...input, publishAt: at(-5) }))).rejects.toThrow("Pick a time in the future.");
    await expect(as((tx) => scheduleTeamPost(tx, scope(), groupId, { ...input, publishAt: at(400 * 24 * 60) }))).rejects.toThrow("Pick a time within the next year.");
    await expect(as((tx) => scheduleTeamPost(tx, scope(), groupId, { ...input, body: "  ", publishAt: at(60) }))).rejects.toThrow("Write something");
    await expect(as((tx) => scheduleTeamPost(tx, scope(), groupId, { ...input, pollOptions: "Only one", publishAt: at(60) }))).rejects.toThrow("A poll needs at least 2 answers");
    // 09:30 on the account's clock (India) is 04:00 UTC.
    const tomorrow = new Date(Date.now() + 86_400_000);
    const ymd = eventInputValue(tomorrow, "Asia/Kolkata").slice(0, 10);
    const { id, publishAt } = await as((tx) => scheduleTeamPost(tx, scope(), groupId, { ...input, publishAt: `${ymd}T09:30` }));
    expect(publishAt.toISOString()).toBe(`${ymd}T04:00:00.000Z`);
    await as((tx) => deleteScheduledPost(tx, subAccountId, id));
  });

  it("wait unseen, then the jobs tick posts them as the author's team post", async () => {
    const { id } = await as((tx) => scheduleTeamPost(tx, scope(), groupId, { channelId, title: "Week 2", body: "Live call on Friday", pollOptions: "Morning\nEvening", publishAt: at(90) }));
    const list = await as((tx) => listScheduledPosts(tx, subAccountId, groupId));
    expect(list.map((p) => [p.title, p.body, p.pollOptions, p.authorName])).toEqual([["Week 2", "Live call on Friday", ["Morning", "Evening"], "owner"]]);
    // Not due yet: nothing is posted, and members see nothing.
    expect(await runScheduledCommunityPosts(server)).toEqual({ posted: 0 });
    expect(await posts()).toEqual([]);
    await makeDue(id);
    expect(await runScheduledCommunityPosts(server)).toEqual({ posted: 1 });
    const [post] = await posts();
    expect(post).toMatchObject({ title: "Week 2", body: "Live call on Friday", author_user_id: owner, poll_options: ["Morning", "Evening"], channel_id: channelId });
    expect(await as((tx) => listScheduledPosts(tx, subAccountId, groupId))).toEqual([]);
    expect(await runScheduledCommunityPosts(server)).toEqual({ posted: 0 });
    await t.admin.execute(sql`delete from community_posts where community_id = ${groupId}`);
  });

  it("wait while the Community feature is locked or hidden", async () => {
    const { id } = await as((tx) => scheduleTeamPost(tx, scope(), groupId, { channelId, title: "", body: "Locked for now", publishAt: at(30) }));
    await makeDue(id);
    await as((tx) => setSubAccountFeature(tx, subAccountId, "community", "locked"));
    expect(await runScheduledCommunityPosts(server)).toEqual({ posted: 0 });
    await as((tx) => setSubAccountFeature(tx, subAccountId, "community", "hidden"));
    expect(await runScheduledCommunityPosts(server)).toEqual({ posted: 0 });
    // Event reminders wait too.
    await as((tx) => setSubAccountFeature(tx, subAccountId, "community", null));
    await as((tx) => saveCommunityEvent(tx, scope(), groupId, { title: "Live Q&A", startsAt: at(30), durationMinutes: 30, reminders: ["1h"] }));
    const due = () => server((tx) => tx.execute(sql`select * from app.community_event_reminders_due(100)`));
    expect((await due()).length).toBe(1);
    await as((tx) => setSubAccountFeature(tx, subAccountId, "community", "locked"));
    expect((await due()).length).toBe(0);
    await as((tx) => setSubAccountFeature(tx, subAccountId, "community", null));
    expect(await runScheduledCommunityPosts(server)).toEqual({ posted: 1 });
    expect((await posts()).map((p) => p.body)).toEqual(["Locked for now"]);
    await t.admin.execute(sql`delete from community_posts where community_id = ${groupId}`);
  });

  it("can be moved, posted now or deleted", async () => {
    const { id } = await as((tx) => scheduleTeamPost(tx, scope(), groupId, { channelId, title: "", body: "First", publishAt: at(60) }));
    const moved = await as((tx) => rescheduleTeamPost(tx, subAccountId, id, at(120)));
    expect((await as((tx) => listScheduledPosts(tx, subAccountId, groupId)))[0]!.publishAt.getTime()).toBe(moved.getTime());
    await expect(as((tx) => rescheduleTeamPost(tx, subAccountId, id, at(-1)))).rejects.toThrow("Pick a time in the future.");
    const postId = await as((tx) => postScheduledNow(tx, scope(), id));
    expect((await posts()).map((p) => [p.id, p.body])).toEqual([[postId, "First"]]);
    await expect(as((tx) => postScheduledNow(tx, scope(), id))).rejects.toThrow("That scheduled post is gone");
    const second = await as((tx) => scheduleTeamPost(tx, scope(), groupId, { channelId, title: "", body: "Second", publishAt: at(60) }));
    await as((tx) => deleteScheduledPost(tx, subAccountId, second.id));
    await expect(as((tx) => deleteScheduledPost(tx, subAccountId, second.id))).rejects.toThrow("That scheduled post is gone");
    expect(await as((tx) => listScheduledPosts(tx, subAccountId, groupId))).toEqual([]);
  });
});
