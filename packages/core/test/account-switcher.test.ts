import { subAccounts, userPreferences, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createSubAccount, getWorkspaces, matchAccounts, recordRecentAccount, RECENT_ACCOUNTS_MAX, setAccountPin, switcherPrefs } from "../src";

// The account switcher (docs/HIERARCHY.md "Account switcher"): search by name, address or agency; pins and recents
// saved in the person's own preferences, only for client accounts they can open.
let t: TestDb;
let owner: string;
let outsider: string;
let agencyId: string;
let clinic: string;
let bakery: string;
let foreign: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const prefsOf = async (userId: string) => (await t.admin.select({ prefs: userPreferences.prefs }).from(userPreferences).where(eq(userPreferences.userId, userId)))[0]?.prefs ?? {};

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  outsider = await t.createUser("outsider@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "Glow Agency", slug: "glow" }));
  clinic = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental Clinic" }));
  bakery = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Levels Bakery" }));
  await t.admin.update(subAccounts).set({ businessAddress: "12 MG Road,\n  Bengaluru" }).where(eq(subAccounts.id, bakery));
  const other = await as(outsider, (tx) => createAgency(tx, { name: "Elsewhere", slug: "elsewhere" }));
  foreign = await as(outsider, (tx) => createSubAccount(tx, { agencyId: other, name: "Not Yours" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("matchAccounts", () => {
  const list = [
    { id: "a", name: "Zen Yoga", agencyId: "x", agencyName: "Glow", line: null },
    { id: "b", name: "alpha Studio", agencyId: "x", agencyName: "Glow", line: "4 Park Street, Kolkata" },
    { id: "c", name: "Beta Dental", agencyId: "y", agencyName: "North Agency", line: "" },
  ];
  it("matches part of the name, address or agency in any case, pinned first then by name", () => {
    expect(matchAccounts(list, "").map((a) => a.id)).toEqual(["b", "c", "a"]);
    expect(matchAccounts(list, "DENT").map((a) => a.id)).toEqual(["c"]);
    expect(matchAccounts(list, "park  street").map((a) => a.id)).toEqual(["b"]);
    expect(matchAccounts(list, "north").map((a) => a.id)).toEqual(["c"]);
    expect(matchAccounts(list, "nothing here")).toEqual([]);
    expect(matchAccounts(list, "", ["a", "c"]).map((a) => a.id)).toEqual(["a", "c", "b"]);
  });
});

describe("the switcher's list", () => {
  it("carries each account's address on one line for the second line and the search", async () => {
    const ws = await as(owner, (tx) => getWorkspaces(tx, owner));
    expect(ws.subAccounts.find((s) => s.id === bakery)?.line).toBe("12 MG Road,\n  Bengaluru");
    expect(ws.subAccounts.find((s) => s.id === clinic)?.line).toBeNull();
    expect(matchAccounts(ws.subAccounts, "mg road, beng").map((s) => s.id)).toEqual([bakery]);
  });
});

describe("pins", () => {
  it("pins and unpins accounts the person can open, in the order pinned", async () => {
    expect(await as(owner, (tx) => setAccountPin(tx, owner, bakery, true))).toEqual([bakery]);
    expect(await as(owner, (tx) => setAccountPin(tx, owner, clinic, true))).toEqual([bakery, clinic]);
    expect(await as(owner, (tx) => setAccountPin(tx, owner, bakery, true))).toEqual([bakery, clinic]);
    expect(switcherPrefs(await prefsOf(owner)).pins).toEqual([bakery, clinic]);
    expect(await as(owner, (tx) => setAccountPin(tx, owner, bakery, false))).toEqual([clinic]);
    expect(switcherPrefs(await prefsOf(owner)).pins).toEqual([clinic]);
  });

  it("refuses an account they can't open (RLS) and keeps other preferences", async () => {
    await expect(as(owner, (tx) => setAccountPin(tx, owner, foreign, true))).rejects.toThrow("wasn't found");
    await expect(as(owner, (tx) => setAccountPin(tx, owner, "not-an-id", true))).rejects.toThrow("wasn't found");
    expect(switcherPrefs(await prefsOf(owner)).pins).toEqual([clinic]);
  });

  it("are the person's own: someone else's pins don't change theirs", async () => {
    await as(outsider, (tx) => setAccountPin(tx, outsider, foreign, true));
    expect(switcherPrefs(await prefsOf(owner)).pins).toEqual([clinic]);
    expect(switcherPrefs(await prefsOf(outsider)).pins).toEqual([foreign]);
  });
});

describe("recent accounts", () => {
  it("keeps the last opened first, without repeats, and only accounts they can open", async () => {
    expect(await as(owner, (tx) => recordRecentAccount(tx, owner, clinic))).toEqual([clinic]);
    expect(await as(owner, (tx) => recordRecentAccount(tx, owner, bakery))).toEqual([bakery, clinic]);
    expect(await as(owner, (tx) => recordRecentAccount(tx, owner, clinic))).toEqual([clinic, bakery]);
    expect(await as(owner, (tx) => recordRecentAccount(tx, owner, foreign))).toEqual([clinic, bakery]);
    expect(switcherPrefs(await prefsOf(owner))).toEqual({ pins: [clinic], recent: [clinic, bakery] });
  });

  it("remembers at most a few", async () => {
    const more = [];
    for (let i = 0; i < RECENT_ACCOUNTS_MAX + 2; i++) more.push(await as(owner, (tx) => createSubAccount(tx, { agencyId, name: `Extra ${i}` })));
    for (const id of more) await as(owner, (tx) => recordRecentAccount(tx, owner, id));
    const { recent } = switcherPrefs(await prefsOf(owner));
    expect(recent).toEqual(more.reverse().slice(0, RECENT_ACCOUNTS_MAX));
  });
});
