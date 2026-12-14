import { subAccountMembers, withAnon, withUser, type UserTx } from "@asr/db";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createCalendar,
  createSubAccount,
  deleteBookingMenu,
  getBookingMenu,
  getCalendar,
  getPublicBookingMenu,
  listBookingMenus,
  menuLengthLabel,
  saveBookingMenu,
  updateCalendar,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let otherSub: string;
let consult: string;
let review: string;
let foreign: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const visitor = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);
const scope = () => ({ agencyId, subAccountId });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  otherSub = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Other clinic" }));
  consult = await as(owner, (tx) => createCalendar(tx, { agencyId, subAccountId, userId: owner }, "Free consultation"));
  review = await as(owner, (tx) => createCalendar(tx, { agencyId, subAccountId, userId: owner }, "Treatment review"));
  foreign = await as(owner, (tx) => createCalendar(tx, { agencyId, subAccountId: otherSub, userId: owner }, "Elsewhere"));
  const cal = (await as(owner, (tx) => getCalendar(tx, subAccountId, review)))!;
  await as(owner, (tx) => updateCalendar(tx, subAccountId, review, { ...cal, durationMinutes: 60, description: "Bring your X-rays." }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("booking menus", () => {
  it("creates, orders, edits and deletes a menu of the account's own calendars", async () => {
    const id = await as(owner, (tx) => saveBookingMenu(tx, scope(), { name: "  Book a visit ", description: "Pick what you need.", calendarIds: [review, consult, review] }));
    expect(await as(owner, (tx) => getBookingMenu(tx, subAccountId, id))).toMatchObject({ name: "Book a visit", description: "Pick what you need.", calendarIds: [review, consult], status: "active" });

    const pub = (await visitor((tx) => getPublicBookingMenu(tx, id)))!;
    expect(pub).toMatchObject({ name: "Book a visit", businessName: "Smile Dental", subAccountId });
    expect(pub.calendars.map((c) => [c.name, c.durationMinutes, c.description])).toEqual([
      ["Treatment review", 60, "Bring your X-rays."],
      ["Free consultation", 30, null],
    ]);

    // Another account's calendar is refused; nothing changes.
    await expect(as(owner, (tx) => saveBookingMenu(tx, scope(), { name: "Mixed", calendarIds: [consult, foreign] }, id))).rejects.toThrow("Pick calendars from this account");
    await expect(as(owner, (tx) => saveBookingMenu(tx, scope(), { name: "" }))).rejects.toThrow("Give the menu a name");

    await as(owner, (tx) => saveBookingMenu(tx, scope(), { name: "Book a visit", description: "", calendarIds: [consult], status: "inactive" }, id));
    expect(await as(owner, (tx) => getBookingMenu(tx, subAccountId, id))).toMatchObject({ description: null, calendarIds: [consult], status: "inactive" });
    expect(await visitor((tx) => getPublicBookingMenu(tx, id))).toBeNull();
    expect((await as(owner, (tx) => listBookingMenus(tx, subAccountId))).map((m) => m.id)).toEqual([id]);
    expect(await as(owner, (tx) => listBookingMenus(tx, otherSub))).toEqual([]);

    // A member who can only see calendars can't change it.
    const staff = await t.createUser("staff@example.com");
    await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: staff, role: "user", modules: ["calendars"] });
    expect(await as(staff, (tx) => listBookingMenus(tx, subAccountId))).toHaveLength(1);
    await expect(as(staff, (tx) => saveBookingMenu(tx, scope(), { name: "Hacked" }, id))).rejects.toThrow("can't change it");
    expect(await as(staff, (tx) => deleteBookingMenu(tx, subAccountId, id))).toBe(false);

    expect(await as(owner, (tx) => deleteBookingMenu(tx, subAccountId, id))).toBe(true);
    expect(await as(owner, (tx) => getBookingMenu(tx, subAccountId, id))).toBeNull();
    expect(await visitor((tx) => getPublicBookingMenu(tx, "not-a-uuid"))).toBeNull();
  });

  it("labels lengths", () => {
    expect(menuLengthLabel({ durationMinutes: 30, durationOptions: null })).toBe("30 min");
    expect(menuLengthLabel({ durationMinutes: 60, durationOptions: [] })).toBe("1 hour");
    expect(menuLengthLabel({ durationMinutes: 30, durationOptions: [90, 60, 30] })).toBe("30 min, 1 hour or 1 h 30 min");
    expect(menuLengthLabel({ durationMinutes: 120, durationOptions: null })).toBe("2 hours");
  });
});
