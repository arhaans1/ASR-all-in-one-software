import { pageAbVisits, pages, withAnon, withUser, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  abTestResults,
  abVerdict,
  createAgency,
  createPage,
  createSubAccount,
  duplicatePageAsVariant,
  endAbTest,
  getPublishedPageForVisitor,
  listAbTests,
  publishPage,
  startAbTest,
  submitSiteForm,
  updateAbTest,
  type PageContent,
} from "../src";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let otherSub: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const anon = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });

const sections = (heading: string): PageContent => ({
  theme: { primaryColor: "#4f46e5", style: "light", font: "sans" },
  seo: { title: heading, description: "" },
  sections: [{ type: "text", heading, body: "Hello", id: "s1" }],
} as unknown as PageContent);
const htmlPage = (html: string): PageContent => ({ theme: { primaryColor: "#4f46e5", style: "light", font: "sans" }, seo: { title: "", description: "" }, sections: [], html } as PageContent);

async function livePage(title: string, content: PageContent, sub = subAccountId) {
  const p = await as((tx) => createPage(tx, { ...scope(), subAccountId: sub }, { title, content }));
  await as((tx) => publishPage(tx, sub, p.id));
  return p;
}
const view = (slug: string, visitor: string | null) => anon((tx) => getPublishedPageForVisitor(tx, subAccountId, slug, visitor));

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Webinar Co" }));
  otherSub = await as((tx) => createSubAccount(tx, { agencyId, name: "Other Co" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("the verdict", () => {
  it("needs enough visitors and 95% confidence", () => {
    expect(abVerdict({ visitors: 20, conversions: 2 }, { visitors: 20, conversions: 8 }).winner).toBeNull();
    const clear = abVerdict({ visitors: 1000, conversions: 100 }, { visitors: 1000, conversions: 150 });
    expect(clear.winner).toBe("b");
    expect(clear.confidence).toBeGreaterThan(0.99);
    expect(clear.lift).toBeCloseTo(0.5);
    const close = abVerdict({ visitors: 500, conversions: 50 }, { visitors: 500, conversions: 55 });
    expect(close.enoughData).toBe(true);
    expect(close.winner).toBeNull();
    expect(abVerdict({ visitors: 0, conversions: 0 }, { visitors: 0, conversions: 0 })).toMatchObject({ rateA: 0, rateB: 0, confidence: 0, winner: null, lift: null });
  });
});

describe("split tests", () => {
  it("splits visitors at page A's address, each keeping their version; robots see A", async () => {
    const a = await livePage("Landing", { ...sections("Version A"), headCode: undefined });
    await t.admin.execute(sql`update public.pages set content = content || '{"headCode":"<!-- a code -->"}', published_content = published_content || '{"headCode":"<!-- a code -->"}' where id = ${a.id}`);
    const b = await as((tx) => duplicatePageAsVariant(tx, scope(), a.id));
    expect(b.slug).toBe("landing-b");
    const [bRow] = await t.admin.select().from(pages).where(eq(pages.id, b.id));
    expect(bRow!.publishedContent).toBeNull();
    expect((bRow!.content as Record<string, unknown>).headCode).toBeUndefined();
    await t.admin.execute(sql`update public.pages set content = jsonb_set(jsonb_set(content, '{sections,0,heading}', '"Version B"'), '{seo,title}', '"B title"') where id = ${b.id}`);

    const testId = await as((tx) => startAbTest(tx, scope(), { pageId: a.id, variantPageId: b.id, splitPercent: 99, goal: "opt_in" }));
    // B isn't live yet: everyone sees A, and nobody is counted.
    const v1 = randomUUID();
    expect((await view("landing", v1))!.abVariant).toBeNull();
    await as((tx) => publishPage(tx, subAccountId, b.id));

    const seen = await view("landing", v1);
    expect(seen!.id).toBe(a.id);
    const variant = seen!.abVariant;
    expect(variant === "a" || variant === "b").toBe(true);
    for (let i = 0; i < 3; i++) expect((await view("landing", v1))!.abVariant).toBe(variant);

    // Force a visitor into B: B's sections and SEO at A's id, with A's own code.
    const v2 = randomUUID();
    await view("landing", v2);
    await t.admin.update(pageAbVisits).set({ variant: "b" }).where(and(eq(pageAbVisits.testId, testId), eq(pageAbVisits.visitorId, v2)));
    const shownB = await view("landing", v2);
    expect(shownB).toMatchObject({ id: a.id, abVariant: "b" });
    expect(JSON.stringify(shownB!.content.sections)).toContain("Version B");
    expect(shownB!.content.seo.title).toBe("B title");
    expect(shownB!.content.headCode).toBe("<!-- a code -->");
    const v3 = randomUUID();
    await view("landing", v3);
    await t.admin.update(pageAbVisits).set({ variant: "a" }).where(and(eq(pageAbVisits.testId, testId), eq(pageAbVisits.visitorId, v3)));
    expect(JSON.stringify((await view("landing", v3))!.content.sections)).toContain("Version A");

    // Robots and prefetches (no visitor id) see A and aren't counted.
    const before = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.page_ab_visits where test_id = ${testId}`);
    expect((await view("landing", null))!.abVariant).toBeNull();
    expect((await view("landing", "not-a-uuid"))!.abVariant).toBeNull();
    const after = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.page_ab_visits where test_id = ${testId}`);
    expect(after[0]!.n).toBe(before[0]!.n);
    // B's own address still shows B as itself.
    expect((await view("landing-b", randomUUID()))!).toMatchObject({ id: b.id, abVariant: null });

    // Opt-ins after the first view count, per version.
    const site = await livePage("Site form", htmlPage("<form method=post action={{form_action}}><input name=email></form>"));
    await anon((tx) => submitSiteForm(tx, site.id, { email: "b-visitor@example.com" }, { visitor_id: v2 }));
    const r = await as((tx) => abTestResults(tx, subAccountId, testId));
    expect(r.b.optIns).toBe(1);
    expect(r.a.optIns).toBe(0);
    expect(r.a.visitors + r.b.visitors).toBe(3);

    // Changing the split keeps everyone's version; one running test per page.
    await as((tx) => updateAbTest(tx, subAccountId, testId, { splitPercent: "10", goal: "booking" }));
    expect((await view("landing", v2))!.abVariant).toBe("b");
    const c = await livePage("Landing C", sections("Version C"));
    await expect(as((tx) => startAbTest(tx, scope(), { pageId: a.id, variantPageId: c.id }))).rejects.toThrow(/already in a running test|already has a running/);
    await expect(as((tx) => startAbTest(tx, scope(), { pageId: c.id, variantPageId: b.id }))).rejects.toThrow(/already in a running test/);

    // Ending with B as the winner and "make B the page": A shows B's design, keeps its address and code.
    await as((tx) => endAbTest(tx, subAccountId, testId, "b", true));
    const [aRow] = await t.admin.select().from(pages).where(eq(pages.id, a.id));
    expect(aRow!.slug).toBe("landing");
    expect(JSON.stringify(aRow!.publishedContent)).toContain("Version B");
    expect((aRow!.publishedContent as Record<string, unknown>).headCode).toBe("<!-- a code -->");
    expect((await view("landing", v2))!.abVariant).toBeNull();
    const tests = await as((tx) => listAbTests(tx, subAccountId, a.id));
    expect(tests[0]).toMatchObject({ status: "ended", winner: "b", goal: "booking", splitPercent: 10 });
    // Results stop at the end of the test.
    await anon((tx) => submitSiteForm(tx, site.id, { email: "late@example.com" }, { visitor_id: v3 }));
    expect((await as((tx) => abTestResults(tx, subAccountId, testId))).a.optIns).toBe(0);
    await expect(as((tx) => endAbTest(tx, subAccountId, testId, null))).rejects.toThrow(/isn't running/);
  });

  it("only pages of the same kind and account", async () => {
    const a = await livePage("Sections page", sections("A"));
    const h = await livePage("HTML page", htmlPage("<p>hi</p>"));
    await expect(as((tx) => startAbTest(tx, scope(), { pageId: a.id, variantPageId: h.id }))).rejects.toThrow(/same kind of page/);
    const foreign = await livePage("Not yours", sections("X"), otherSub);
    await expect(as((tx) => startAbTest(tx, scope(), { pageId: a.id, variantPageId: foreign.id }))).rejects.toThrow();
    await expect(as((tx) => startAbTest(tx, scope(), { pageId: a.id, variantPageId: a.id }))).rejects.toThrow(/different page/);

    // HTML pages split too.
    const h2 = await livePage("HTML page two", htmlPage("<p>two</p>"));
    const testId = await as((tx) => startAbTest(tx, scope(), { pageId: h.id, variantPageId: h2.id, splitPercent: 50 }));
    const v = randomUUID();
    await anon((tx) => getPublishedPageForVisitor(tx, subAccountId, "html-page", v));
    await t.admin.update(pageAbVisits).set({ variant: "b" }).where(and(eq(pageAbVisits.testId, testId), eq(pageAbVisits.visitorId, v)));
    const shown = await anon((tx) => getPublishedPageForVisitor(tx, subAccountId, "html-page", v));
    expect(shown).toMatchObject({ id: h.id, abVariant: "b" });
    expect(shown!.content.html).toBe("<p>two</p>");
  });
});
