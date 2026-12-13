import { withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addLesson,
  addMemberComment,
  addStudentLessonComment,
  communityFeed,
  createAgency,
  createCourse,
  createMemberPost,
  createSubAccount,
  createTeamPost,
  enrollByEmail,
  ensureGeneralCommunity,
  eventInputValue,
  getCourse,
  listCourseComments,
  markNotificationsRead,
  notificationHref,
  replyToLessonComment,
  saveCommunityEvent,
  studentNotifications,
  updateCourse,
} from "../src";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let courseId: string;
let lessonId: string;
let generalId: string;
let priya: string;
let asha: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const notes = (contact: string) => server((tx) => studentNotifications(tx, subAccountId, contact));

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  await t.admin.execute(sql`update profiles set full_name = 'Dr. Nivetha' where id = ${owner}`);
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
  courseId = await as((tx) => createCourse(tx, scope(), "Bootcamp"));
  const moduleId = (await as((tx) => getCourse(tx, subAccountId, courseId)))!.modules[0]!.id;
  lessonId = await as((tx) => addLesson(tx, { agencyId, subAccountId }, courseId, moduleId, "Week 1: food"));
  await as((tx) => updateCourse(tx, subAccountId, courseId, { title: "Bootcamp", description: "", coverImageUrl: "", status: "published" }));
  priya = await as((tx) => enrollByEmail(tx, scope(), courseId, { email: "priya@example.com", name: "Priya Sharma" }));
  asha = await as((tx) => enrollByEmail(tx, scope(), courseId, { email: "asha@example.com", name: "Asha Rao" }));
  generalId = (await as((tx) => ensureGeneralCommunity(tx, { agencyId, subAccountId })))!;
  await t.admin.execute(sql`update communities set status = 'published' where id = ${generalId}`);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("in-portal notifications", () => {
  it("collect replies, team posts and new events, and count what's unread", async () => {
    const feed = (await server((tx) => communityFeed(tx, subAccountId, priya, generalId, null)))!;
    const channelId = feed.channels.find((c) => !c.team_only)!.id;
    const post = await server((tx) => createMemberPost(tx, subAccountId, priya, { channelId, title: "Day 1", body: "Starting today" }));
    // Her own comment doesn't notify her; Asha's does.
    await server((tx) => addMemberComment(tx, subAccountId, priya, post, "Thanks all"));
    await server((tx) => addMemberComment(tx, subAccountId, asha, post, "Good luck!"));
    await as((tx) => createTeamPost(tx, scope(), generalId, { channelId, title: "Live call Friday", body: "7 pm" }));
    await as((tx) => saveCommunityEvent(tx, scope(), generalId, { title: "Live Q&A", startsAt: eventInputValue(new Date(Date.now() + 86_400_000), "Asia/Kolkata"), durationMinutes: 60 }));
    const question = (await server((tx) => addStudentLessonComment(tx, subAccountId, priya, lessonId, null, "Is rice ok?")))!;
    expect((await as((tx) => listCourseComments(tx, courseId)))[0]!.id).toBe(question);
    await as((tx) => replyToLessonComment(tx, scope(), question, "Yes, brown rice."));

    const mine = await notes(priya);
    expect(mine.unread).toBe(4);
    expect(mine.items.map((n) => n.kind).sort()).toEqual(["comment", "event", "lesson_reply", "team_post"]);
    const byKind = Object.fromEntries(mine.items.map((n) => [n.kind, n]));
    expect(byKind.comment).toMatchObject({ by: "Asha R", title: "Day 1", text: "Good luck!" });
    expect(byKind.lesson_reply).toMatchObject({ by: "Dr. Nivetha", title: "Week 1: food" });
    expect(byKind.team_post).toMatchObject({ by: "Dr. Nivetha", title: "Live call Friday" });
    expect(notificationHref(`/learn/${subAccountId}`, byKind.comment!)).toBe(`/learn/${subAccountId}/community/${generalId}/p/${post}`);
    expect(notificationHref(`/learn/${subAccountId}`, byKind.lesson_reply!)).toBe(`/learn/${subAccountId}/c/${courseId}?l=${lessonId}`);
    expect(notificationHref(`/learn/${subAccountId}`, byKind.event!)).toBe(`/learn/${subAccountId}/calendar`);
    expect(JSON.stringify(mine)).not.toContain("asha@example.com");

    // Asha sees the team post and the event, not Priya's replies.
    expect((await notes(asha)).items.map((n) => n.kind).sort()).toEqual(["event", "team_post"]);

    // Opening the list marks them seen; something new counts again.
    await server((tx) => markNotificationsRead(tx, subAccountId, priya));
    expect((await notes(priya)).unread).toBe(0);
    expect((await notes(priya)).items).toHaveLength(4);
    await new Promise((r) => setTimeout(r, 5));
    await server((tx) => addMemberComment(tx, subAccountId, asha, post, "How did it go?"));
    expect((await notes(priya)).unread).toBe(1);

    // Losing access removes what came from spaces and lessons she can no longer open.
    await t.admin.execute(sql`update course_enrollments set status = 'revoked' where contact_id = ${priya}`);
    expect((await notes(priya)).items).toEqual([]);
  });
});
