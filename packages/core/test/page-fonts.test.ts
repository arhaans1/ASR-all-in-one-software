import { withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createHtmlPage, createPage, createSubAccount, getPage, pageFonts, parsePageContent, publishPage, savePageContent, setPageFonts } from "../src";

const theme = { primaryColor: "#4f46e5", style: "light" as const, font: "sans" as const };
const content = (extra: Record<string, unknown> = {}) => ({ theme: { ...theme, ...extra }, seo: { title: "", description: "" }, sections: [] });

describe("page fonts: schema and stylesheets", () => {
  it("keeps Google font names, trims them and refuses anything else", () => {
    expect(parsePageContent(content({ headingFont: " Playfair Display ", bodyFont: "Poppins" })).theme).toMatchObject({ headingFont: "Playfair Display", bodyFont: "Poppins" });
    expect(parsePageContent(content()).theme).not.toHaveProperty("headingFont");
    expect(parsePageContent(content({ bodyFont: "" })).theme.bodyFont).toBe("");
    for (const bad of ["Poppins; color:red", "Inter, serif", "'Lato'", "x".repeat(41), "9Lives", "Font</style>"]) {
      expect(() => parsePageContent(content({ bodyFont: bad }))).toThrow();
    }
  });

  it("builds CSS stacks and one stylesheet per Google family (none for system fonts)", () => {
    expect(pageFonts({})).toEqual({ heading: null, body: null, hrefs: [] });
    expect(pageFonts({ headingFont: "Playfair Display", bodyFont: "DM Sans" })).toEqual({
      heading: '"Playfair Display", serif',
      body: '"DM Sans", sans-serif',
      hrefs: [
        "https://fonts.googleapis.com/css2?family=Playfair+Display:wght@400;500;600;700&display=swap",
        "https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700&display=swap",
      ],
    });
    // The same family twice is fetched once; Georgia is built into browsers.
    expect(pageFonts({ headingFont: "Poppins", bodyFont: "Poppins" }).hrefs).toHaveLength(1);
    expect(pageFonts({ headingFont: "Georgia", bodyFont: "" })).toEqual({ heading: "Georgia, serif", body: null, hrefs: [] });
    // A bad value that got in some other way is ignored, never put in CSS.
    expect(pageFonts({ bodyFont: "x;}body{display:none" })).toEqual({ heading: null, body: null, hrefs: [] });
  });
});

describe("page fonts: database", () => {
  let t: TestDb;
  let owner: string;
  let agencyId: string;
  let subAccountId: string;
  const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
  const scope = () => ({ agencyId, subAccountId, userId: owner });

  beforeAll(async () => {
    t = await createTestDb();
    owner = await t.createUser("owner@example.com");
    agencyId = await as((tx) => createAgency(tx, { name: "Bright Agency", slug: "bright" }));
    subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  it("sets, keeps and clears a page's fonts; the editor's save keeps them too", async () => {
    const page = await as((tx) => createPage(tx, scope(), { title: "Sales", slug: "sales", content: content() as never }));
    await as((tx) => publishPage(tx, subAccountId, page.id));
    expect(await as((tx) => setPageFonts(tx, subAccountId, page.id, { headingFont: " Montserrat ", bodyFont: "Lato" }))).toMatchObject({ headingFont: "Montserrat", bodyFont: "Lato", primaryColor: "#4f46e5" });
    // Omitted ones are kept; null clears.
    expect(await as((tx) => setPageFonts(tx, subAccountId, page.id, { bodyFont: null }))).toEqual({ ...theme, headingFont: "Montserrat" });
    const saved = await as((tx) => getPage(tx, subAccountId, page.id));
    expect(saved!.content.theme).toEqual({ ...theme, headingFont: "Montserrat" });
    // A draft change until it's published.
    expect(saved!.liveInSync).toBe(false);
    await expect(as((tx) => setPageFonts(tx, subAccountId, page.id, { headingFont: "Inter; x" }))).rejects.toThrow("Google font name");
    // Saving the whole page (the editor) with fonts in the theme.
    await as((tx) => savePageContent(tx, subAccountId, page.id, { ...saved!.content, theme: { ...saved!.content.theme, bodyFont: "Poppins" } }));
    expect((await as((tx) => getPage(tx, subAccountId, page.id)))!.content.theme).toMatchObject({ headingFont: "Montserrat", bodyFont: "Poppins" });
  });

  it("refuses website (HTML) pages and missing pages", async () => {
    const html = await as((tx) => createHtmlPage(tx, scope(), { title: "Site", html: "<!doctype html><title>x</title>" }));
    await expect(as((tx) => setPageFonts(tx, subAccountId, html.id, { headingFont: "Poppins" }))).rejects.toThrow("HTML");
    await expect(as((tx) => setPageFonts(tx, subAccountId, "00000000-0000-4000-8000-000000000000", { headingFont: "Poppins" }))).rejects.toThrow("no longer exists");
  });
});
