import { pages, withAnon, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { blankSection, createAgency, createPage, createSubAccount, emptyPage, getPage, getPublishedPage, publishPage, readPageContent, savePageContent } from "../src";

const hero = { ...blankSection("hero"), id: "hero1" };
const cta = { ...blankSection("cta"), id: "cta1" };

describe("readPageContent", () => {
  it("returns valid content unchanged, with no issues", () => {
    const content = { ...emptyPage(), sections: [hero] };
    expect(readPageContent(content)).toEqual({ content: readPageContent(content).content, issues: [] });
    expect(readPageContent(content).content.sections).toHaveLength(1);
  });

  it("opens {} as a blank page and says the theme was reset", () => {
    const { content, issues } = readPageContent({});
    expect(content.sections).toEqual([]);
    expect(content.theme).toEqual({ primaryColor: "#4f46e5", style: "light", font: "sans" });
    expect(content.seo).toEqual({ title: "", description: "" });
    expect(issues).toEqual(["The page's colours and font couldn't be read, so the defaults are used."]);
    expect(readPageContent(null).content.sections).toEqual([]);
    expect(readPageContent([1, 2]).content.sections).toEqual([]);
  });

  it("keeps the readable sections, theme, SEO and code, and leaves out the broken ones", () => {
    const theme = { primaryColor: "#112233", style: "dark", font: "serif" };
    const { content, issues } = readPageContent({
      theme,
      seo: { title: "Hi", description: "There" },
      sections: [hero, { type: "nope", id: "x" }, { ...cta, heading: 42 }, { ...hero }, cta],
      headCode: "<meta name=a>",
      popup: "bad",
    });
    expect(content.theme).toEqual(theme);
    expect(content.seo).toEqual({ title: "Hi", description: "There" });
    expect(content.sections.map((s) => s.id)).toEqual(["hero1", "cta1"]);
    expect(content.headCode).toBe("<meta name=a>");
    expect(content.popup).toBeUndefined();
    expect(issues).toEqual(["3 sections couldn't be read and were left out.", "The page's pop-up couldn't be read and was left out."]);
  });
});

describe("pages with unreadable content", () => {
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
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  it("the editor opens a page stored as {} and the next save repairs it", async () => {
    const { id } = await as((tx) => createPage(tx, { agencyId, subAccountId, userId: owner }, { title: "Seeded", content: emptyPage() }));
    await t.admin.update(pages).set({ content: {} }).where(eq(pages.id, id));
    const page = await as((tx) => getPage(tx, subAccountId, id));
    expect(page!.content.sections).toEqual([]);
    expect(page!.contentIssues).toHaveLength(1);
    await as((tx) => savePageContent(tx, subAccountId, id, { ...page!.content, sections: [hero] }));
    const saved = await as((tx) => getPage(tx, subAccountId, id));
    expect(saved!.contentIssues).toEqual([]);
    expect(saved!.content.sections.map((s) => s.id)).toEqual(["hero1"]);
  });

  it("a live page with one broken section still shows the rest to visitors", async () => {
    const { id, slug } = await as((tx) => createPage(tx, { agencyId, subAccountId, userId: owner }, { title: "Live", content: { ...emptyPage(), sections: [hero, cta] } }));
    await as((tx) => publishPage(tx, subAccountId, id));
    const [row] = await t.admin.select({ published: pages.publishedContent }).from(pages).where(eq(pages.id, id));
    const published = row!.published as { sections: unknown[] };
    await t.admin.update(pages).set({ publishedContent: { ...published, sections: [{ type: "retired-type", id: "old" }, ...published.sections] } }).where(eq(pages.id, id));
    const live = await withAnon(t.admin, (tx) => getPublishedPage(tx, subAccountId, slug));
    expect(live!.content.sections.map((s) => s.id)).toEqual(["hero1", "cta1"]);
  });
});
