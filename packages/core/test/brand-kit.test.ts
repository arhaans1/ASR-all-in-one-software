import { agencies, taxProfiles, withService, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createSubAccount, getAccountBrandKit, getBrandKit, parseColorList, portalBrand, saveBrandKit } from "../src";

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

  it("keeps the business's own privacy and terms links (https only); leaving them out changes nothing", async () => {
    await as((tx) =>
      saveBrandKit(tx, { agencyId, subAccountId }, { colors: [], font: "sans", privacyUrl: " https://smile.example/privacy ", termsUrl: "https://smile.example/terms" }),
    );
    expect(await as((tx) => getAccountBrandKit(tx, subAccountId))).toMatchObject({ privacyUrl: "https://smile.example/privacy", termsUrl: "https://smile.example/terms" });
    await as((tx) => saveBrandKit(tx, { agencyId, subAccountId }, { colors: [], font: "sans", tagline: "Hi" }));
    expect(await as((tx) => getBrandKit(tx, subAccountId))).toMatchObject({ privacyUrl: "https://smile.example/privacy", termsUrl: "https://smile.example/terms" });
    await expect(as((tx) => saveBrandKit(tx, { agencyId, subAccountId }, { colors: [], font: "sans", privacyUrl: "http://smile.example/privacy" }))).rejects.toThrow(
      "The privacy policy link must be a full https:// address.",
    );
    await expect(as((tx) => saveBrandKit(tx, { agencyId, subAccountId }, { colors: [], font: "sans", termsUrl: "terms" }))).rejects.toThrow("The terms link must be a full https:// address.");
    // Empty removes.
    await as((tx) => saveBrandKit(tx, { agencyId, subAccountId }, { colors: [], font: "sans", termsUrl: "" }));
    expect(await as((tx) => getAccountBrandKit(tx, subAccountId))).toMatchObject({ privacyUrl: "https://smile.example/privacy", termsUrl: null });
  });

  it("gives the student portal the account's own name, logo, colour and legal links (app_service only)", async () => {
    // Before the account has a logo or colours: the agency's colour, no logo.
    expect(await withService(t.admin, (tx) => portalBrand(tx, subAccountId))).toEqual({
      businessName: "Smile Dental",
      logoUrl: null,
      primaryColor: "#0f766e",
      privacyUrl: "https://smile.example/privacy",
      termsUrl: null,
    });
    await t.admin.insert(taxProfiles).values({ agencyId, subAccountId, invoicePrefix: "SD", logoUrl: "https://cdn.example/smile.png" }).onConflictDoUpdate({ target: taxProfiles.subAccountId, set: { logoUrl: "https://cdn.example/smile.png" } });
    await as((tx) => saveBrandKit(tx, { agencyId, subAccountId }, { colors: ["#E11D48"], font: "sans" }));
    expect(await withService(t.admin, (tx) => portalBrand(tx, subAccountId))).toMatchObject({ logoUrl: "https://cdn.example/smile.png", primaryColor: "#e11d48" });
    expect(await withService(t.admin, (tx) => portalBrand(tx, "00000000-0000-0000-0000-000000000000"))).toBeNull();
    expect(await withService(t.admin, (tx) => portalBrand(tx, "not-an-id"))).toBeNull();
    // Not for signed-in people: only the server's own role.
    await expect(as((tx) => portalBrand(tx, subAccountId))).rejects.toMatchObject({ cause: { code: "42501" } });
  });

  it("shows students the brand kit's business name, else the account's name; leaving it out changes nothing", async () => {
    await as((tx) => saveBrandKit(tx, { agencyId, subAccountId }, { colors: [], font: "sans", businessName: "  Smile Dental Studio " }));
    expect(await as((tx) => getAccountBrandKit(tx, subAccountId))).toMatchObject({ businessName: "Smile Dental Studio" });
    expect(await withService(t.admin, (tx) => portalBrand(tx, subAccountId))).toMatchObject({ businessName: "Smile Dental Studio" });
    expect(await as((tx) => getBrandKit(tx, subAccountId))).toMatchObject({ businessName: "Smile Dental Studio" });
    await as((tx) => saveBrandKit(tx, { agencyId, subAccountId }, { colors: [], font: "sans", tagline: "Hi" }));
    expect(await withService(t.admin, (tx) => portalBrand(tx, subAccountId))).toMatchObject({ businessName: "Smile Dental Studio" });
    await expect(as((tx) => saveBrandKit(tx, { agencyId, subAccountId }, { colors: [], font: "sans", businessName: "x".repeat(121) }))).rejects.toThrow(
      "The business name can be up to 120 characters.",
    );
    await as((tx) => saveBrandKit(tx, { agencyId, subAccountId }, { colors: [], font: "sans", businessName: " " }));
    expect(await as((tx) => getAccountBrandKit(tx, subAccountId))).toMatchObject({ businessName: null });
    expect(await withService(t.admin, (tx) => portalBrand(tx, subAccountId))).toMatchObject({ businessName: "Smile Dental" });
    expect(await as((tx) => getBrandKit(tx, subAccountId))).toMatchObject({ businessName: "Smile Dental" });
  });
});
