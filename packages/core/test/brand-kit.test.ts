import { agencies, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createSubAccount, getAccountBrandKit, getBrandKit, parseColorList, saveBrandKit } from "../src";

/** docs/BRAND-KIT.md */
let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await t.admin.update(agencies).set({ branding: { primaryColor: "#0F766E" } }).where(eq(agencies.id, agencyId));
});
afterAll(async () => {
  await t?.cleanup();
});

describe("brand kit", () => {
  it("falls back to the agency's colour until the account saves its own", async () => {
    expect(await as((tx) => getAccountBrandKit(tx, subAccountId))).toMatchObject({ colors: [], font: "sans", primaryColor: "#0f766e", saved: false });
  });

  it("saves colours (main first, lower case, no repeats), font, tagline and voice, which the AI brand context carries", async () => {
    await as((tx) =>
      saveBrandKit(tx, { agencyId, subAccountId }, { colors: parseColorList("#1F6FEB, f97316 #1f6feb"), font: "serif", tagline: " Healthy smiles ", voice: "Warm, simple English." }),
    );
    expect(await as((tx) => getAccountBrandKit(tx, subAccountId))).toMatchObject({
      colors: ["#1f6feb", "#f97316"],
      font: "serif",
      tagline: "Healthy smiles",
      voice: "Warm, simple English.",
      primaryColor: "#1f6feb",
      saved: true,
    });
    const brand = await as((tx) => getBrandKit(tx, subAccountId));
    expect(brand).toMatchObject({ businessName: "Smile Dental", primaryColor: "#1f6feb", colors: ["#1f6feb", "#f97316"], font: "serif", voice: "Warm, simple English." });
    // Saving again replaces the kit; empty text clears.
    await as((tx) => saveBrandKit(tx, { agencyId, subAccountId }, { colors: [], font: "sans", tagline: "", voice: null }));
    expect(await as((tx) => getAccountBrandKit(tx, subAccountId))).toMatchObject({ colors: [], tagline: null, voice: null, primaryColor: "#0f766e" });
  });

  it("refuses bad colours and too many", async () => {
    await expect(as((tx) => saveBrandKit(tx, { agencyId, subAccountId }, { colors: ["blue"], font: "sans" }))).rejects.toThrow("Colours are written like #1f6feb.");
    const nine = Array.from({ length: 9 }, (_, i) => `#00000${i}`);
    await expect(as((tx) => saveBrandKit(tx, { agencyId, subAccountId }, { colors: nine, font: "sans" }))).rejects.toThrow("Up to 8 colours.");
  });
});
