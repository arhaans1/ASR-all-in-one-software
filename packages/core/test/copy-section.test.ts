import { pages, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { copySectionToPage, createAgency, createHtmlPage, createPage, createSubAccount, emptyPage, getPage, MAX_PAGE_SECTIONS } from "../src";

let t: TestDb;
let owner: string;
let outsider: string;
let agencyId: string;
let subAccountId: string;
let otherSubAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>, sub = owner) => withUser(t.admin, { sub }, fn);
const scope = (sub = subAccountId) => ({ agencyId, subAccountId: sub, userId: owner });
const page = async (id: string, sub = subAccountId) => (await as((tx) => getPage(tx, sub, id)))!;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  outsider = await t.createUser("outsider@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  otherSubAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Other clinic" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("copySectionToPage", () => {
  it("copies a section into another page's draft with a new id, at the end or the top, keeping the target's code", async () => {
    const from = await as((tx) => createPage(tx, scope(), { title: "Offer", content: emptyPage() }));
    const to = await as((tx) => createPage(tx, scope(), { title: "Thank you", content: emptyPage() }));
    await t.admin.update(pages).set({ content: sql`${pages.content} || '{"headCode":"<!-- pixel -->"}'::jsonb` }).where(eq(pages.id, to.id));
    const source = (await page(from.id)).content.sections;
    const before = (await page(to.id)).content.sections;
    expect(source.length).toBeGreaterThan(1);

    const last = source[source.length - 1]!;
    const end = await as((tx) => copySectionToPage(tx, subAccountId, { fromPageId: from.id, sectionId: last.id, toPageId: to.id }));
    let target = (await page(to.id)).content;
    expect(target.sections).toHaveLength(before.length + 1);
    const added = target.sections[target.sections.length - 1]!;
    expect(added.id).toBe(end.sectionId);
    expect(added.id).not.toBe(last.id);
    expect({ ...added, id: last.id }).toEqual(last);
    expect(end.type).toBe(last.type);
    expect(target.headCode).toBe("<!-- pixel -->");

    const top = await as((tx) => copySectionToPage(tx, subAccountId, { fromPageId: from.id, sectionId: source[0]!.id, toPageId: to.id, position: 0 }));
    target = (await page(to.id)).content;
    expect(target.sections[0]!.id).toBe(top.sectionId);
    expect(target.sections).toHaveLength(before.length + 2);

    // The source page is unchanged; copying onto the same page adds a second copy there.
    expect((await page(from.id)).content.sections).toEqual(source);
    await as((tx) => copySectionToPage(tx, subAccountId, { fromPageId: from.id, sectionId: source[0]!.id, toPageId: from.id, position: 1 }));
    const same = (await page(from.id)).content.sections;
    expect(same).toHaveLength(source.length + 1);
    expect(same[1]!.type).toBe(source[0]!.type);
  });

  it("refuses HTML pages, missing sections, full pages, other accounts' pages and outsiders", async () => {
    const from = await as((tx) => createPage(tx, scope(), { title: "Webinar", content: emptyPage() }));
    const sectionId = (await page(from.id)).content.sections[0]!.id;
    const html = await as((tx) => createHtmlPage(tx, scope(), { title: "Home", html: "<!doctype html><html><body><h1>Hi</h1></body></html>" }));
    await expect(as((tx) => copySectionToPage(tx, subAccountId, { fromPageId: from.id, sectionId, toPageId: html.id }))).rejects.toThrow(/HTML/);
    await expect(as((tx) => copySectionToPage(tx, subAccountId, { fromPageId: from.id, sectionId: "nope", toPageId: from.id }))).rejects.toThrow(/no longer on the page/);

    const full = await as((tx) => createPage(tx, scope(), { title: "Full", content: emptyPage() }));
    const one = (await page(full.id)).content.sections[0]!;
    await t.admin
      .update(pages)
      .set({ content: sql`jsonb_set(${pages.content}, '{sections}', ${JSON.stringify(Array.from({ length: MAX_PAGE_SECTIONS }, (_, i) => ({ ...one, id: `s${i}` })))}::jsonb)` })
      .where(eq(pages.id, full.id));
    await expect(as((tx) => copySectionToPage(tx, subAccountId, { fromPageId: from.id, sectionId, toPageId: full.id }))).rejects.toThrow(/most a page can have/);

    // A page in another client account isn't found from this one.
    const elsewhere = await as((tx) => createPage(tx, scope(otherSubAccountId), { title: "Elsewhere", content: emptyPage() }));
    await expect(as((tx) => copySectionToPage(tx, subAccountId, { fromPageId: from.id, sectionId, toPageId: elsewhere.id }))).rejects.toThrow(/no longer exists/);
    await expect(as((tx) => copySectionToPage(tx, subAccountId, { fromPageId: from.id, sectionId, toPageId: from.id }), outsider)).rejects.toThrow();
  });
});
