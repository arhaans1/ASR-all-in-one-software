import { subAccountMembers, withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  changeSheet,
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
    await expect(as((tx) => deleteSheetForever(tx, subAccountId, id))).rejects.toThrow(/bin first/);
    await as((tx) => setSheetBinned(tx, scope(), id, true));
    await expect(as((tx) => saveSheet(tx, scope(), id, { title: "x" }))).rejects.toThrow(/in the bin/);
    expect((await as((tx) => listSheets(tx, subAccountId, { bin: true }))).map((s) => s.id)).toEqual([id]);
    await as((tx) => deleteSheetForever(tx, subAccountId, id));
    expect(await as((tx) => getSheet(tx, subAccountId, id))).toBeNull();
  });
});
