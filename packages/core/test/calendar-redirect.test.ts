import { calendars, withAnon, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createCalendar, createSubAccount, getCalendar, getPublicCalendar, updateCalendar } from "../src";

let t: TestDb;
let owner: string;
let subAccountId: string;
let calendarId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const visitor = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);
const save = async (changes: Record<string, unknown>) => {
  const cal = (await as((tx) => getCalendar(tx, subAccountId, calendarId)))!;
  return as((tx) => updateCalendar(tx, subAccountId, calendarId, { ...cal, ...changes } as Parameters<typeof updateCalendar>[3]));
};
const dbCode = (p: Promise<unknown>) => p.then(() => "ok", (e: { cause?: { code?: string } }) => e.cause?.code ?? String(e));

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  const agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Coach" }));
  calendarId = await as((tx) => createCalendar(tx, { agencyId, subAccountId, userId: owner }, "Strategy call"));
});
afterAll(async () => {
  await t?.cleanup();
});

describe("page after booking", () => {
  it("is off by default, saved as an https link, shown to visitors, and cleared when emptied", async () => {
    expect((await visitor((tx) => getPublicCalendar(tx, calendarId)))!.redirectUrl).toBeNull();

    await save({ redirectUrl: " https://coach.example.com/thank-you?from=call " });
    expect((await as((tx) => getCalendar(tx, subAccountId, calendarId)))!.redirectUrl).toBe("https://coach.example.com/thank-you?from=call");
    expect((await visitor((tx) => getPublicCalendar(tx, calendarId)))!.redirectUrl).toBe("https://coach.example.com/thank-you?from=call");

    // Left out = unchanged (e.g. a caller that doesn't know about it).
    const { redirectUrl: _, ...rest } = (await as((tx) => getCalendar(tx, subAccountId, calendarId)))!;
    await as((tx) => updateCalendar(tx, subAccountId, calendarId, { ...rest, name: "Strategy call (30 min)" } as Parameters<typeof updateCalendar>[3]));
    expect((await as((tx) => getCalendar(tx, subAccountId, calendarId)))!.redirectUrl).toBe("https://coach.example.com/thank-you?from=call");

    await save({ redirectUrl: "" });
    expect((await visitor((tx) => getPublicCalendar(tx, calendarId)))!.redirectUrl).toBeNull();
  });

  it("refuses links that aren't https pages, in the app and in the database", async () => {
    for (const bad of ["http://coach.example.com/thanks", "javascript:alert(1)", "coach.example.com/thanks", "https://", `https://coach.example.com/${"x".repeat(500)}`]) {
      await expect(save({ redirectUrl: bad })).rejects.toThrow();
    }
    expect(await dbCode(as((tx) => tx.update(calendars).set({ redirectUrl: "javascript:alert(1)" }).where(eq(calendars.id, calendarId))))).toBe("23514");
    expect((await as((tx) => getCalendar(tx, subAccountId, calendarId)))!.redirectUrl).toBeNull();
  });
});
