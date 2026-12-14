import { withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createCalendar, createSubAccount, getCalendar, listCalendars, updateCalendar } from "../src";

let t: TestDb;
let owner: string;
let subAccountId: string;
let calendarId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const fail = (p: Promise<unknown>) => p.then(() => "ok", (e: Error) => e.message);
const save = async (extra: Record<string, unknown>) => {
  const cal = (await as(owner, (tx) => getCalendar(tx, subAccountId, calendarId)))!;
  return as(owner, (tx) => updateCalendar(tx, subAccountId, calendarId, { ...cal, ...extra } as Parameters<typeof updateCalendar>[3]));
};
const listed = async () => (await as(owner, (tx) => listCalendars(tx, subAccountId))).find((c) => c.id === calendarId)!.color;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  const agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  calendarId = await as(owner, (tx) => createCalendar(tx, { agencyId, subAccountId, userId: owner }, "Free consultation"));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("calendar colours", () => {
  it("start automatic (null), are saved lower case, and the list carries them for the Calendar view", async () => {
    expect(await listed()).toBeNull();
    await save({ color: " #0891B2 " });
    expect(await listed()).toBe("#0891b2");
    // Left out = unchanged.
    const { color: _drop, ...rest } = (await as(owner, (tx) => getCalendar(tx, subAccountId, calendarId)))!;
    await as(owner, (tx) => updateCalendar(tx, subAccountId, calendarId, { ...rest, name: "Consultation" } as Parameters<typeof updateCalendar>[3]));
    expect(await listed()).toBe("#0891b2");
    // Empty = back to automatic.
    await save({ color: "" });
    expect(await listed()).toBeNull();
  });

  it("refuses anything but #rrggbb, in the app and in the database", async () => {
    expect(await fail(save({ color: "red" }))).toContain("Pick a colour like #4f46e5");
    expect(await fail(save({ color: "#abc" }))).toContain("Pick a colour like #4f46e5");
    const raw = await as(owner, (tx) => tx.execute(sql`update calendars set color = 'url(x)' where id = ${calendarId}`)).then(
      () => "ok",
      (e: Error & { cause?: { constraint_name?: string } }) => e.cause?.constraint_name,
    );
    expect(raw).toBe("calendars_color_check");
  });
});
