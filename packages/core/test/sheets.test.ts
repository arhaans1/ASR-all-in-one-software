import { subAccountMembers, withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addSheetComment,
  changeSheet,
  cleanWorkbook,
  commentBody,
  commentText,
  deleteSheetComment,
  editSheetComment,
  listSheetComments,
  moveSheetComments,
  setSheetCommentResolved,
  SHEET_COMMENT_RESOURCE,
  sheetCommentPlaces,
  sheetCommentsStamp,
  sheetCommentViews,
  withSheetComments,
  createAgency,
  createSheet,
  createSubAccount,
  deleteSheetForever,
  duplicateSheet,
  getSheet,
  listSheets,
  listSheetVersions,
  nameCurrentSheetVersion,
  readSheetRange,
  restoreSheetVersion,
  saveSheet,
  SheetConflictError,
  setSheetBinned,
  writeSheetRange,
} from "../src";

/** docs/SHEETS.md */
let t: TestDb;
let owner: string;
let member: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>, user = owner) => withUser(t.admin, { sub: user }, fn);
const scope = (userId = owner) => ({ agencyId, subAccountId, userId });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  member = await t.createUser("member@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: member, role: "user", modules: ["docs"] });
});
afterAll(async () => {
  await t?.cleanup();
});

describe("sheets", () => {
  it("creates an empty sheet with tabs, lists and finds it by its cells", async () => {
    const { id } = await as((tx) => createSheet(tx, scope(), { title: "  Leads  ", tabs: ["Leads", "Summary"] }));
    const sheet = await as((tx) => getSheet(tx, subAccountId, id));
    expect(sheet).toMatchObject({ title: "Leads", revision: 1, source: "editor", createdByName: "owner" });
    expect(sheet!.data.sheetOrder.map((i) => sheet!.data.sheets[i]!.name)).toEqual(["Leads", "Summary"]);
    await as((tx) => changeSheet(tx, scope(), id, (data) => writeSheetRange(data, { range: "A1", values: [["Name", "City"], ["Asha", "Pune"]] })));
    const list = await as((tx) => listSheets(tx, subAccountId, { query: "pune" }));
    expect(list.map((s) => [s.title, s.tabs, s.snippet])).toEqual([["Leads", 2, "Name City Asha Pune Summary"]]);
    expect(await as((tx) => listSheets(tx, subAccountId, { query: "nothing like this" }))).toEqual([]);
  });

  it("saves with a revision check and keeps one snapshot per person per 10 minutes", async () => {
    const { id, data } = await as((tx) => createSheet(tx, scope(), { title: "Budget" }));
    const one = (await writeSheetRange(data, { range: "A1", values: [[1]] })).data;
    expect((await as((tx) => saveSheet(tx, scope(), id, { data: one, baseRevision: 1 }))).revision).toBe(2);
    // Saving the same data again (whatever the key order) changes nothing.
    const reverse = (x: unknown): unknown =>
      Array.isArray(x) ? x.map(reverse) : x && typeof x === "object" ? Object.fromEntries(Object.entries(x).reverse().map(([k, v]) => [k, reverse(v)])) : x;
    const reordered = reverse(one);
    expect((await as((tx) => saveSheet(tx, scope(), id, { data: reordered, baseRevision: 2 }))).revision).toBe(2);
    const two = (await writeSheetRange(one, { range: "A2", values: [["=A1*2"]] })).data;
    expect((await as((tx) => saveSheet(tx, scope(), id, { data: two, baseRevision: 2 }))).revision).toBe(3);
    await expect(as((tx) => saveSheet(tx, scope(member), id, { data: one, baseRevision: 2 }))).rejects.toBeInstanceOf(SheetConflictError);
    expect((await as((tx) => listSheetVersions(tx, subAccountId, id))).map((v) => v.revision)).toEqual([3]);
    // Someone else's save starts their own snapshot.
    await as((tx) => saveSheet(tx, scope(member), id, { title: "Budget 2026", baseRevision: 3 }), member);
    const versions = await as((tx) => listSheetVersions(tx, subAccountId, id));
    expect(versions.map((v) => [v.revision, v.createdByName])).toEqual([
      [4, "member"],
      [3, "owner"],
    ]);
    const read = await readSheetRange((await as((tx) => getSheet(tx, subAccountId, id)))!.data, { range: "A1:A2" });
    expect(read.values).toEqual([[1], [2]]);
  });

  it("changes retry once on a newer sheet; names, restores, copies, bins and deletes", async () => {
    const { id } = await as((tx) => createSheet(tx, scope(), { title: "Plan" }));
    await as((tx) => changeSheet(tx, scope(), id, (d) => writeSheetRange(d, { range: "A1", values: [["v1"]] })));
    await as((tx) => nameCurrentSheetVersion(tx, scope(), id, "First draft"));
    const named = (await as((tx) => listSheetVersions(tx, subAccountId, id))).find((v) => v.label === "First draft")!;
    await as((tx) => changeSheet(tx, scope(), id, (d) => writeSheetRange(d, { range: "A1", values: [["v2"]] })));
    await as((tx) => restoreSheetVersion(tx, scope(), id, named.id));
    const restored = await as((tx) => getSheet(tx, subAccountId, id));
    expect((await readSheetRange(restored!.data, { range: "A1" })).values).toEqual([["v1"]]);
    expect((await as((tx) => listSheetVersions(tx, subAccountId, id))).map((v) => v.label).slice(0, 2)).toEqual([expect.stringMatching(/^Restored from/), "Before restore"]);

    const copy = await as((tx) => duplicateSheet(tx, scope(), id));
    expect((await as((tx) => getSheet(tx, subAccountId, copy.id)))!.title).toBe("Copy of Plan");

    // The member can edit but not bin; the owner bins, restores, and deletes for good.
    await expect(as((tx) => setSheetBinned(tx, scope(member), id, true), member)).rejects.toThrow(/Only people who can delete/);
    await expect(as((tx) => deleteSheetForever(tx, subAccountId, id))).rejects.toThrow(/moves to Archived/);
    await as((tx) => setSheetBinned(tx, scope(), id, true));
    await expect(as((tx) => saveSheet(tx, scope(), id, { title: "x" }))).rejects.toThrow(/archived/);
    expect((await as((tx) => listSheets(tx, subAccountId, { bin: true }))).map((s) => s.id)).toEqual([id]);
    await as((tx) => deleteSheetForever(tx, subAccountId, id));
    expect(await as((tx) => getSheet(tx, subAccountId, id))).toBeNull();
  });
});

describe("sheet comments", () => {
  it("comments on cells, replies, mentions, resolves, moves with the editor, and shows in Univer's panel", async () => {
    const { id, data } = await as((tx) => createSheet(tx, scope(), { title: "Prices", tabs: ["Plans", "Notes"] }));
    const plans = data.sheetOrder[0]!;
    const notes = data.sheetOrder[1]!;
    await expect(as((tx) => addSheetComment(tx, scope(), id, { body: "No cell" }))).rejects.toThrow(/which cell/);
    const a = await as((tx) => addSheetComment(tx, scope(), id, { body: "Check this @member", cell: "b3:c4" }));
    expect(a).toMatchObject({ tabId: plans, cell: "B3", threadId: a.id });
    const b = await as((tx) => addSheetComment(tx, scope(member), id, { body: "On notes", cell: "'Notes'!A1" }), member);
    expect(b.tabId).toBe(notes);
    await as((tx) => addSheetComment(tx, scope(member), id, { body: "Looks right", parentId: a.id }), member);
    await expect(as((tx) => addSheetComment(tx, scope(), id, { body: "x", cell: "Nope!A1" }))).rejects.toThrow(/no tab called "Nope"/);

    let threads = await as((tx) => listSheetComments(tx, subAccountId, id));
    expect(threads.map((t) => [t.tab, t.cell, t.body, t.replies.map((r) => r.body)])).toEqual([
      ["Plans", "B3", "Check this @member", ["Looks right"]],
      ["Notes", "A1", "On notes", []],
    ]);
    expect(threads[0]!.mentions).toEqual([{ userId: member, name: "member" }]);

    const stamp = await as((tx) => sheetCommentsStamp(tx, subAccountId, id));
    await as((tx) => setSheetCommentResolved(tx, subAccountId, a.id, true));
    expect(await as((tx) => sheetCommentsStamp(tx, subAccountId, id))).not.toBe(stamp);
    await expect(as((tx) => editSheetComment(tx, scope(member), a.id, "Hijack"), member)).rejects.toThrow(/only edit your own/);
    await as((tx) => editSheetComment(tx, scope(), a.id, "Check B3 please"));

    // The editor moved the thread (a row inserted above): editors save the new place; unknown ids are ignored.
    expect(await as((tx) => moveSheetComments(tx, subAccountId, id, { [a.id]: { tabId: plans, cell: "B4" }, [b.id]: { tabId: notes, cell: "A1" }, "00000000-0000-4000-8000-000000000000": { tabId: plans, cell: "A1" } }))).toBe(1);
    threads = await as((tx) => listSheetComments(tx, subAccountId, id));
    expect(threads[0]).toMatchObject({ cell: "B4", body: "Check B3 please", resolvedByName: "owner" });

    // In the editor: threads go into Univer's comment resource, and come back out as places; never stored in the sheet.
    const sheet = (await as((tx) => getSheet(tx, subAccountId, id)))!;
    const wb = withSheetComments(sheet.data, sheetCommentViews(threads));
    const res = JSON.parse(wb.resources!.find((r) => r.name === SHEET_COMMENT_RESOURCE)!.data);
    expect(res[plans][0]).toMatchObject({ id: a.id, threadId: a.id, ref: "B4", resolved: true, authorName: "owner", text: { dataStream: "Check B3 please\r\n" } });
    expect(res[plans][0].children[0]).toMatchObject({ parentId: a.id, threadId: a.id, authorName: "member" });
    expect(sheetCommentPlaces(wb)).toEqual({ [a.id]: { tabId: plans, cell: "B4" }, [b.id]: { tabId: notes, cell: "A1" } });
    expect(cleanWorkbook(wb).resources?.some((r) => r.name === SHEET_COMMENT_RESOURCE) ?? false).toBe(false);
    expect(commentText(commentBody("Two\nlines"))).toBe("Two\nlines");

    // Deleting a thread takes its replies; a sheet in the bin takes no comments.
    expect(await as((tx) => deleteSheetComment(tx, subAccountId, a.id))).toEqual({ sheetId: id, threadDeleted: true });
    expect((await as((tx) => listSheetComments(tx, subAccountId, id))).map((t) => t.id)).toEqual([b.id]);
    await as((tx) => setSheetBinned(tx, scope(), id, true));
    await expect(as((tx) => addSheetComment(tx, scope(), id, { body: "x", cell: "A1" }))).rejects.toThrow(/archived/);
  });
});
