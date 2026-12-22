import { withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { addDomain, createAgency, createSubAccount, createWebsite, createWebsitePage, getWebsite, listDomains, primarySiteDomain, publishPage, savePageQuickSettings, setDomainStatus, updateWebsite, websiteStats } from "../src";

let t: TestDb;
let owner: string;
let outsider: string;
let agencyId: string;
let sub: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>, who = owner) => withUser(t.admin, { sub: who }, fn);
const scope = () => ({ agencyId, subAccountId: sub, userId: owner });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  outsider = await t.createUser("outsider@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  sub = await as((tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
  await as((tx) => createAgency(tx, { name: "Other", slug: "other" }), outsider);
});
afterAll(async () => {
  await t?.cleanup();
});

describe("website pages", () => {
  it("adds pages, saves quick settings (the old address redirects) and counts views", async () => {
    const site = await as((tx) => createWebsite(tx, scope(), { name: "Clinic website" }));
    const home = await as((tx) => createWebsitePage(tx, scope(), site, { title: "Home" }));
    const programs = await as((tx) => createWebsitePage(tx, scope(), site, { title: "Programs", slug: "programs" }));
    const nav = await as(async (tx) => (await getWebsite(tx, sub, site))!.nav);
    const coaching = await as((tx) => createWebsitePage(tx, scope(), site, { title: "1:1 Coaching", slug: "coaching", menuParentId: nav.items[1]!.id }));
    const w = await as((tx) => getWebsite(tx, sub, site));
    expect(w!.homePageId).toBe(home.id);
    expect(w!.nav.items.map((i) => i.label)).toEqual(["Home", "Programs"]);
    expect(w!.nav.items[1]!.children!.map((c) => c.pageId)).toEqual([coaching.id]);
    expect(w!.pages.find((p) => p.id === programs.id)!.inMenu).toBe(true);

    await as((tx) => publishPage(tx, sub, programs.id));
    const r = await as((tx) => savePageQuickSettings(tx, sub, programs.id, { title: "Our programs", slug: "our-programs", seoTitle: "Programs | Clinic", noindex: true }));
    expect(r.changed.sort()).toEqual(["address", "name", "seo"]);
    expect(r.previousSlug).toBe("programs");
    const [redirect] = await t.admin.execute<{ slug: string | null }>(sql`select app.page_slug_redirect(${sub}::uuid, 'programs') as slug`);
    expect(redirect!.slug).toBe("our-programs");
    const p = (await as((tx) => getWebsite(tx, sub, site)))!.pages.find((x) => x.id === programs.id)!;
    expect(p.seo).toMatchObject({ title: "Programs | Clinic", noindex: true });
    expect(await as((tx) => savePageQuickSettings(tx, sub, programs.id, { title: "Our programs" }))).toEqual({ changed: [], previousSlug: null });
    await expect(as((tx) => savePageQuickSettings(tx, sub, programs.id, { slug: "Bad Slug!" }))).rejects.toThrow();
    // Someone outside the account can't change it.
    await expect(as((tx) => savePageQuickSettings(tx, sub, programs.id, { title: "Hacked" }), outsider)).rejects.toThrow(/No page/);

    await t.admin.execute(sql`insert into page_visits (agency_id, sub_account_id, page_id, visitor_id, day, views)
      values (${agencyId}, ${sub}, ${home.id}, gen_random_uuid(), current_date, 3), (${agencyId}, ${sub}, ${programs.id}, gen_random_uuid(), current_date, 1)`);
    const s = await as((tx) => websiteStats(tx, sub, site, 30));
    expect(s.views).toBe(4);
    expect(s.visitors).toBe(2);
    expect(s.byDay).toHaveLength(30);
    expect(s.byPage[0]).toMatchObject({ pageId: home.id, views: 3 });
  });

  it("goes on a site domain, never on the member portal's domain", async () => {
    const portal = await as((tx) => addDomain(tx, scope(), "community.example.in", null, "portal"));
    const domain = await as((tx) => addDomain(tx, scope(), "example.in"));
    for (const d of [portal, domain]) await as((tx) => setDomainStatus(tx, sub, d.id, { status: "active", detail: null, records: [] }));
    const list = await as((tx) => listDomains(tx, sub));
    expect(list.map((d) => d.hostname)).toEqual(["community.example.in", "example.in"]);
    expect(primarySiteDomain(list)!.id).toBe(domain.id);

    await expect(as((tx) => createWebsite(tx, scope(), { name: "On the portal", domainId: portal.id }))).rejects.toThrow(/member portal/);
    const site = await as((tx) => createWebsite(tx, scope(), { name: "Main site", domainId: domain.id }));
    await expect(as((tx) => updateWebsite(tx, sub, site, { domainId: portal.id }))).rejects.toThrow(/member portal/);
    expect((await as((tx) => getWebsite(tx, sub, site)))!.domain).toBe("example.in");
  });
});
