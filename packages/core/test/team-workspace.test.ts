import { agencyMembers, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createSubAccount,
  createTeamNote,
  createTeamTask,
  deleteTeamTask,
  getTeamBoard,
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
  });
});
