import { orders, products, withAnon, withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addPagesToWebsite,
  copyWebsiteToAccount,
  createAgency,
  createCalendar,
  createForm,
  createFolder,
  createSubAccount,
  createWebsite,
  deleteFolder,
  deleteFunnel,
  deleteFunnels,
  renameFunnel,
  deletePages,
  deleteWebsite,
  duplicateWebsite,
  funnelListTotals,
  getSiteChrome,
  getWebsite,
  listFolders,
  listFunnelsOverview,
  listWebsites,
  moveToFolder,
  pageFunnels,
  publishWebsite,
  recordPageView,
  renameFolder,
  setPageInMenu,
  unpublishPages,
  updateWebsite,
  websitesBulk,
} from "../src";

let t: TestDb;
let owner: string;
let agencyId: string;
let sub: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const scope = () => ({ agencyId, subAccountId: sub, userId: owner });

async function page(slug: string, published = true) {
  const [r] = await t.admin.execute<{ id: string }>(sql`insert into pages (agency_id, sub_account_id, title, slug, content, published_content, published_at)
    values (${agencyId}, ${sub}, ${slug}, ${slug}, '{"sections": []}'::jsonb, ${published ? sql`'{"sections": []}'::jsonb` : null}, ${published ? sql`now()` : null}) returning id`);
  return r!.id;
}
async function funnel(name: string, status = "draft") {
  const [f] = await t.admin.execute<{ id: string }>(sql`insert into funnels (agency_id, sub_account_id, name, type, status) values (${agencyId}, ${sub}, ${name}, 'blank', ${status}) returning id`);
  return f!.id;
}
async function step(funnelId: string, position: number, pageId: string) {
  await t.admin.execute(sql`insert into funnel_steps (agency_id, sub_account_id, funnel_id, position, key, name, kind, page_id)
    values (${agencyId}, ${sub}, ${funnelId}, ${position}, ${`k${position}`}, ${`Step ${position}`}, 'page', ${pageId})`);
}

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await withUser(t.admin, { sub: owner }, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  sub = await as((tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
});
afterAll(async () => {
  await t?.cleanup();
});

describe("funnels list", () => {
  it("lists funnels with folders, search, filters, sorting and 30-day numbers", async () => {
    const a = await funnel("Masterclass Jan", "published");
    const b = await funnel("Masterclass Feb");
    const c = await funnel("Lead magnet");
    const pa = await page("jan-optin");
    const pb = await page("feb-optin", false);
    await step(a, 0, pa);
    await step(b, 0, pb);
    const v1 = randomUUID();
    const v2 = randomUUID();
    const service = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
    await recordPageView(service, pa, v1);
    await recordPageView(service, pa, v2);
    const [p] = await t.admin.insert(products).values({ agencyId, subAccountId: sub, name: "Course", amount: 69900 }).returning({ id: products.id });
    await t.admin.insert(orders).values({ id: randomUUID(), agencyId, subAccountId: sub, productId: p!.id, productName: "Course", amount: 69900, currency: "INR", provider: "razorpay", providerRef: "x1", status: "paid", paidAt: new Date(Date.now() + 1000), tracking: { visitor_id: v1 } });

    const all = await as((tx) => listFunnelsOverview(tx, sub));
    expect(all.map((f) => f.name).sort()).toEqual(["Lead magnet", "Masterclass Feb", "Masterclass Jan"]);
    const jan = all.find((f) => f.id === a)!;
    expect(jan).toMatchObject({ visitors: 2, sales: 1, revenue: { INR: 69900 }, steps: 1, firstPageId: pa, firstSlug: "jan-optin", status: "published" });
    expect(funnelListTotals(all)).toMatchObject({ funnels: 3, live: 1, visitors: 2, sales: 1 });

    const folder = await as((tx) => createFolder(tx, scope(), { kind: "funnel", name: "Masterclasses" }));
    expect(await as((tx) => moveToFolder(tx, sub, "funnel", [a, b], folder))).toBe(2);
    expect((await as((tx) => listFolders(tx, sub, "funnel")))[0]).toMatchObject({ name: "Masterclasses", count: 2 });
    expect((await as((tx) => listFunnelsOverview(tx, sub, { folderId: folder, status: "live" }))).map((f) => f.id)).toEqual([a]);
    expect((await as((tx) => listFunnelsOverview(tx, sub, { search: "/feb-opt" }))).map((f) => f.id)).toEqual([b]);
    expect((await as((tx) => listFunnelsOverview(tx, sub, { folderId: "none" }))).map((f) => f.id)).toEqual([c]);
    expect((await as((tx) => listFunnelsOverview(tx, sub, { sort: "name" }))).map((f) => f.name)).toEqual(["Lead magnet", "Masterclass Feb", "Masterclass Jan"]);
    expect((await as((tx) => listFunnelsOverview(tx, sub, { sort: "visitors" })))[0]!.id).toBe(a);

    await as((tx) => renameFolder(tx, sub, folder, "Masterclass funnels"));
    await expect(as((tx) => createFolder(tx, scope(), { kind: "funnel", name: "masterclass funnels" }))).rejects.toThrow(/already a folder/);
    expect(await as((tx) => deleteFolder(tx, sub, folder))).toEqual({ kept: 2 });
    expect((await as((tx) => listFunnelsOverview(tx, sub, { folderId: "none" }))).length).toBe(3);
  });
});

describe("all pages", () => {
  it("says how many of a funnel's steps aren't pages (a checkout step has no page)", async () => {
    const f = await funnel("PVSL test");
    const reg = await page("pvsl-reg");
    const watch = await page("pvsl-watch");
    await step(f, 0, reg);
    await t.admin.execute(sql`insert into funnel_steps (agency_id, sub_account_id, funnel_id, position, key, name, kind)
      values (${agencyId}, ${sub}, ${f}, 1, 'checkout', 'Checkout', 'checkout')`);
    await step(f, 2, watch);
    const map = await as((tx) => pageFunnels(tx, sub));
    expect(map.get(reg)).toEqual({ id: f, name: "PVSL test", steps: 3, nonPageSteps: ["Checkout"] });
    expect(map.get(watch)).toMatchObject({ steps: 3, nonPageSteps: ["Checkout"] });
  });
});

describe("duplicate website", () => {
  it("copies the pages, folders, menu, footer and look as a new draft pointing at the copies", async () => {
    const home = await page("dup-home");
    const about = await page("dup-about");
    const outside = await page("dup-outside");
    const site = await as((tx) => createWebsite(tx, scope(), { name: "Dup site", theme: { primaryColor: "#112233", style: "dark" } }));
    await as((tx) => addPagesToWebsite(tx, sub, site, [home, about], { inMenu: true }));
    const folder = await as((tx) => createFolder(tx, scope(), { kind: "page", name: "Info", websiteId: site }));
    await as((tx) => moveToFolder(tx, sub, "page", [about], folder));
    const w0 = (await as((tx) => getWebsite(tx, sub, site)))!;
    await as((tx) =>
      updateWebsite(tx, sub, site, {
        nav: { items: [...w0.nav.items, { label: "Elsewhere", pageId: outside }, { label: "Docs", href: "https://example.com/docs" }], cta: { label: "Talk", pageId: about } },
        footer: { text: "© Dup", links: [{ label: "About", pageId: about }] },
      }),
    );
    await as((tx) => publishWebsite(tx, sub, site));

    const copy = await as((tx) => duplicateWebsite(tx, scope(), site));
    expect(copy).toMatchObject({ name: "Dup site (copy)", pages: 2 });
    const w = (await as((tx) => getWebsite(tx, sub, copy.id)))!;
    expect(w).toMatchObject({ status: "draft", domainId: null, theme: { primaryColor: "#112233", style: "dark" } });
    expect(w.pages.map((p) => [p.slug, p.status]).sort()).toEqual([
      ["dup-about-copy", "draft"],
      ["dup-home-copy", "draft"],
    ]);
    const bySlug = new Map(w.pages.map((p) => [p.slug, p]));
    const homeCopy = bySlug.get("dup-home-copy")!;
    const aboutCopy = bySlug.get("dup-about-copy")!;
    expect(w.homePageId).toBe(homeCopy.id);
    expect(w.folders).toEqual([expect.objectContaining({ name: "Info", count: 1 })]);
    expect(aboutCopy.folderId).toBe(w.folders[0]!.id);
    // The menu points at the copies; links to pages outside the site and addresses stay as they were.
    expect(w.nav.items.map((i) => i.pageId ?? i.href)).toEqual([homeCopy.id, aboutCopy.id, outside, "https://example.com/docs"]);
    expect(w.nav.cta?.pageId).toBe(aboutCopy.id);
    expect(w.footer.links?.map((l) => l.pageId)).toEqual([aboutCopy.id]);
    // The original is untouched.
    const orig = (await as((tx) => getWebsite(tx, sub, site)))!;
    expect(orig.pages.map((p) => p.id).sort()).toEqual([home, about].sort());
    expect(orig.status).toBe("published");
    // Copying again picks the next free name.
    expect((await as((tx) => duplicateWebsite(tx, scope(), site))).name).toBe("Dup site (copy 2)");
  });
});

describe("copy website to another client account", () => {
  it("copies pages, forms, folders and menu into the other account; calendars, products and outside links are cleared", async () => {
    const other = await as((tx) => createSubAccount(tx, { agencyId, name: "Other clinic" }));
    const formId = await as((tx) => createForm(tx, scope(), "Cp enquiry", { fields: [] as never, settings: { redirectUrl: `/p/${sub}/cp-about` } as never }));
    const calId = await as((tx) => createCalendar(tx, scope(), "Cp calls"));
    const [prod] = await t.admin.insert(products).values({ agencyId, subAccountId: sub, name: "Cp course", amount: 100 }).returning({ id: products.id });
    const content = (extra: object) =>
      JSON.stringify({ sections: [{ type: "form", props: { formId, calendarId: calId, productId: prod!.id, href: `/p/${sub}/cp-about?x=1` } }], ...extra });
    const ins = async (slug: string, json: string, subId = sub) => {
      const [r] = await t.admin.execute<{ id: string }>(sql`insert into pages (agency_id, sub_account_id, title, slug, content) values (${agencyId}, ${subId}, ${slug}, ${slug}, ${json}::jsonb) returning id`);
      return r!.id;
    };
    const home = await ins("cp-home", content({ headCode: "<script>1</script>" }));
    const about = await ins("cp-about", content({}));
    const outside = await page("cp-outside");
    await ins("cp-home", '{"sections": []}', other); // taken there: the copy gets "-2"
    const site = await as((tx) => createWebsite(tx, scope(), { name: "Cp site", theme: { primaryColor: "#445566" } }));
    await as((tx) => addPagesToWebsite(tx, sub, site, [home, about], { inMenu: true }));
    const folder = await as((tx) => createFolder(tx, scope(), { kind: "page", name: "Info", websiteId: site }));
    await as((tx) => moveToFolder(tx, sub, "page", [about], folder));
    const w0 = (await as((tx) => getWebsite(tx, sub, site)))!;
    await as((tx) => updateWebsite(tx, sub, site, { nav: { items: [...w0.nav.items, { label: "Elsewhere", pageId: outside }], cta: null }, footer: { text: "x", links: [{ label: "Out", pageId: outside }] } }));

    await expect(as((tx) => copyWebsiteToAccount(tx, scope(), site, sub))).rejects.toThrow(/another client account/);
    const copy = await as((tx) => copyWebsiteToAccount(tx, scope(), site, other));
    expect(copy).toMatchObject({ name: "Cp site", pages: 2, forms: 1 });
    expect(copy.gaps.sort()).toEqual(["calendar", "outsideLinks", "product"]);
    const w = (await as((tx) => getWebsite(tx, other, copy.id)))!;
    expect(w).toMatchObject({ status: "draft", theme: { primaryColor: "#445566" } });
    const bySlug = new Map(w.pages.map((p) => [p.slug, p]));
    expect([...bySlug.keys()].sort()).toEqual(["cp-about", "cp-home-2"]);
    expect(w.homePageId).toBe(bySlug.get("cp-home-2")!.id);
    expect(w.nav.items.map((i) => i.pageId)).toEqual([bySlug.get("cp-home-2")!.id, bySlug.get("cp-about")!.id]);
    expect(w.footer.links).toEqual([]);
    expect(w.folders).toEqual([expect.objectContaining({ name: "Info", count: 1 })]);

    const [f] = await t.admin.execute<{ id: string; settings: { redirectUrl: string } }>(sql`select id, settings from forms where sub_account_id = ${other} and name = 'Cp enquiry'`);
    const rows = await t.admin.execute<{ slug: string; content: { headCode?: string; sections: { props: Record<string, string> }[] } }>(sql`select slug, content from pages where website_id = ${copy.id}`);
    const homeCopy = rows.find((r) => r.slug === "cp-home-2")!;
    expect(homeCopy.content.headCode).toBe("<script>1</script>"); // custom code comes along (on by default)
    expect(homeCopy.content.sections[0]!.props).toEqual({ formId: f!.id, calendarId: "", productId: "", href: `/p/${other}/cp-about?x=1` });
    expect(f!.settings.redirectUrl).toBe(`/p/${other}/cp-about`);
    // Turned off for the person: the copy leaves the code out and says so.
    await t.admin.execute(sql`insert into membership_overrides (membership_id, permission_key, effect) select id, 'funnels.custom_code', 'deny' from memberships where agency_id = ${agencyId}`);
    const plain = await as((tx) => copyWebsiteToAccount(tx, scope(), site, other));
    await t.admin.execute(sql`delete from membership_overrides where permission_key = 'funnels.custom_code'`);
    expect(plain.gaps).toContain("customCode");
    expect(await t.admin.execute(sql`select 1 from pages where website_id = ${plain.id} and content ? 'headCode'`)).toHaveLength(0);
    // The original account is untouched.
    expect((await as((tx) => getWebsite(tx, sub, site)))!.pages.map((p) => p.id).sort()).toEqual([home, about].sort());
  });
});

describe("move pages between websites", () => {
  it("takes moved pages out of the old website's menu and home page", async () => {
    const x = await page("mv-x");
    const y = await page("mv-y");
    const from = await as((tx) => createWebsite(tx, scope(), { name: "Mv from" }));
    const to = await as((tx) => createWebsite(tx, scope(), { name: "Mv to" }));
    await as((tx) => addPagesToWebsite(tx, sub, from, [x, y], { inMenu: true }));
    expect((await as((tx) => getWebsite(tx, sub, from)))!.homePageId).toBe(x);
    await as((tx) => addPagesToWebsite(tx, sub, to, [x]));
    const f = (await as((tx) => getWebsite(tx, sub, from)))!;
    expect(f.pages.map((p) => p.id)).toEqual([y]);
    expect(f.nav.items.map((i) => i.pageId)).toEqual([y]);
    expect(f.homePageId).toBeNull();
    expect((await as((tx) => getWebsite(tx, sub, to)))!.homePageId).toBe(x);
  });
});

describe("delete pages", () => {
  it("deletes ticked pages, keeps funnel steps, and takes deleted pages out of their website's menu", async () => {
    const a = await page("del-a");
    const b = await page("del-b");
    const stepPage = await page("del-step");
    const f = await funnel("Del funnel");
    await step(f, 0, stepPage);
    const site = await as((tx) => createWebsite(tx, scope(), { name: "Del site" }));
    await as((tx) => addPagesToWebsite(tx, sub, site, [a, b], { inMenu: true }));
    await as((tx) => updateWebsite(tx, sub, site, { homePageId: a }));
    const r = await as((tx) => deletePages(tx, sub, [a, stepPage]));
    expect(r).toEqual({ deleted: 1, skipped: ["del-step"] });
    const left = await t.admin.execute<{ id: string }>(sql`select id from pages where id in (${a}, ${b}, ${stepPage})`);
    expect(left.map((x) => x.id).sort()).toEqual([b, stepPage].sort());
    const w = (await as((tx) => getWebsite(tx, sub, site)))!;
    expect(w.nav.items.map((i) => i.pageId)).toEqual([b]);
    expect(w.homePageId).toBeNull();
  });
});

describe("unpublish pages", () => {
  it("takes ticked live pages offline (drafts kept), keeps steps of a live funnel live, and skips pages already offline", async () => {
    const a = await page("unpub-a");
    const draft = await page("unpub-draft", false);
    const liveStep = await page("unpub-live-step");
    const draftStep = await page("unpub-draft-step");
    await step(await funnel("Unpub live", "published"), 0, liveStep);
    await step(await funnel("Unpub draft"), 0, draftStep);
    const r = await as((tx) => unpublishPages(tx, sub, [a, draft, liveStep, draftStep, a]));
    expect(r).toEqual({ unpublished: 2, skipped: ["unpub-live-step"] });
    const rows = await t.admin.execute<{ id: string; live: boolean; has_draft: boolean }>(
      sql`select id, published_at is not null and published_content is not null as live, content is not null as has_draft from pages where id in (${a}, ${draft}, ${liveStep}, ${draftStep})`,
    );
    const live = Object.fromEntries(rows.map((x) => [x.id, x.live]));
    expect(live).toEqual({ [a]: false, [draft]: false, [liveStep]: true, [draftStep]: false });
    expect(rows.every((x) => x.has_draft)).toBe(true);
    expect(await as((tx) => unpublishPages(tx, sub, [a]))).toEqual({ unpublished: 0, skipped: [] });
    await expect(as((tx) => unpublishPages(tx, sub, []))).rejects.toThrow("Tick the pages first.");
  });
});

describe("rename funnel", () => {
  it("renames, and refuses an empty or taken name (ignoring case) or an unknown funnel", async () => {
    const f1 = await funnel("Rn one");
    await funnel("Rn two");
    expect(await as((tx) => renameFunnel(tx, sub, f1, "  Rn renamed  "))).toEqual({ name: "Rn renamed" });
    const [row] = await t.admin.execute<{ name: string }>(sql`select name from funnels where id = ${f1}`);
    expect(row!.name).toBe("Rn renamed");
    await expect(as((tx) => renameFunnel(tx, sub, f1, "rn TWO"))).rejects.toThrow('Another funnel is already called "rn TWO".');
    await expect(as((tx) => renameFunnel(tx, sub, f1, "  "))).rejects.toThrow("Name the funnel.");
    await expect(as((tx) => renameFunnel(tx, sub, randomUUID(), "X"))).rejects.toThrow("No funnel with that id.");
  });
});

describe("delete funnels", () => {
  it("deletes the ticked funnels and their step pages; a page another funnel uses is kept", async () => {
    const p1 = await page("df-1");
    const shared = await page("df-shared");
    const f1 = await funnel("Df one");
    const f2 = await funnel("Df two");
    const f3 = await funnel("Df three");
    await step(f1, 0, p1);
    await step(f1, 1, shared);
    await step(f3, 0, shared);
    expect(await as((tx) => deleteFunnels(tx, sub, [f1, f2, f2]))).toEqual({ funnels: 2, pagesDeleted: 1, keptPages: [expect.any(String)] });
    const left = await t.admin.execute<{ id: string }>(sql`select id from funnels where id in (${f1}, ${f2}, ${f3})`);
    expect(left.map((r) => r.id)).toEqual([f3]);
    expect(await t.admin.execute(sql`select 1 from pages where id = ${p1}`)).toHaveLength(0);
    expect(await t.admin.execute(sql`select 1 from pages where id = ${shared}`)).toHaveLength(1);
    expect(await as((tx) => deleteFunnels(tx, sub, []))).toEqual({ funnels: 0, pagesDeleted: 0, keptPages: [] });
  });

  it("with keepPages, only the funnels go; one funnel the same way", async () => {
    const p1 = await page("dfk-1");
    const p2 = await page("dfk-2");
    const f1 = await funnel("Dfk one");
    const f2 = await funnel("Dfk two");
    await step(f1, 0, p1);
    await step(f2, 0, p2);
    expect(await as((tx) => deleteFunnels(tx, sub, [f1], { keepPages: true }))).toEqual({ funnels: 1, pagesDeleted: 0, keptPages: [] });
    expect(await t.admin.execute(sql`select 1 from pages where id = ${p1}`)).toHaveLength(1);
    expect(await as((tx) => deleteFunnel(tx, sub, f2))).toEqual({ pagesDeleted: 1, keptPages: [] });
    expect(await t.admin.execute(sql`select 1 from pages where id = ${p2}`)).toHaveLength(0);
  });
});

describe("delete website", () => {
  it("keeps its pages, or with pages: deletes them too except funnel steps", async () => {
    const k = await page("dw-keep");
    const keepSite = await as((tx) => createWebsite(tx, scope(), { name: "Dw keep" }));
    await as((tx) => addPagesToWebsite(tx, sub, keepSite, [k], { inMenu: true }));
    expect(await as((tx) => deleteWebsite(tx, sub, keepSite))).toEqual({ pagesDeleted: 0, kept: [] });
    const [kept] = await t.admin.execute<{ website_id: string | null }>(sql`select website_id from pages where id = ${k}`);
    expect(kept!.website_id).toBeNull();

    const a = await page("dw-a");
    const b = await page("dw-b");
    const stepPage = await page("dw-step");
    await step(await funnel("Dw funnel"), 0, stepPage);
    const site = await as((tx) => createWebsite(tx, scope(), { name: "Dw all" }));
    await as((tx) => addPagesToWebsite(tx, sub, site, [a, b, stepPage], { inMenu: true }));
    expect(await as((tx) => deleteWebsite(tx, sub, site, { pages: true }))).toEqual({ pagesDeleted: 2, kept: ["dw-step"] });
    const left = await t.admin.execute<{ id: string; website_id: string | null }>(sql`select id, website_id from pages where id in (${a}, ${b}, ${stepPage})`);
    expect(left).toEqual([{ id: stepPage, website_id: null }]);
    expect(await t.admin.execute(sql`select 1 from websites where id = ${site}`)).toHaveLength(0);
  });
});

describe("websites bulk", () => {
  it("publishes ticked websites, then deletes them with or without their pages", async () => {
    const a = await page("wb-a", false);
    const b = await page("wb-b", false);
    const s1 = await as((tx) => createWebsite(tx, scope(), { name: "Wb one" }));
    const s2 = await as((tx) => createWebsite(tx, scope(), { name: "Wb two" }));
    await as((tx) => addPagesToWebsite(tx, sub, s1, [a]));
    await as((tx) => addPagesToWebsite(tx, sub, s2, [b]));
    expect(await as((tx) => websitesBulk(tx, sub, [s1, s2], { kind: "publish" }))).toEqual({ websites: 2, pages: 2, kept: [] });
    const live = await t.admin.execute<{ status: string }>(sql`select status from websites where id in (${s1}, ${s2})`);
    expect(live.map((r) => r.status)).toEqual(["published", "published"]);
    expect(await as((tx) => websitesBulk(tx, sub, [s1], { kind: "delete" }))).toEqual({ websites: 1, pages: 0, kept: [] });
    expect(await as((tx) => websitesBulk(tx, sub, [s2], { kind: "delete", pages: true }))).toEqual({ websites: 1, pages: 1, kept: [] });
    const left = await t.admin.execute<{ id: string }>(sql`select id from pages where id in (${a}, ${b})`);
    expect(left.map((r) => r.id)).toEqual([a]);
  });
});

describe("websites", () => {
  it("groups pages, keeps one menu and footer, and shows them live only after publishing", async () => {
    const home = await page("home");
    const about = await page("about");
    const programs = await page("programs");
    const coaching = await page("coaching", false);
    const site = await as((tx) => createWebsite(tx, scope(), { name: "Clinic website" }));
    await as((tx) => addPagesToWebsite(tx, sub, site, [home, about, programs, coaching], { inMenu: true }));
    let w = (await as((tx) => getWebsite(tx, sub, site)))!;
    expect(w.homePageId).toBe(home);
    expect(w.pages.map((p) => [p.slug, p.inMenu, p.status])).toEqual([
      ["about", true, "live"],
      ["coaching", true, "draft"],
      ["home", true, "live"],
      ["programs", true, "live"],
    ]);
    // Nest coaching under Programs, add a button and a footer.
    await as((tx) => setPageInMenu(tx, sub, site, coaching, false));
    const programsItem = w.nav.items.find((i) => i.pageId === programs)!;
    await as((tx) => setPageInMenu(tx, sub, site, coaching, true, { parentItemId: programsItem.id, label: "1:1 Coaching" }));
    w = (await as((tx) => getWebsite(tx, sub, site)))!;
    await as((tx) => updateWebsite(tx, sub, site, { nav: { ...w.nav, cta: { label: "Book a call", href: "https://example.com/book" } }, footer: { text: "© Clinic", links: [{ label: "About", pageId: about }] } }));
    await expect(as((tx) => updateWebsite(tx, sub, site, { nav: { items: [{ label: "Bad", href: "javascript:alert(1)" }] } }))).rejects.toThrow();

    // Nothing shows to visitors until the site is published.
    expect(await withAnon(t.admin, (tx) => getSiteChrome(tx, about, { base: "" }))).toBeNull();
    expect(await as((tx) => publishWebsite(tx, sub, site))).toEqual({ published: 1 });
    // Right after publishing nothing is unpublished, even after the menu went through jsonb (which reorders keys).
    w = (await as((tx) => getWebsite(tx, sub, site)))!;
    expect(w.chromeChanged).toBe(false);
    expect(w.pages.filter((p) => p.status !== "live")).toEqual([]);
    const chrome = (await withAnon(t.admin, (tx) => getSiteChrome(tx, about, { base: "" })))!;
    expect(chrome.nav.map((i) => [i.label, i.href, i.active])).toEqual([
      ["home", "/", false],
      ["about", "/about", true],
      ["programs", "/programs", false],
    ]);
    expect(chrome.nav[2]!.children.map((c) => [c.label, c.href])).toEqual([["1:1 Coaching", "/coaching"]]);
    expect(chrome.cta).toMatchObject({ label: "Book a call", href: "https://example.com/book" });
    expect(chrome.footer).toMatchObject({ text: "© Clinic", links: [{ label: "About", href: "/about" }] });
    const onApp = (await withAnon(t.admin, (tx) => getSiteChrome(tx, home, { base: `/p/${sub}` })))!;
    expect(onApp.nav[1]!.href).toBe(`/p/${sub}/about`);
    // On the app's address there is no page at /p/<account>: the home page keeps its own address there; on the
    // client's own domain it is "/".
    const [homeRow] = await t.admin.execute<{ slug: string }>(sql`select slug from pages where id = ${home}`);
    expect([onApp.homeHref, onApp.nav[0]!.href]).toEqual([`/p/${sub}/${homeRow!.slug}`, `/p/${sub}/${homeRow!.slug}`]);
    expect(chrome.homeHref).toBe("/");

    // "In menu" off: gone from the live menu only after publishing again.
    await as((tx) => setPageInMenu(tx, sub, site, about, false));
    expect((await withAnon(t.admin, (tx) => getSiteChrome(tx, home, { base: "" })))!.nav.map((i) => i.label)).toContain("about");
    expect((await as((tx) => getWebsite(tx, sub, site)))!.chromeChanged).toBe(true);
    await as((tx) => publishWebsite(tx, sub, site));
    expect((await withAnon(t.admin, (tx) => getSiteChrome(tx, home, { base: "" })))!.nav.map((i) => i.label)).toEqual(["home", "programs"]);
    expect((await as((tx) => getWebsite(tx, sub, site)))!.chromeChanged).toBe(false);

    // Page folders, and the list.
    const folder = await as((tx) => createFolder(tx, scope(), { kind: "page", name: "Programs", websiteId: site }));
    await as((tx) => moveToFolder(tx, sub, "page", [programs, coaching], folder));
    w = (await as((tx) => getWebsite(tx, sub, site)))!;
    expect(w.folders).toEqual([expect.objectContaining({ name: "Programs", count: 2 })]);
    const list = await as((tx) => listWebsites(tx, sub, { search: "coach" }));
    expect(list).toEqual([expect.objectContaining({ id: site, pageCount: 4, liveCount: 4, status: "published" })]);
  });
});
