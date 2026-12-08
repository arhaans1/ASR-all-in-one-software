import { subAccountMembers, withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  approveJoinRequest,
  createAgency,
  createCommunity,
  createCourse,
  createSubAccount,
  declineJoinRequest,
  enrollByEmail,
  getCommunity,
  getCourse,
  linkGroupToCourse,
  listJoinRequests,
  parseJoinQuestions,
  setJoinSettings,
  setMemberStatus,
  studentCancelJoin,
  studentJoinGroup,
  studentJoinInfo,
  studentSpace,
  updateCourse,
} from "../src";

// Joining groups from the portal (docs/COMMUNITY.md "Joining groups").
let t: TestDb;
let owner: string;
let helper: string;
let stranger: string;
let agencyId: string;
let subAccountId: string;
let courseId: string;
let courseGroupId: string;
let groupId: string;
let priya: string;
let ravi: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>, user = owner) => withUser(t.admin, { sub: user }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const contactId = async (email: string) => (await t.admin.execute<{ id: string }>(sql`select id from contacts where email = ${email} and sub_account_id = ${subAccountId}`))[0]!.id;
const hasGroup = async (contact: string) => (await server((tx) => studentSpace(tx, subAccountId, contact))).groups.find((g) => g.id === groupId)?.access ?? false;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  helper = await t.createUser("helper@example.com");
  stranger = await t.createUser("stranger@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
  await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId, userId: helper, role: "user", modules: ["community"] });
  const otherAgency = await as((tx) => createAgency(tx, { name: "Other", slug: "other" }), stranger);
  await as((tx) => createSubAccount(tx, { agencyId: otherAgency, name: "Elsewhere" }), stranger);
  courseId = await as((tx) => createCourse(tx, scope(), "Bootcamp"));
  await as((tx) => updateCourse(tx, subAccountId, courseId, { title: "Bootcamp", description: "", coverImageUrl: "", status: "published" }));
  courseGroupId = (await as((tx) => getCourse(tx, subAccountId, courseId)))!.group!.id;
  groupId = await as((tx) => createCommunity(tx, scope(), "Accountability circle"));
  await t.admin.execute(sql`update communities set status = 'published' where id = ${groupId}`);
  // Two students of the course (so they can use the portal); neither is in the circle yet.
  await as((tx) => enrollByEmail(tx, scope(), courseId, { email: "priya@example.com", name: "Priya Sharma" }));
  await as((tx) => enrollByEmail(tx, scope(), courseId, { email: "ravi@example.com", name: "Ravi Kumar" }));
  priya = await contactId("priya@example.com");
  ravi = await contactId("ravi@example.com");
});

afterAll(async () => {
  await t?.cleanup();
});

describe("joining groups", () => {
  it("is closed by default; questions are up to 3 short lines", async () => {
    expect((await as((tx) => getCommunity(tx, subAccountId, groupId)))!.joinMode).toBe("closed");
    expect(await server((tx) => studentJoinInfo(tx, subAccountId, priya, groupId))).toBeNull();
    await expect(server((tx) => studentJoinGroup(tx, subAccountId, priya, groupId, []))).rejects.toThrow("can't be joined here");
    expect(parseJoinQuestions(" Why?\n\n  Where are you from? ")).toEqual(["Why?", "Where are you from?"]);
    expect(() => parseJoinQuestions("a\nb\nc\nd")).toThrow("at most 3");
    expect(() => parseJoinQuestions("x".repeat(201))).toThrow("under 200");
  });

  it("only admins open a group, and never a course's group or the main community", async () => {
    await expect(as((tx) => setJoinSettings(tx, subAccountId, groupId, { mode: "open", questions: "" }), helper)).rejects.toThrow("Only admins");
    await expect(as((tx) => setJoinSettings(tx, subAccountId, groupId, { mode: "open", questions: "" }), stranger)).rejects.toThrow("Group not found");
    await expect(as((tx) => setJoinSettings(tx, subAccountId, courseGroupId, { mode: "open", questions: "" }))).rejects.toThrow("comes with the course");
    await expect(as((tx) => setJoinSettings(tx, subAccountId, groupId, { mode: "anyone", questions: "" }))).rejects.toThrow("Pick who can join");
  });

  it("open: a member joins with one click", async () => {
    await as((tx) => setJoinSettings(tx, subAccountId, groupId, { mode: "open", questions: "" }));
    expect(await server((tx) => studentJoinInfo(tx, subAccountId, priya, groupId))).toEqual({ mode: "open", questions: [], pending: false, removed: false });
    expect(await hasGroup(priya)).toBe(false);
    expect(await server((tx) => studentJoinGroup(tx, subAccountId, priya, groupId, []))).toBe("joined");
    expect(await hasGroup(priya)).toBe(true);
    expect(await server((tx) => studentJoinGroup(tx, subAccountId, priya, groupId, []))).toBe("member");
  });

  it("someone the team removed can't come back this way", async () => {
    const [m] = await t.admin.execute<{ id: string }>(sql`select id from community_members where community_id = ${groupId} and contact_id = ${priya}`);
    await as((tx) => setMemberStatus(tx, subAccountId, m!.id, "removed"));
    expect((await server((tx) => studentJoinInfo(tx, subAccountId, priya, groupId)))!.removed).toBe(true);
    await expect(server((tx) => studentJoinGroup(tx, subAccountId, priya, groupId, []))).rejects.toThrow("can't rejoin");
    await as((tx) => setMemberStatus(tx, subAccountId, m!.id, "active"));
  });

  it("by request: answers to every question; the team approves or declines; members can take it back", async () => {
    await as((tx) => setJoinSettings(tx, subAccountId, groupId, { mode: "request", questions: "Why do you want to join?\nWhich city?" }));
    expect((await server((tx) => studentJoinInfo(tx, subAccountId, ravi, groupId)))!.questions).toEqual(["Why do you want to join?", "Which city?"]);
    await expect(server((tx) => studentJoinGroup(tx, subAccountId, ravi, groupId, ["To stay on track", " "]))).rejects.toThrow("answer every question");
    expect(await server((tx) => studentJoinGroup(tx, subAccountId, ravi, groupId, [" To stay on track ", "Pune"]))).toBe("requested");
    expect(await server((tx) => studentJoinGroup(tx, subAccountId, ravi, groupId, ["again", "again"]))).toBe("pending");
    expect((await server((tx) => studentJoinInfo(tx, subAccountId, ravi, groupId)))!.pending).toBe(true);
    expect(await hasGroup(ravi)).toBe(false);

    const [r] = await as((tx) => listJoinRequests(tx, subAccountId, groupId));
    expect(r).toMatchObject({ name: "Ravi Kumar", questions: ["Why do you want to join?", "Which city?"], answers: ["To stay on track", "Pune"] });
    expect(await as((tx) => listJoinRequests(tx, subAccountId, groupId), stranger)).toEqual([]);
    await expect(as((tx) => approveJoinRequest(tx, subAccountId, r!.id), stranger)).rejects.toThrow("Only admins and moderators");
    await expect(as((tx) => declineJoinRequest(tx, subAccountId, r!.id), stranger)).rejects.toThrow("isn't waiting any more");

    // Declined: they can ask again; taken back: gone.
    await as((tx) => declineJoinRequest(tx, subAccountId, r!.id));
    expect((await server((tx) => studentJoinInfo(tx, subAccountId, ravi, groupId)))!.pending).toBe(false);
    expect(await server((tx) => studentJoinGroup(tx, subAccountId, ravi, groupId, ["Please", "Pune"]))).toBe("requested");
    expect(await server((tx) => studentCancelJoin(tx, subAccountId, ravi, groupId))).toBe(true);
    expect(await server((tx) => studentCancelJoin(tx, subAccountId, ravi, groupId))).toBe(false);

    // Approved (by a moderator): a member.
    await server((tx) => studentJoinGroup(tx, subAccountId, ravi, groupId, ["Third time", "Pune"]));
    const [again] = await as((tx) => listJoinRequests(tx, subAccountId, groupId));
    expect(await as((tx) => approveJoinRequest(tx, subAccountId, again!.id), helper)).toBe(ravi);
    expect(await hasGroup(ravi)).toBe(true);
    await expect(as((tx) => approveJoinRequest(tx, subAccountId, again!.id))).rejects.toThrow("isn't waiting any more");
    const [m] = await t.admin.execute<{ source: string }>(sql`select source from community_members where community_id = ${groupId} and contact_id = ${ravi}`);
    expect(m!.source).toBe("join");
  });

  it("tying the group to a course closes it and clears waiting requests", async () => {
    const other = await as((tx) => createCourse(tx, scope(), "Advanced"));
    await t.admin.execute(sql`insert into community_join_requests (agency_id, sub_account_id, community_id, contact_id) values (${agencyId}, ${subAccountId}, ${groupId}, ${priya})`);
    // The new course made its own group; unlink it first so the circle can take the course.
    const otherGroup = (await as((tx) => getCourse(tx, subAccountId, other)))!.group!.id;
    await as((tx) => linkGroupToCourse(tx, subAccountId, otherGroup, null));
    await as((tx) => linkGroupToCourse(tx, subAccountId, groupId, other));
    expect((await as((tx) => getCommunity(tx, subAccountId, groupId)))!.joinMode).toBe("closed");
    expect(await as((tx) => listJoinRequests(tx, subAccountId, groupId))).toEqual([]);
  });
});
