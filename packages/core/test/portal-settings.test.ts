import { PORTAL_FONTS as DB_FONTS, withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createSubAccount, getPortalSettings, PORTAL_FONTS, portalLook, savePortalSettings } from "../src";

// The member portal's Branding (docs/COURSES.md "Portal branding"): saving fields, clearing them back to the brand kit,
// and the look the portal shows.
let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const look = (fallbackOnly = false) => withService(t.admin, (tx) => portalLook(tx, subAccountId, fallbackOnly));

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
  await t.admin.execute(sql`insert into brand_kits (agency_id, sub_account_id, colors, tagline, business_name) values (${agencyId}, ${subAccountId}, array['#0f766e', '#f59e0b'], 'Fertility, simply', 'Lets Conceive Academy')`);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("portal branding", () => {
  it("falls back to the brand kit with nothing set", async () => {
    expect(await as((tx) => getPortalSettings(tx, subAccountId))).toMatchObject({ portalName: null, defaultTheme: "light", font: null });
    expect(await look()).toMatchObject({ name: "Lets Conceive Academy", tagline: "Fertility, simply", brandColor: "#0f766e", accentColor: "#f59e0b", defaultTheme: "light", coverUrl: null });
  });

  it("saves only the fields given, and clears a field back to the brand kit", async () => {
    await as((tx) => savePortalSettings(tx, scope(), { portalName: " Academy ", brandColor: "#AA00FF", defaultTheme: "dark", font: "Poppins", coverUrl: "https://cdn.test/cover.png", memberAlias: "Students" }));
    let s = await as((tx) => savePortalSettings(tx, scope(), { teamAlias: "Coaches" }));
    expect(s).toMatchObject({ portalName: "Academy", brandColor: "#aa00ff", defaultTheme: "dark", font: "Poppins", coverUrl: "https://cdn.test/cover.png", memberAlias: "Students", teamAlias: "Coaches" });
    expect(await look()).toMatchObject({ name: "Academy", brandColor: "#aa00ff", accentColor: "#f59e0b", defaultTheme: "dark", font: "Poppins", memberAlias: "Students", teamAlias: "Coaches" });
    // The preview's fallbacks ignore what was saved.
    expect(await look(true)).toMatchObject({ name: "Lets Conceive Academy", brandColor: "#0f766e", memberAlias: null, defaultTheme: "light" });
    s = await as((tx) => savePortalSettings(tx, scope(), { portalName: "", brandColor: null, defaultTheme: null, font: "" }));
    expect(s).toMatchObject({ portalName: null, brandColor: null, defaultTheme: "light", font: null, memberAlias: "Students" });
    expect(await look()).toMatchObject({ name: "Lets Conceive Academy", brandColor: "#0f766e" });
  });

  it("refuses bad values with a message, and the fonts match the database's list", async () => {
    await expect(as((tx) => savePortalSettings(tx, scope(), { logoUrl: "http://cdn.test/logo.png" }))).rejects.toThrow("Logo must be an https:// image address");
    await expect(as((tx) => savePortalSettings(tx, scope(), { brandColor: "teal" }))).rejects.toThrow("Brand colour must be a colour like #4f46e5");
    await expect(as((tx) => savePortalSettings(tx, scope(), { font: "Comic Sans" as never }))).rejects.toThrow("Pick one of the listed fonts");
    expect([...PORTAL_FONTS]).toEqual([...DB_FONTS]);
  });

  it("the look is null for an account that doesn't exist", async () => {
    expect(await withService(t.admin, (tx) => portalLook(tx, "00000000-0000-0000-0000-000000000000"))).toBeNull();
    expect(await withService(t.admin, (tx) => portalLook(tx, "nope"))).toBeNull();
  });
});
