import { withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { getMyProfileDetails, isTimeZone, myProfileInput, saveMyProfile } from "../src/my-profile";
import { preferencesPatch } from "../src/preferences";

describe("My profile input", () => {
  it("knows real time zones only", () => {
    expect(isTimeZone("Asia/Kolkata")).toBe(true);
    expect(isTimeZone("America/New_York")).toBe(true);
    expect(isTimeZone("Mars/Base")).toBe(false);
    expect(isTimeZone("")).toBe(false);
    expect(isTimeZone("Asia/Kolkata; drop table")).toBe(false);
  });

  it("cleans the name and accepts empty phone and time zone", () => {
    expect(myProfileInput.parse({ fullName: "  Meera   <b>Iyer</b>\n", phone: "", timeZone: "" })).toEqual({ fullName: "Meera bIyer/b", phone: "", timeZone: "" });
    expect(myProfileInput.parse({ fullName: "Asha", phone: " +91 98000  11111 ", timeZone: "Asia/Dubai" })).toEqual({ fullName: "Asha", phone: "+91 98000 11111", timeZone: "Asia/Dubai" });
  });

  it("refuses an empty name, a long name and unknown time zones", () => {
    const err = (v: Record<string, string>) => myProfileInput.safeParse({ fullName: "Asha", phone: "", timeZone: "", ...v }).error?.issues[0]?.message;
    expect(err({ fullName: "   " })).toBe("Enter your name");
    expect(err({ fullName: "a".repeat(101) })).toMatch(/100 characters/);
    expect(err({ timeZone: "Mars/Base" })).toMatch(/time zone/);
  });

  it("phone and time zone are saved preferences", () => {
    expect(preferencesPatch.parse({ phone: "+91 98000 11111", timeZone: "Asia/Kolkata" })).toEqual({ phone: "+91 98000 11111", timeZone: "Asia/Kolkata" });
  });
});

describe("My profile's one phone number", () => {
  let t: TestDb;
  let asha: string;
  let ravi: string;
  const as = <T>(id: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: id }, fn);
  const save = (id: string, phone: string | undefined, opts?: { signIn?: boolean }) => as(id, (tx) => saveMyProfile(tx, id, { fullName: "Asha", phone, timeZone: "" }, opts));
  const read = (id: string) => as(id, async (tx) => { const { phone, signsIn, teamPhone } = await getMyProfileDetails(tx, id); return { phone, signsIn, teamPhone }; });
  const teamPhone = (id: string, phone: string) =>
    t.admin.execute(sql`insert into user_preferences (user_id, prefs) values (${id}, ${JSON.stringify({ phone })}::jsonb) on conflict (user_id) do update set prefs = user_preferences.prefs || excluded.prefs`);
  beforeAll(async () => {
    t = await createTestDb();
    asha = await t.createUser("asha@example.com");
    ravi = await t.createUser("ravi@example.com");
  }, 120_000);
  afterAll(() => t?.cleanup());

  it("links one saved only for the team, typed the old way, when the person saves", async () => {
    await teamPhone(asha, "98111 00031");
    expect(await read(asha)).toEqual({ phone: "+919811100031", signsIn: false, teamPhone: null });
    expect(await save(asha, "+919811100031")).toBe("linked");
    expect(await read(asha)).toEqual({ phone: "+919811100031", signsIn: true, teamPhone: null });
  });

  it("shows the sign-in number when only that was saved or the two differ, and saving makes them one", async () => {
    await t.admin.execute(sql`update user_preferences set prefs = prefs - 'phone' where user_id = ${asha}`);
    expect(await read(asha)).toMatchObject({ phone: "+919811100031", signsIn: true, teamPhone: null });
    await teamPhone(asha, "+91 98111 00032");
    expect(await read(asha)).toEqual({ phone: "+919811100031", signsIn: true, teamPhone: "+919811100032" });
    await save(asha, "+919811100031");
    expect((await read(asha)).teamPhone).toBeNull();
  });

  it("refuses a bad number or someone else's, and saves the rest when it's the team number they already had", async () => {
    await expect(save(ravi, "call me")).rejects.toThrow(/phone number/);
    await expect(save(ravi, "12")).rejects.toThrow(/10-digit/);
    await expect(save(ravi, "+919811100031")).rejects.toThrow("already used for sign-in by another account");
    await teamPhone(ravi, "+919811100031");
    expect(await save(ravi, "+919811100031")).toBe("taken");
    expect(await read(ravi)).toMatchObject({ phone: "+919811100031", signsIn: false });
    await teamPhone(ravi, "ext 12");
    expect(await save(ravi, "ext 12")).toBe("unchanged");
  });

  it("never lets an AI app change the number that signs someone in", async () => {
    await expect(save(asha, "+919811100033", { signIn: false })).rejects.toThrow(/change it yourself in the app/);
    await expect(save(asha, "", { signIn: false })).rejects.toThrow(/change it yourself in the app/);
    expect(await save(asha, undefined, { signIn: false })).toBe("unchanged");
    await save(ravi, "+919811100034", { signIn: false });
    expect(await read(ravi)).toEqual({ phone: "+919811100034", signsIn: false, teamPhone: null });
  });
});
