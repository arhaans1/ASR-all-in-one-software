import { agencyMembers, projectPhases, projects, projectTasks, subAccountMembers, teamTasks, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createSubAccount,
  createTeamNote,
  applyBoardOp,
  archiveTeamTasks,
  createTeamTask,
  deleteTeamTask,
  getTeamBoard,
  listPreviousDone,
  unassignTeamTask,
  getTeamChat,
  handTeamTask,
  listTeamChats,
  listTeamNotes,
  markTeamChatRead,
  moveTeamTask,
  postTeamChat,
  saveTeamNote,
  teamChatUnread,
  updateTeamTask,
} from "../src";

let t: TestDb;
let owner: string;
let priya: string;
let ravi: string;
let client: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(u: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: u }, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  priya = await t.createUser("priya@example.com");
  ravi = await t.createUser("ravi@example.com");
  client = await t.createUser("client@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Dr Mehta" }));
  await t.admin.insert(agencyMembers).values([
    { agencyId, userId: priya, role: "staff" },
    { agencyId, userId: ravi, role: "staff" },
  ]);
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: client, role: "admin" });
});
afterAll(async () => {
  await t?.cleanup();
});

describe("team boards", () => {
  it("each person has a private board; colleagues can hand over tasks; owners see every board", async () => {
    await as(priya, (tx) => createTeamTask(tx, { agencyId, userId: priya }, priya, { title: "Edit VSL script", subAccountId, dueOn: "2026-12-05" }));
    await as(priya, (tx) => createTeamTask(tx, { agencyId, userId: priya }, ravi, { title: "Design thumbnails for Dr Mehta" })); // given to Ravi
    await expect(as(priya, (tx) => createTeamTask(tx, { agencyId, userId: priya }, client, { title: "x" }))).rejects.toThrow("people in your agency");

    const mine = await as(priya, (tx) => getTeamBoard(tx, agencyId, priya));
    expect(mine.tasks.map((x) => [x.title, x.clientName, x.dueOn])).toEqual([["Edit VSL script", "Dr Mehta", "2026-12-05"]]);
    // Priya can't read Ravi's board; Ravi sees who gave him the task; the owner sees both.
    expect((await as(priya, (tx) => getTeamBoard(tx, agencyId, ravi))).tasks).toEqual([]);
    const raviBoard = await as(ravi, (tx) => getTeamBoard(tx, agencyId, ravi));
    expect(raviBoard.tasks[0]).toMatchObject({ title: "Design thumbnails for Dr Mehta", createdByName: "priya" });
    expect((await as(owner, (tx) => getTeamBoard(tx, agencyId, ravi))).tasks).toHaveLength(1);
    // Clients never see team boards.
    expect((await as(client, (tx) => getTeamBoard(tx, agencyId, priya))).tasks).toEqual([]);

    const id = mine.tasks[0]!.id;
    await as(priya, (tx) => moveTeamTask(tx, agencyId, id, "doing", 1));
    await as(priya, (tx) => updateTeamTask(tx, agencyId, id, { title: "Edit VSL script v2", status: "done" }));
    const done = (await as(priya, (tx) => getTeamBoard(tx, agencyId, priya))).tasks[0]!;
    expect(done).toMatchObject({ title: "Edit VSL script v2", status: "done" });
    expect(done.completedAt).not.toBeNull();
    await expect(as(ravi, (tx) => updateTeamTask(tx, agencyId, id, { title: "hijack" }))).rejects.toThrow("board you can change");

    // Handing over: it leaves Priya's board and lands on Ravi's.
    await as(priya, (tx) => handTeamTask(tx, agencyId, id, ravi));
    expect((await as(priya, (tx) => getTeamBoard(tx, agencyId, priya))).tasks).toEqual([]);
    expect((await as(ravi, (tx) => getTeamBoard(tx, agencyId, ravi))).tasks.map((x) => x.status)).toEqual(["todo", "todo"]);
    await expect(as(ravi, (tx) => handTeamTask(tx, agencyId, id, client))).rejects.toThrow("isn't in your agency");
    await as(ravi, (tx) => deleteTeamTask(tx, agencyId, id));
    expect((await as(ravi, (tx) => getTeamBoard(tx, agencyId, ravi))).tasks).toHaveLength(1);
  });
});

describe("project tasks on boards", () => {
  it("an assigned project task is a card; Done ticks it; old and archived done cards move to Previous done", async () => {
    const base = { agencyId, subAccountId };
    const [project] = await t.admin.insert(projects).values({ ...base, name: "VSL Funnel" }).returning({ id: projects.id });
    const [phase] = await t.admin.insert(projectPhases).values({ ...base, projectId: project!.id, name: "Build" }).returning({ id: projectPhases.id });
    const [script] = await t.admin.insert(projectTasks).values({ ...base, projectId: project!.id, phaseId: phase!.id, name: "Write the script", position: 0 }).returning({ id: projectTasks.id });
    const [video] = await t.admin.insert(projectTasks).values({ ...base, projectId: project!.id, phaseId: phase!.id, name: "Shoot the video", position: 1, dependsOn: script!.id }).returning({ id: projectTasks.id });
    const scope = { agencyId, subAccountId };
    for (const id of [script!.id, video!.id]) await as(owner, (tx) => applyBoardOp(tx, scope, project!.id, { op: "assignTask", id, assigneeId: priya }));

    const board = await as(priya, (tx) => getTeamBoard(tx, agencyId, priya));
    const cards = board.tasks.filter((x) => x.projectTaskId);
    expect(cards.map((x) => [x.title, x.status, x.clientName])).toEqual([["Shoot the video", "todo", "Dr Mehta"], ["Write the script", "todo", "Dr Mehta"]]);
    const card = (name: string) => cards.find((x) => x.title === name)!.id;
    const done = async (id: string) => (await t.admin.select({ done: projectTasks.done }).from(projectTasks).where(eq(projectTasks.id, id)))[0]!.done;

    // A task waiting for another can't be ticked from the board; the first one can, by its assignee.
    await expect(as(priya, (tx) => moveTeamTask(tx, agencyId, card("Shoot the video"), "done", -5))).rejects.toThrow('Finish "Write the script" first');
    await as(priya, (tx) => moveTeamTask(tx, agencyId, card("Write the script"), "doing", -5));
    expect(await done(script!.id)).toBe(false);
    await as(priya, (tx) => moveTeamTask(tx, agencyId, card("Write the script"), "done", -5));
    expect(await done(script!.id)).toBe(true);

    // Done for more than 10 days: off the board, into Previous done.
    await t.admin.update(teamTasks).set({ completedAt: sql`now() - interval '11 days'` }).where(eq(teamTasks.id, card("Write the script")));
    let after = await as(priya, (tx) => getTeamBoard(tx, agencyId, priya));
    expect(after.tasks.some((x) => x.id === card("Write the script"))).toBe(false);
    expect(after.previousDone).toBe(1);
    expect((await as(priya, (tx) => listPreviousDone(tx, agencyId, priya))).items.map((x) => x.title)).toEqual(["Write the script"]);

    // Archive by hand; Reopen (back to To do) unticks the task.
    await as(priya, (tx) => moveTeamTask(tx, agencyId, card("Shoot the video"), "done", -6));
    expect(await as(priya, (tx) => archiveTeamTasks(tx, agencyId, priya))).toBe(1);
    after = await as(priya, (tx) => getTeamBoard(tx, agencyId, priya));
    expect(after.tasks.filter((x) => x.status === "done")).toEqual([]);
    expect(after.previousDone).toBe(2);
    await as(priya, (tx) => moveTeamTask(tx, agencyId, card("Shoot the video"), "todo", -7));
    expect(await done(video!.id)).toBe(false);
    expect((await as(priya, (tx) => getTeamBoard(tx, agencyId, priya))).tasks.find((x) => x.id === card("Shoot the video"))).toMatchObject({ status: "todo", archivedAt: null });

    // An open project card isn't deleted: it's unassigned.
    await expect(as(priya, (tx) => deleteTeamTask(tx, agencyId, card("Shoot the video")))).rejects.toThrow("unassign it");
    await as(priya, (tx) => unassignTeamTask(tx, agencyId, card("Shoot the video")));
    expect((await t.admin.select({ a: projectTasks.assigneeId }).from(projectTasks).where(eq(projectTasks.id, video!.id)))[0]!.a).toBeNull();
    expect((await as(priya, (tx) => getTeamBoard(tx, agencyId, priya))).tasks.some((x) => x.projectTaskId === video!.id)).toBe(false);
  });
});

describe("team chat and quick notes", () => {
  it("team-only chat per client with unread counts; shared notes", async () => {
    await as(priya, (tx) => postTeamChat(tx, { agencyId, userId: priya, subAccountId }, "Client approved the script 🎉"));
    await expect(as(client, (tx) => postTeamChat(tx, { agencyId, userId: client, subAccountId }, "hi"))).rejects.toThrow("agency's team");
    expect(await as(client, (tx) => getTeamChat(tx, subAccountId))).toEqual([]);

    expect(await as(ravi, (tx) => teamChatUnread(tx, agencyId, ravi))).toBe(1);
    expect(await as(priya, (tx) => teamChatUnread(tx, agencyId, priya))).toBe(0); // own message
    const [thread] = await as(ravi, (tx) => listTeamChats(tx, agencyId, ravi));
    expect(thread).toMatchObject({ name: "Dr Mehta", lastMessage: "Client approved the script 🎉", unread: 1 });
    expect((await as(ravi, (tx) => getTeamChat(tx, subAccountId)))[0]).toMatchObject({ author: "priya", body: "Client approved the script 🎉" });
    await as(ravi, (tx) => markTeamChatRead(tx, ravi, subAccountId));
    expect(await as(ravi, (tx) => teamChatUnread(tx, agencyId, ravi))).toBe(0);

    const noteId = await as(ravi, (tx) => createTeamNote(tx, { agencyId, userId: ravi, subAccountId }));
    await as(priya, (tx) => saveTeamNote(tx, priya, subAccountId, noteId, { title: "Logins", content: "Meta BM: ask Dr Mehta for partner access" }));
    expect((await as(ravi, (tx) => listTeamNotes(tx, subAccountId)))[0]).toMatchObject({ title: "Logins", updatedBy: "priya" });
    expect(await as(client, (tx) => listTeamNotes(tx, subAccountId))).toEqual([]);

    // The editor saves by itself: a version a colleague saved in between is kept and comes back instead.
    const opened = (await as(ravi, (tx) => listTeamNotes(tx, subAccountId)))[0]!.updatedAt;
    const mine = await as(ravi, (tx) => saveTeamNote(tx, ravi, subAccountId, noteId, { title: "Logins", content: "v2" }, opened.toISOString()));
    expect(mine).toMatchObject({ saved: true });
    expect(await as(priya, (tx) => saveTeamNote(tx, priya, subAccountId, noteId, { title: "Logins", content: "v3" }, opened))).toMatchObject({ saved: false, current: { content: "v2", updatedBy: "ravi" } });
    expect((await as(priya, (tx) => listTeamNotes(tx, subAccountId)))[0]).toMatchObject({ content: "v2" });
    await expect(as(client, (tx) => saveTeamNote(tx, client, subAccountId, noteId, { title: "x", content: "x" }, opened))).rejects.toThrow("isn't here");
  });
});
