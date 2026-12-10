import { agencySuperadminKeys, pages, pageVersions, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createPage, createSubAccount, emptyPage, getPage, listPageVersions, publishPage, restorePageVersion, savePageContent, savePageTrackingCode } from "../src";

let t: TestDb;
let owner: string;
let outsider: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>, sub = owner) => withUser(t.admin, { sub }, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const withHeading = (heading: string) => ({ ...emptyPage(), sections: [{ id: "s1", type: "text", heading, body: "Body" }] });
/** Pretends the last version was taken 11 minutes ago, so the next edit keeps a new one. */
const later = (pageId: string) => t.admin.update(pageVersions).set({ createdAt: sql`created_at - interval '11 minutes'` }).where(eq(pageVersions.pageId, pageId));

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  outsider = await t.createUser("outsider@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("page version history", () => {
  let pageId: string;

  it("keeps the draft before an edit (at most one every 10 minutes) and each published copy", async () => {
    pageId = (await as((tx) => createPage(tx, scope(), { title: "Home", slug: "home", content: withHeading("One") as never }))).id;
    expect(await as((tx) => listPageVersions(tx, subAccountId, pageId))).toEqual([]);

    await as((tx) => savePageContent(tx, subAccountId, pageId, withHeading("Two")));
    await as((tx) => savePageContent(tx, subAccountId, pageId, withHeading("Three")));
    let v = await as((tx) => listPageVersions(tx, subAccountId, pageId));
    // Only "One" is kept: "Two" was replaced within 10 minutes of the last version.
    expect(v.map((x) => x.kind)).toEqual(["save"]);
    expect(v[0]!.summary).toBe("1 section: text");
    expect(v[0]!.by).toBeTruthy();

    await later(pageId);
    await as((tx) => savePageContent(tx, subAccountId, pageId, withHeading("Four")));
    await as((tx) => publishPage(tx, subAccountId, pageId));
    await as((tx) => publishPage(tx, subAccountId, pageId)); // the same copy again: no new version
    v = await as((tx) => listPageVersions(tx, subAccountId, pageId));
    expect(v.map((x) => x.kind)).toEqual(["publish", "save", "save"]);
    const headings = await t.admin.select({ h: sql<string>`content -> 'sections' -> 0 ->> 'heading'` }).from(pageVersions).where(eq(pageVersions.pageId, pageId)).orderBy(sql`created_at desc`);
    expect(headings.map((x) => x.h)).toEqual(["Four", "Three", "One"]);
  });

  it("restores a version into the draft (the replaced draft is kept), leaving the tracking code and the live page alone", async () => {
    await t.admin.insert(agencySuperadminKeys).values({ agencyId, permissionKey: "funnels.custom_code" }).onConflictDoNothing();
    await as((tx) => savePageTrackingCode(tx, subAccountId, pageId, { headCode: "<!-- pixel -->", bodyCode: "" }));
    const one = (await as((tx) => listPageVersions(tx, subAccountId, pageId))).at(-1)!;
    await as((tx) => restorePageVersion(tx, subAccountId, pageId, one.id));
    const page = (await as((tx) => getPage(tx, subAccountId, pageId)))!;
    expect((page.content.sections[0] as { heading: string }).heading).toBe("One");
    expect(page.content.headCode).toBe("<!-- pixel -->");
    const [row] = await t.admin.select({ live: sql<string>`published_content -> 'sections' -> 0 ->> 'heading'` }).from(pages).where(eq(pages.id, pageId));
    expect(row!.live).toBe("Four");
    const v = await as((tx) => listPageVersions(tx, subAccountId, pageId));
    expect(v[0]!.kind).toBe("restore");
  });

  it("keeps the newest 50; versions are read-only and private to the account", async () => {
    for (let i = 0; i < 52; i++) {
      await later(pageId);
      await as((tx) => savePageContent(tx, subAccountId, pageId, withHeading(`Edit ${i}`)));
    }
    expect(await as((tx) => listPageVersions(tx, subAccountId, pageId))).toHaveLength(50);
    expect(await as((tx) => listPageVersions(tx, subAccountId, pageId), outsider)).toEqual([]);
    const one = (await as((tx) => listPageVersions(tx, subAccountId, pageId)))[0]!;
    await expect(as((tx) => restorePageVersion(tx, subAccountId, pageId, one.id), outsider)).rejects.toThrow();
    await expect(as((tx) => tx.delete(pageVersions).where(eq(pageVersions.id, one.id)))).rejects.toThrow();
    await expect(as((tx) => tx.update(pageVersions).set({ title: "x" }).where(eq(pageVersions.id, one.id)))).rejects.toThrow();
    expect((await t.admin.select({ title: pageVersions.title }).from(pageVersions).where(eq(pageVersions.id, one.id)))[0]!.title).toBe("Home");
  });
});
