import { forms, funnels, funnelSteps, pages, withAnon, withUser, type UserTx } from "@asr/db";
import { asc, eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createFromCatalog, findNode, insertNode } from "../src/page-tree/ops";
import {
  blankSection,
  changePageTree,
  emptyPage,
  getPageTree,
  createAgency,
  createCalendarQuick,
  createForm,
  createFormForPage,
  createPage,
  createSubAccount,
  embedCalendar,
  embedForm,
  embedOrderForm,
  fromLegacyPopup,
  getCalendar,
  getForm,
  getPage,
  instantiateFunnelTemplate,
  listPageButtons,
  listPagePopups,
  setButtonAction,
  addFunnelStep,
  moveFunnelStep,
  pageContentSchema,
  pagePopups,
  pagePopupsSchema,
  popupCalendarIds,
  popupProductIds,
  publishedPageLight,
  publishPage,
  popupFormNumbers,
  freeButton,
  deleteProduct,
  setOrderBump,
  popupHref,
  popupIdFromHref,
  setPagePopups,
  withPagePopups,
  wireButtons,
  type PageContent,
  type StoredSection,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
process.env.APP_URL = "https://crm.example.test";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const FORM_ID = "11111111-2222-4333-8444-555555555555";

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Coach Co" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("page pop-ups (data)", () => {
  it("opens the main pop-up with #popup and the others with #popup:<id>, never a form id", () => {
    expect(popupHref("main")).toBe("#popup");
    expect(popupHref("pp-abcd1234")).toBe("#popup:pp-abcd1234");
    expect(popupIdFromHref("#popup")).toBe("main");
    expect(popupIdFromHref(" #popup:pp-abcd1234 ")).toBe("pp-abcd1234");
    // "#popup:<form id>" is the forms script's (docs/CUSTOM-PAGES.md), not a page pop-up.
    expect(popupIdFromHref(`#popup:${FORM_ID}`)).toBeNull();
    expect(popupIdFromHref("#contact")).toBeNull();
  });

  it("reads the old single pop-up as 'main' and writes it back there, the rest in popups", () => {
    const content: Pick<PageContent, "popup" | "popups"> = { popup: { formId: FORM_ID, heading: "Join", subheading: null, autoOpen: "exit", autoRepeat: "week" } };
    const list = pagePopups(content);
    expect(list).toEqual([expect.objectContaining({ id: "main", formId: FORM_ID, heading: "Join", trigger: "exit", frequency: "week" })]);
    const two = withPagePopups(content, [...list, { id: "pp-exit0001", name: "Exit offer", formId: null, message: { heading: "Wait!", body: "Take 10% off", ctaLabel: "Claim", ctaHref: "/offer" }, trigger: "exit" }]);
    expect(two.popup).toMatchObject({ formId: FORM_ID, heading: "Join", autoOpen: "exit", autoRepeat: "week" });
    expect(two.popups).toEqual([expect.objectContaining({ id: "pp-exit0001", size: "md", position: "center", frequency: "visit" })]);
    expect(pagePopups(two).map((p) => p.id)).toEqual(["main", "pp-exit0001"]);
    // Removing every pop-up clears both.
    const none = withPagePopups(two, []);
    expect(none.popup).toBeNull();
    expect(none.popups).toBeUndefined();
    expect(fromLegacyPopup({ formId: FORM_ID, heading: null, subheading: null }).trigger).toBe("click");
  });

  it("checks ids, the limit, and a form or message on each", () => {
    const one = { id: "pp-aaaa1111", name: "A", formId: FORM_ID };
    expect(pagePopupsSchema.safeParse([one, one]).success).toBe(false);
    expect(pagePopupsSchema.safeParse([{ ...one, formId: null }]).success).toBe(false);
    expect(pagePopupsSchema.safeParse([{ ...one, id: FORM_ID }]).success).toBe(false);
    expect(pagePopupsSchema.safeParse(Array.from({ length: 11 }, (_, i) => ({ ...one, id: `pp-aaaa${1000 + i}` }))).success).toBe(false);
    expect(() => withPagePopups({}, [{ id: "main", name: "Main", formId: null, message: { heading: "Hi" } }])).toThrow(/needs a form/);
    // The page schema keeps them (a stored page with popups round-trips).
    const page = pageContentSchema.parse({ theme: { primaryColor: "#123456", style: "light", font: "sans" }, seo: { title: "", description: "" }, sections: [], popups: [one] });
    expect(page.popups).toEqual([expect.objectContaining({ id: "pp-aaaa1111", trigger: "click" })]);
  });

  it("points every button (or the chosen ones) at a pop-up, leaving the menu alone", () => {
    const sections = [
      { id: "h", type: "header", brandName: "X", imageUrl: null, links: [], ctaLabel: "Contact", ctaHref: "#contact", sticky: true },
      { id: "a", type: "hero", eyebrow: null, heading: "H", subheading: null, ctaLabel: "Go", ctaHref: "#", secondaryCtaLabel: "More", secondaryCtaHref: "#faq", imageUrl: null, align: "center" },
      { id: "b", type: "pricing", heading: "P", subheading: null, plans: [{ name: "One", price: "₹9", period: null, features: [], ctaLabel: "Buy", ctaHref: "#", highlighted: false }] },
    ] as unknown as StoredSection[];
    const all = wireButtons(sections, "all", "#popup:pp-abcd1234");
    expect(all.wired.map((w) => `${w.sectionId}.${w.path}`)).toEqual(["a.ctaHref", "b.plans.0.ctaHref"]);
    expect((all.sections[0] as { ctaHref: string }).ctaHref).toBe("#contact");
    const some = wireButtons(sections, [{ sectionId: "a", path: "secondaryCtaHref" }], "#popup");
    expect(some.sections[1]).toMatchObject({ ctaHref: "#", secondaryCtaHref: "#popup" });
    expect(() => wireButtons(sections, [{ sectionId: "zz" }], "#popup")).toThrow(/no section/);
    // With a filter, "all" leaves buttons that go somewhere else and lists them.
    const free = freeButton({ sections, popup: null, popups: [{ id: "pp-other123", name: "Other", formId: FORM_ID, trigger: "click", frequency: "visit", size: "md", position: "center" }] } as unknown as PageContent, "#popup:pp-abcd1234");
    expect(["", "#", " # ", "#popup:pp-abcd1234", "#popup", "#popup:pp-gone1234"].map(free)).toEqual([true, true, true, true, true, true]);
    expect(["#popup:pp-other123", "/pricing", "#contact", "https://x.test/pay/1"].map(free)).toEqual([false, false, false, false]);
    const linked = [...sections, { id: "c", type: "cta", heading: "C", subheading: null, ctaLabel: "Pricing", ctaHref: "/pricing" }] as unknown as StoredSection[];
    const some2 = wireButtons(linked, "all", "#popup:pp-abcd1234", free);
    expect(some2.wired.map((w) => w.sectionId)).toEqual(["a", "b"]);
    expect(some2.skipped).toEqual([{ sectionId: "c", path: "ctaHref", label: "Pricing" }]);
  });
});

describe("creating and placing forms, calendars and order forms in a funnel page", () => {
  it("a new form sends people to the next step, follows the steps when reordered, and two pop-ups live on one page", async () => {
    const { id: funnelId } = await as((tx) => instantiateFunnelTemplate(tx, scope(), { type: "lead_magnet", name: "Free guide" }));
    const steps = await t.admin.select({ id: funnelSteps.id, pageId: funnelSteps.pageId, slug: pages.slug }).from(funnelSteps).leftJoin(pages, eq(pages.id, funnelSteps.pageId)).where(eq(funnelSteps.funnelId, funnelId)).orderBy(asc(funnelSteps.position));
    const optIn = steps[0]!;
    const next = `https://crm.example.test/p/${subAccountId}/${steps[1]!.slug}`;

    const made = await as((tx) =>
      createFormForPage(tx, scope(), { name: "Guide sign-up", pageId: optIn.pageId!, fields: [{ kind: "full_name", required: true }, { kind: "email", required: true }, { kind: "phone", label: "WhatsApp", required: true }, { kind: "hidden", param: "utm_campaign" }] }),
    );
    expect(made.redirectUrl).toBe(next);
    expect(made.followsFunnel).toBe(true);
    expect(made.nextStep).toBeTruthy();
    const [f] = await t.admin.select({ assets: funnels.assets }).from(funnels).where(eq(funnels.id, funnelId));
    expect(f!.assets.formIds).toContain(made.form.id);
    expect(Object.values(f!.assets.forms ?? {})).toContain(made.form.id);

    // As a pop-up the page's buttons open: the template already has a main pop-up that its buttons open, so this one
    // gets its own id and "all" leaves those buttons alone; naming a button takes it over.
    const before = JSON.stringify((await as((tx) => getPage(tx, subAccountId, optIn.pageId!)))!.content.sections);
    const cta = await as((tx) => embedForm(tx, scope(), { pageId: optIn.pageId!, formId: made.form.id, mode: "cta", popup: { name: "Get the guide" } }));
    expect(cta.popup?.id).toMatch(/^pp-/);
    expect(cta.changed).toBe("created");
    expect(cta.updated).toBe(false);
    expect(cta.buttons).toEqual([]);
    expect(cta.skippedButtons.length).toBeGreaterThan(0);
    expect(cta.changes.join(" ")).toMatch(cta.skippedButtons.length === 1 ? /left 1 button that already goes somewhere else: .* \(name it in buttons to take it over\)/ : /buttons that already go somewhere else: .* \(name them in buttons/);
    let page = (await as((tx) => getPage(tx, subAccountId, optIn.pageId!)))!;
    expect(JSON.stringify(page.content.sections)).toBe(before);
    const first = cta.skippedButtons[0]!;
    const taken = await as((tx) => embedForm(tx, scope(), { pageId: optIn.pageId!, formId: made.form.id, mode: "cta", buttons: [{ sectionId: first.sectionId, path: first.path }] }));
    expect(taken).toMatchObject({ changed: "updated", updated: true, buttons: [first], skippedButtons: [] });
    expect(taken.changes).toContain("1 button opens it");
    expect(taken.popup?.id).toBe(cta.popup!.id);
    page = (await as((tx) => getPage(tx, subAccountId, optIn.pageId!)))!;
    const hrefs = JSON.stringify(page.content.sections);
    expect(hrefs).toContain(cta.popup!.href);
    // The same again changes nothing new (idempotent).
    const again = await as((tx) => embedForm(tx, scope(), { pageId: optIn.pageId!, formId: made.form.id, mode: "popup" }));
    expect(again.popup?.id).toBe(cta.popup!.id);
    expect(again.changed).toBe("updated");

    // A second, different pop-up on exit intent.
    const exitForm = await as((tx) => createFormForPage(tx, scope(), { name: "Exit offer", pageId: optIn.pageId!, fields: [{ kind: "email", required: true }], submitAction: { type: "message", message: "Check your inbox!" } }));
    expect(exitForm.redirectUrl).toBeNull();
    expect(exitForm.followsFunnel).toBe(false);
    await as((tx) => embedForm(tx, scope(), { pageId: optIn.pageId!, formId: exitForm.form.id, mode: "popup", popup: { name: "Exit", trigger: "exit", frequency: "week", size: "sm", position: "bottom_right" } }));
    const listed = await as((tx) => listPagePopups(tx, subAccountId, optIn.pageId!));
    expect(listed.map((p) => p.name)).toEqual(["Pop-up form", "Get the guide", "Exit"]);
    expect(listed[2]).toMatchObject({ trigger: "exit", frequency: "week", size: "sm", position: "bottom_right", href: expect.stringMatching(/^#popup:pp-/) });
    // A message pop-up can't use a form the page doesn't know; set_page_popups replaces the whole list.
    await expect(as((tx) => setPagePopups(tx, subAccountId, optIn.pageId!, [{ name: "Bad", formId: "11111111-2222-4333-8444-555555555555" }]))).rejects.toThrow(/no form/);
    // Leaving the main pop-up out keeps it; removeMain removes it.
    const kept = await as((tx) => setPagePopups(tx, subAccountId, optIn.pageId!, listed.filter((p) => p.id !== "main")));
    expect(kept.map((p) => p.id)).toEqual(["main", cta.popup!.id, listed[2]!.id]);
    page = (await as((tx) => getPage(tx, subAccountId, optIn.pageId!)))!;
    expect(page.content.popup).toMatchObject({ formId: listed[0]!.formId });
    const removed = await as((tx) => setPagePopups(tx, subAccountId, optIn.pageId!, listed.filter((p) => p.id !== "main"), { removeMain: true }));
    expect(removed.map((p) => p.id)).toEqual([cta.popup!.id, listed[2]!.id]);
    page = (await as((tx) => getPage(tx, subAccountId, optIn.pageId!)))!;
    expect(page.content.popup).toBeNull();

    // A new step right after the opt-in page becomes the form's next step; moving it away puts the old one back.
    const redirect = async () => ((await t.admin.select({ settings: forms.settings }).from(forms).where(eq(forms.id, made.form.id)))[0]!.settings as { redirectUrl: string | null }).redirectUrl;
    const added = await as((tx) => addFunnelStep(tx, scope(), funnelId, { kind: "page", name: "Survey", afterStepId: optIn.id }));
    const [survey] = await t.admin.select({ slug: pages.slug }).from(funnelSteps).innerJoin(pages, eq(pages.id, funnelSteps.pageId)).where(eq(funnelSteps.id, added.id));
    expect(await redirect()).toBe(`https://crm.example.test/p/${subAccountId}/${survey!.slug}`);
    await as((tx) => moveFunnelStep(tx, subAccountId, funnelId, added.id, steps.length));
    expect(await redirect()).toBe(next);
  });

  it("an inline form, a quick calendar and a ₹9 order form go on a page; outside a funnel a form shows its message", async () => {
    const content: PageContent = { theme: { primaryColor: "#123456", style: "light", font: "sans" }, seo: { title: "", description: "" }, sections: [{ id: "foot", type: "footer", heading: "X", body: "", links: [] } as unknown as StoredSection] };
    const page = await as((tx) => createPage(tx, scope(), { title: "Standalone", content }));
    const made = await as((tx) => createFormForPage(tx, scope(), { name: "Contact", pageId: page.id, fields: [{ kind: "email", required: true }] }));
    expect(made.redirectUrl).toBeNull();
    expect(made.note).toMatch(/isn't a funnel step/);
    const inline = await as((tx) => embedForm(tx, scope(), { pageId: page.id, formId: made.form.id, mode: "inline", heading: "Talk to us" }));
    const second = await as((tx) => embedForm(tx, scope(), { pageId: page.id, formId: made.form.id, mode: "inline" }));
    expect(second.sectionId).toBe(inline.sectionId);

    const cal = await as((tx) => createCalendarQuick(tx, scope(), { name: "Discovery call 30 min", durationMinutes: 30, confirmationMessage: "See you then!" }));
    expect(cal.created).toBe(true);
    const again = await as((tx) => createCalendarQuick(tx, scope(), { name: "discovery call 30 min", durationMinutes: 30 }));
    expect(again).toMatchObject({ calendarId: cal.calendarId, created: false });
    expect(await as((tx) => getCalendar(tx, subAccountId, cal.calendarId))).toMatchObject({ durationMinutes: 30, slotIntervalMinutes: 30, confirmationMessage: "See you then!" });
    const booking = await as((tx) => embedCalendar(tx, scope(), { pageId: page.id, calendarId: cal.calendarId }));
    expect(booking.added).toBe(true);

    const order = await as((tx) => embedOrderForm(tx, scope(), { pageId: page.id, product: { name: "Test ₹9", price: 9 } }));
    expect(order).toMatchObject({ productCreated: true, price: 9, currency: "INR", added: true });
    await expect(as((tx) => embedOrderForm(tx, scope(), { pageId: page.id }))).rejects.toThrow(/productId/);

    const saved = (await as((tx) => getPage(tx, subAccountId, page.id)))!;
    // Each new section goes above the footer, in the order added.
    expect(saved.content.sections.map((s) => s.type)).toEqual(["form", "booking", "checkout", "footer"]);
    expect(saved.content.sections[0]).toMatchObject({ formId: made.form.id, heading: "Talk to us" });
    expect(saved.content.sections[1]).toMatchObject({ calendarId: cal.calendarId });
    expect(saved.content.sections[2]).toMatchObject({ productId: order.productId });
    expect((await as((tx) => getForm(tx, subAccountId, made.form.id)))?.name).toBe("Contact");

    // delete_product: not while another product offers it, not once bought; a test product nobody bought goes.
    const main = await as((tx) => embedOrderForm(tx, scope(), { pageId: page.id, product: { name: "Main ₹99", price: 99 } }));
    await as((tx) => setOrderBump(tx, subAccountId, main.productId, { bumpProductId: order.productId, headline: "Add it", description: null }));
    await expect(as((tx) => deleteProduct(tx, subAccountId, order.productId))).rejects.toThrow(/order bump, upsell or downsell of "Main ₹99"/);
    await t.admin.execute(sql`insert into orders (id, agency_id, sub_account_id, product_id, product_name, amount, currency, provider, provider_ref, status) values (gen_random_uuid(), ${agencyId}, ${subAccountId}, ${main.productId}, 'Main', 9900, 'INR', 'razorpay', 'order_test1', 'paid')`);
    await expect(as((tx) => deleteProduct(tx, subAccountId, main.productId))).rejects.toThrow(/has been bought/);
    await t.admin.execute(sql`update products set bump_product_id = null where id = ${main.productId}`);
    expect(await as((tx) => deleteProduct(tx, subAccountId, order.productId))).toEqual({ id: order.productId, name: "Test ₹9" });
    await expect(as((tx) => deleteProduct(tx, subAccountId, order.productId))).rejects.toThrow(/not found/);
  });

  it("on a v2 page (page tree) fills the form block inside a column and adds a calendar block", async () => {
    const page = await as((tx) => createPage(tx, scope(), { title: "Tree page", content: { ...emptyPage(), sections: [{ ...blankSection("hero"), id: "hero1" } as StoredSection] } }));
    await as((tx) =>
      changePageTree(tx, subAccountId, page.id, (r) => {
        const section = createFromCatalog("section");
        const next = insertNode(r, { parentId: null, node: section }).root;
        return insertNode(next, { parentId: section.children![0]!.children![0]!.id, node: { id: "form9", type: "form", props: { heading: null, subheading: null, formId: null } } }).root;
      }),
    );
    const made = await as((tx) => createFormForPage(tx, scope(), { name: "Tree form", pageId: page.id, fields: [{ kind: "email", required: true }] }));
    await as((tx) => embedForm(tx, scope(), { pageId: page.id, formId: made.form.id, mode: "inline", sectionId: "form9" }));
    const cal = await as((tx) => createCalendarQuick(tx, scope(), { name: "Tree call", durationMinutes: 30 }));
    await as((tx) => embedCalendar(tx, scope(), { pageId: page.id, calendarId: cal.calendarId }));
    const tree = await as((tx) => getPageTree(tx, subAccountId, page.id));
    expect(tree!.content.version).toBe(2);
    expect(findNode(tree!.content.root, "form9")!.props.formId).toBe(made.form.id);
    // The native section (with the form inside its column) stays; the booking block comes after it.
    expect(tree!.content.root.map((n) => n.type)).toEqual(["hero", "section", "booking"]);
    expect(tree!.content.root[2]!.props.calendarId).toBe(cal.calendarId);
  });

  it("on a v2 page wires a button element (and with 'all' every button) to a new pop-up", async () => {
    const page = await as((tx) => createPage(tx, scope(), { title: "Tree buttons", content: { ...emptyPage(), sections: [{ ...blankSection("cta"), id: "cta1" } as StoredSection] } }));
    await as((tx) =>
      changePageTree(tx, subAccountId, page.id, (r) => {
        const section = createFromCatalog("section");
        const next = insertNode(r, { parentId: null, node: section }).root;
        return insertNode(next, { parentId: section.children![0]!.children![0]!.id, node: { ...createFromCatalog("button"), id: "btn1" } }).root;
      }),
    );
    const made = await as((tx) => createFormForPage(tx, scope(), { name: "Tree pop-up", pageId: page.id, fields: [{ kind: "email", required: true }] }));
    const one = await as((tx) => embedForm(tx, scope(), { pageId: page.id, formId: made.form.id, mode: "cta", buttons: [{ sectionId: "btn1", path: "href" }] }));
    expect(one.buttons).toEqual([{ sectionId: "btn1", path: "href", label: "Get started" }]);
    let tree = await as((tx) => getPageTree(tx, subAccountId, page.id));
    expect(findNode(tree!.content.root, "btn1")!.props.href).toBe(one.popup!.href);
    expect(findNode(tree!.content.root, "cta1")!.props.ctaHref).not.toBe(one.popup!.href);

    const other = await as((tx) => createFormForPage(tx, scope(), { name: "Tree pop-up 2", pageId: page.id, fields: [{ kind: "email", required: true }] }));
    // "all" takes the free buttons only: btn1 already opens the first pop-up, cta1 goes to "#contact".
    await as((tx) =>
      changePageTree(tx, subAccountId, page.id, (r) => {
        const section = createFromCatalog("section");
        const next = insertNode(r, { parentId: null, node: section }).root;
        return insertNode(next, { parentId: section.children![0]!.children![0]!.id, node: { ...createFromCatalog("button"), id: "btn2", props: { ...createFromCatalog("button").props, href: "" } } }).root;
      }),
    );
    const all = await as((tx) => embedForm(tx, scope(), { pageId: page.id, formId: other.form.id, mode: "cta", buttons: "all" }));
    expect(all.buttons.map((b) => b.sectionId)).toEqual(["btn2"]);
    expect(all.skippedButtons.map((b) => b.sectionId).sort()).toEqual(["btn1", "cta1"]);
    expect(all.changes).toEqual(expect.arrayContaining(["1 button opens it", expect.stringMatching(/^left 2 buttons that already go somewhere else: .* \(name them in buttons to take them over\)$/)]));
    tree = await as((tx) => getPageTree(tx, subAccountId, page.id));
    expect(findNode(tree!.content.root, "btn1")!.props.href).toBe(one.popup!.href);
    expect(findNode(tree!.content.root, "btn2")!.props.href).toBe(all.popup!.href);
    expect(findNode(tree!.content.root, "cta1")!.props.ctaHref).toBe("#contact");
  });

  it("lists each button's When clicked and sets it: pop-up, scroll, funnel step, link or nothing", async () => {
    const { id: funnelId } = await as((tx) => instantiateFunnelTemplate(tx, scope(), { type: "lead_magnet", name: "Buttons funnel" }));
    const steps = await t.admin.select({ pageId: funnelSteps.pageId, name: funnelSteps.name, slug: pages.slug }).from(funnelSteps).leftJoin(pages, eq(pages.id, funnelSteps.pageId)).where(eq(funnelSteps.funnelId, funnelId)).orderBy(asc(funnelSteps.position));
    const pageId = steps[0]!.pageId!;
    await as((tx) =>
      changePageTree(tx, subAccountId, pageId, (r) => {
        const section = createFromCatalog("section");
        const next = insertNode(r, { parentId: null, node: section }).root;
        return insertNode(next, { parentId: section.children![0]!.children![0]!.id, node: { ...createFromCatalog("button"), id: "go1" } }).root;
      }),
    );
    const listed = await as((tx) => listPageButtons(tx, subAccountId, pageId));
    expect(listed.find((b) => b.sectionId === "go1")).toMatchObject({ path: "href", where: "button element", href: "#popup", action: { type: "popup", popupId: "main", onPage: true } });
    const sectionButton = listed.find((b) => b.where !== "button element" && !b.where.startsWith("header"))!;
    expect(sectionButton).toBeTruthy();
    const set = (action: Parameters<typeof setButtonAction>[2]["action"], buttons: { sectionId: string; path?: string }[] = [{ sectionId: "go1" }]) => as((tx) => setButtonAction(tx, subAccountId, { pageId, buttons, action }));
    const target = (sectionId: string) => as((tx) => listPageButtons(tx, subAccountId, pageId)).then((l) => l.find((b) => b.sectionId === sectionId)!);

    // Scroll: only to a section the page has.
    const types = (await as((tx) => getPage(tx, subAccountId, pageId)))!.content.sections.map((s) => s.type);
    await expect(set({ type: "scroll", to: "pricing" })).rejects.toThrow(/no pricing section on this page to scroll to/);
    const scroll = await set({ type: "scroll", to: `#${types[0]}` });
    expect(scroll).toMatchObject({ href: `#${types[0]}`, action: { type: "scroll", to: types[0] }, buttons: [{ sectionId: "go1", path: "href" }] });
    expect((await target("go1")).action).toEqual({ type: "scroll", to: types[0] });

    // A funnel step: by name, page id or "next"; never the page itself.
    const nextUrl = `https://crm.example.test/p/${subAccountId}/${steps[1]!.slug}`;
    expect(await set({ type: "step", step: "next" })).toMatchObject({ href: nextUrl, action: { type: "step", stepName: steps[1]!.name } });
    expect((await set({ type: "step", step: steps[1]!.name.toUpperCase() })).href).toBe(nextUrl);
    expect((await set({ type: "step", step: steps[1]!.pageId! })).href).toBe(nextUrl);
    await expect(set({ type: "step", step: steps[0]!.name })).rejects.toThrow(/this page itself/);
    await expect(set({ type: "step", step: "Nope" })).rejects.toThrow(/no page step "Nope"/);
    expect((await target("go1")).action).toMatchObject({ type: "step", stepName: steps[1]!.name });

    // A pop-up the page has (the main one by default), a link, or nothing; a section's button by its path.
    await expect(set({ type: "popup", popupId: "pp-nope" })).rejects.toThrow(/no pop-up "pp-nope"/);
    expect((await set({ type: "popup" }, [{ sectionId: sectionButton.sectionId, path: sectionButton.path }])).href).toBe("#popup");
    await expect(set({ type: "link", url: "javascript:alert(1)" })).rejects.toThrow(/full https/);
    expect((await set({ type: "link", url: "https://example.com/x" })).action).toEqual({ type: "link", url: "https://example.com/x" });
    expect((await set({ type: "none" })).action).toEqual({ type: "none" });
    expect((await target("go1")).href).toBe("");
    expect((await target(sectionButton.sectionId)).action).toMatchObject({ type: "popup", popupId: "main" });
    await expect(set({ type: "none" }, [{ sectionId: "missing" }])).rejects.toThrow(/no section with the id "missing"/);

    // Outside a funnel there are no steps.
    const loose = await as((tx) => createPage(tx, scope(), { title: "Loose", content: { ...emptyPage(), sections: [{ ...blankSection("cta"), id: "c1" } as StoredSection] } }));
    await expect(as((tx) => setButtonAction(tx, subAccountId, { pageId: loose.id, buttons: [{ sectionId: "c1" }], action: { type: "step", step: "next" } }))).rejects.toThrow(/isn't a step of a funnel/);
    expect((await as((tx) => setButtonAction(tx, subAccountId, { pageId: loose.id, buttons: [{ sectionId: "c1" }], action: { type: "scroll", to: "contact" } }))).href).toBe("#contact");
  });

  it("a Book a call pop-up shows a calendar, and the page's free buttons can open it", async () => {
    const page = await as((tx) =>
      createPage(tx, scope(), { title: "Call page", content: { ...emptyPage(), sections: [{ ...blankSection("cta"), id: "c1", ctaHref: "" } as StoredSection, { ...blankSection("cta"), id: "c2", ctaHref: "https://example.com" } as StoredSection] } }),
    );
    const cal = await as((tx) => createCalendarQuick(tx, scope(), { name: "Strategy call", durationMinutes: 45 }));
    const made = await as((tx) => embedCalendar(tx, scope(), { pageId: page.id, calendarId: cal.calendarId, mode: "cta" }));
    expect(made).toMatchObject({ mode: "cta", added: true, sectionId: null, buttons: [{ sectionId: "c1", path: "ctaHref" }], skippedButtons: [{ sectionId: "c2" }] });
    expect(made.popup).toMatchObject({ id: expect.stringMatching(/^pp-/), name: "Strategy call", heading: null, formId: null, calendarId: cal.calendarId, size: "lg", href: expect.stringMatching(/^#popup:pp-/) });
    let saved = (await as((tx) => getPage(tx, subAccountId, page.id)))!;
    expect(saved.content.sections.find((s) => s.id === "c1")).toMatchObject({ ctaHref: made.popup!.href });
    expect(saved.content.sections.find((s) => s.id === "c2")).toMatchObject({ ctaHref: "https://example.com" });
    expect(saved.content.sections.some((s) => s.type === "booking")).toBe(false);
    expect(popupCalendarIds(saved.content)).toEqual([cal.calendarId]);
    // Again: the same pop-up is updated, not added twice.
    const again = await as((tx) => embedCalendar(tx, scope(), { pageId: page.id, calendarId: cal.calendarId, mode: "popup", heading: "Pick a time" }));
    expect(again).toMatchObject({ added: false, popup: { id: made.popup!.id, heading: "Pick a time" } });
    expect(await as((tx) => listPagePopups(tx, subAccountId, page.id))).toMatchObject([{ kind: "calendar", opens: true }]);
    const buttons = await as((tx) => listPageButtons(tx, subAccountId, page.id));
    expect(buttons.find((b) => b.sectionId === "c1")?.action).toMatchObject({ type: "popup", popupKind: "calendar", onPage: true });

    // Checks: a form or a calendar, not both; only the account's own calendars.
    expect(() => pagePopupsSchema.parse([{ id: "pp-abcd", name: "Both", formId: FORM_ID, calendarId: cal.calendarId }])).toThrow(/not more/);
    expect(() => pagePopupsSchema.parse([{ id: "pp-abcd", name: "None", formId: null }])).toThrow(/a form, a calendar or an order form/);
    await expect(as((tx) => setPagePopups(tx, subAccountId, page.id, [{ name: "Other", formId: null, calendarId: FORM_ID }]))).rejects.toThrow(/no calendar with that id/);
    const kept = await as((tx) => setPagePopups(tx, subAccountId, page.id, [{ id: made.popup!.id, name: "Call", formId: null, calendarId: cal.calendarId }]));
    expect(kept).toMatchObject([{ id: made.popup!.id, calendarId: cal.calendarId }]);
    saved = (await as((tx) => getPage(tx, subAccountId, page.id)))!;
    expect(pagePopups(saved.content)[0]).toMatchObject({ name: "Call", calendarId: cal.calendarId });
  });

  it("a Buy now pop-up shows a product's order form, and the page's free buttons can open it", async () => {
    const page = await as((tx) =>
      createPage(tx, scope(), { title: "Buy page", content: { ...emptyPage(), sections: [{ ...blankSection("cta"), id: "b1", ctaHref: "" } as StoredSection, { ...blankSection("cta"), id: "b2", ctaHref: "#form" } as StoredSection] } }),
    );
    const made = await as((tx) => embedOrderForm(tx, scope(), { pageId: page.id, product: { name: "Masterclass", price: 699 }, mode: "cta" }));
    expect(made).toMatchObject({ mode: "cta", productCreated: true, added: true, sectionId: null, buttons: [{ sectionId: "b1", path: "ctaHref" }], skippedButtons: [{ sectionId: "b2" }] });
    expect(made.popup).toMatchObject({ id: expect.stringMatching(/^pp-/), name: "Masterclass", formId: null, calendarId: null, productId: made.productId, href: expect.stringMatching(/^#popup:pp-/) });
    let saved = (await as((tx) => getPage(tx, subAccountId, page.id)))!;
    expect(saved.content.sections.find((s) => s.id === "b1")).toMatchObject({ ctaHref: made.popup!.href });
    expect(saved.content.sections.some((s) => s.type === "checkout")).toBe(false);
    expect(popupProductIds(saved.content)).toEqual([made.productId]);
    // Again with the same product: that pop-up is updated, not added twice.
    const again = await as((tx) => embedOrderForm(tx, scope(), { pageId: page.id, productId: made.productId, mode: "popup", heading: "Join today" }));
    expect(again).toMatchObject({ added: false, productCreated: false, popup: { id: made.popup!.id, heading: "Join today" } });
    expect((await as((tx) => listPagePopups(tx, subAccountId, page.id))).length).toBe(1);
    // The main pop-up shows a form: an order form goes in another one.
    await expect(as((tx) => embedOrderForm(tx, scope(), { pageId: page.id, productId: made.productId, mode: "popup", popupId: "main" }))).rejects.toThrow(/no pop-up with that id|main pop-up/);

    // Checks: one of form, calendar or order form; only the account's own products.
    expect(() => pagePopupsSchema.parse([{ id: "pp-abcd", name: "Both", formId: FORM_ID, productId: made.productId }])).toThrow(/not more/);
    await expect(as((tx) => setPagePopups(tx, subAccountId, page.id, [{ name: "Other", formId: null, productId: FORM_ID }]))).rejects.toThrow(/no product with that id/);
    await as((tx) => setPagePopups(tx, subAccountId, page.id, [{ id: made.popup!.id, name: "Buy", formId: null, productId: made.productId }]));
    saved = (await as((tx) => getPage(tx, subAccountId, page.id)))!;
    expect(pagePopups(saved.content)[0]).toMatchObject({ name: "Buy", productId: made.productId });
    // list_page_popups says what it shows, and that it won't open once the product is archived.
    expect(await as((tx) => listPagePopups(tx, subAccountId, page.id))).toMatchObject([{ kind: "order_form", opens: true }]);
    await t.admin.execute(sql`update products set status = 'archived' where id = ${made.productId}`);
    expect(await as((tx) => listPagePopups(tx, subAccountId, page.id))).toMatchObject([{ kind: "order_form", opens: false, problem: expect.stringMatching(/archived/) }]);
    await t.admin.execute(sql`update products set status = 'active' where id = ${made.productId}`);
    // Its checkout is rendered by the app on the server: the published page isn't a light one.
    await as((tx) => publishPage(tx, subAccountId, page.id));
    expect(await withAnon(t.admin, (tx) => publishedPageLight(tx, subAccountId, saved.slug))).toBe(false);
    await as((tx) => setPagePopups(tx, subAccountId, page.id, []));
    await as((tx) => publishPage(tx, subAccountId, page.id));
    expect(await withAnon(t.admin, (tx) => publishedPageLight(tx, subAccountId, saved.slug))).toBe(true);
  });

  it("cta with every button leaves a hero button that opens a different pop-up", async () => {
    const content: PageContent = {
      theme: { primaryColor: "#123456", style: "light", font: "sans" },
      seo: { title: "", description: "" },
      sections: [
        { ...blankSection("hero"), id: "hero", ctaLabel: "Book a call", ctaHref: "#popup:pp-call1234" },
        { ...blankSection("cta"), id: "cta", ctaLabel: "Get the guide", ctaHref: "" },
      ] as unknown as StoredSection[],
    };
    const page = await as((tx) => createPage(tx, scope(), { title: "Two offers", content }));
    const call = await as((tx) => createFormForPage(tx, scope(), { name: "Call form", pageId: page.id, fields: [{ kind: "email", required: true }] }));
    await as((tx) => setPagePopups(tx, subAccountId, page.id, [{ id: "pp-call1234", name: "Call", formId: call.form.id }]));
    const guide = await as((tx) => createFormForPage(tx, scope(), { name: "Guide form", pageId: page.id, fields: [{ kind: "email", required: true }] }));
    const r = await as((tx) => embedForm(tx, scope(), { pageId: page.id, formId: guide.form.id, mode: "cta" }));
    expect(r.buttons.map((b) => b.sectionId)).toEqual(["cta"]);
    expect(r.skippedButtons).toEqual([{ sectionId: "hero", path: "ctaHref", label: "Book a call" }]);
    const saved = (await as((tx) => getPage(tx, subAccountId, page.id)))!;
    expect(saved.content.sections.find((s) => s.id === "hero")).toMatchObject({ ctaHref: "#popup:pp-call1234" });
    expect(saved.content.sections.find((s) => s.id === "cta")).toMatchObject({ ctaHref: r.popup!.href });
    // Named, it's taken over.
    const named = await as((tx) => embedForm(tx, scope(), { pageId: page.id, formId: guide.form.id, mode: "cta", buttons: [{ sectionId: "hero" }] }));
    expect(named).toMatchObject({ changed: "updated", updated: true, buttons: [{ sectionId: "hero", path: "ctaHref" }] });
  });

  it("counts each pop-up form's openings, people and submissions in one go", async () => {
    const a = await as((tx) => createForm(tx, scope(), "Exit pop-up"));
    const b = await as((tx) => createForm(tx, scope(), "Quiet pop-up"));
    const v = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    await t.admin.execute(sql`insert into form_visits (agency_id, sub_account_id, form_id, visitor_id, day, views)
      values (${agencyId}, ${subAccountId}, ${a}, ${v(1)}, current_date, 3), (${agencyId}, ${subAccountId}, ${a}, ${v(2)}, current_date, 1),
             (${agencyId}, ${subAccountId}, ${a}, ${v(3)}, current_date - 60, 5)`);
    await t.admin.execute(sql`insert into form_submissions (agency_id, sub_account_id, form_id, answers) values (${agencyId}, ${subAccountId}, ${a}, '[]')`);
    const n = await as((tx) => popupFormNumbers(tx, subAccountId, [a, b, a, "not-a-form"], 30));
    expect(n).toEqual({ [a]: { views: 4, visitors: 2, submissions: 1 }, [b]: { views: 0, visitors: 0, submissions: 0 } });
    expect((await as((tx) => popupFormNumbers(tx, subAccountId, [a], 90)))[a]).toEqual({ views: 9, visitors: 3, submissions: 1 });
    expect(await as((tx) => popupFormNumbers(tx, subAccountId, []))).toEqual({});
  });
});
