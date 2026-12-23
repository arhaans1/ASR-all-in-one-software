import { domains, forms, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addDomain,
  buttonBackground,
  cleanPageTokens,
  createAgency,
  createHtmlPage,
  createSubAccount,
  formButtonStyle,
  formThemeCss,
  formThemeForPage,
  getForm,
  getFunnel,
  getFunnelLook,
  getPage,
  listDomainPageChoices,
  publishPage,
  instantiateFunnelTemplate,
  pageFormIds,
  pageTokenVars,
  paidVslOverview,
  replaceFunnelStepPage,
  resolveFormTheme,
  setFunnelLook,
  updatePaidVsl,
} from "../src";

process.env.APP_URL = "https://crm.example.test";

describe("page tokens (browser helpers)", () => {
  it("keeps only valid colours and radii, and builds CSS variables", () => {
    expect(cleanPageTokens({ background: "#FFFFFF", text: "red", radius: 99, buttonRadius: 12.4, x: "#000000" })).toEqual({ background: "#ffffff", radius: 40, buttonRadius: 12 });
    expect(cleanPageTokens({ text: "javascript:1" })).toBeNull();
    expect(pageTokenVars("#2f8f12", null)).toEqual({});
    expect(pageTokenVars("#2f8f12", { accent2: "#7fd608", buttonText: "#ffffff", buttonRadius: 40, radius: 18, heading: "#0c1118" })).toEqual({
      "--btn-bg": "linear-gradient(120deg, #2f8f12, #7fd608)",
      "--btn-text": "#ffffff",
      "--on-p": "#ffffff",
      "--btn-r": "9999px",
      "--card-r": "18px",
      "--page-heading": "#0c1118",
    });
    expect(buttonBackground("#2f8f12", {})).toBe("#2f8f12");
  });

  it("form themes take a gradient button and a heading font", () => {
    const r = resolveFormTheme({ preset: "light", matchPage: false, buttonBg: "#2f8f12", buttonGradient: "#1f6d0a", headingFont: "Fraunces", radius: 12 }, "#4f46e5");
    expect(formButtonStyle(r)).toMatchObject({ backgroundColor: "#2f8f12", backgroundImage: "linear-gradient(120deg, #2f8f12, #1f6d0a)", borderRadius: "12px" });
    expect(formThemeCss("11111111-1111-4111-8111-111111111111", r)).toContain('font-family:"Fraunces", serif');
    // "Match page" takes the page's gradient and heading font; a form's own button colour drops the page's gradient.
    const matched = resolveFormTheme({ preset: "light", matchPage: true }, "#4f46e5", { buttonBg: "#2f8f12", buttonGradient: "#7fd608", headingFont: "Fraunces" });
    expect(matched).toMatchObject({ buttonBg: "#2f8f12", buttonGradient: "#7fd608", headingFont: "Fraunces" });
    expect(resolveFormTheme({ preset: "light", matchPage: true, buttonBg: "#000000" }, "#4f46e5", { buttonGradient: "#7fd608" }).buttonGradient).toBeNull();
  });

  it("finds the forms a page shows, section pages and HTML pages", () => {
    const id = "aaaaaaaa-1111-4111-8111-111111111111";
    expect(pageFormIds({ popup: { formId: id } })).toEqual([id]);
    expect(pageFormIds({ html: `<a data-asr-popup="${id.toUpperCase()}">Go</a><a href="#popup:${id}">x</a>` })).toEqual([id]);
    expect(pageFormIds({ html: "<a data-asr-popup='#mine'>x</a>" })).toEqual([]);
  });
});

describe("funnel theme and own pages on steps", () => {
  let t: TestDb;
  let owner: string;
  let member: string;
  let agencyId: string;
  let subAccountId: string;
  let funnelId: string;
  const as = <T>(fn: (tx: UserTx) => Promise<T>, sub = owner) => withUser(t.admin, { sub }, fn);
  const scope = () => ({ agencyId, subAccountId, userId: owner });

  beforeAll(async () => {
    t = await createTestDb();
    owner = await t.createUser("owner@example.com");
    member = await t.createUser("member@example.com");
    agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
    subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Get Paid Clients" }));
    funnelId = (await as((tx) => instantiateFunnelTemplate(tx, scope(), { type: "paid_vsl_call", name: "Strategy Call", settings: { price: "₹99", videoUrl: "https://youtu.be/dQw4w9WgXcQ" } }))).id;
    await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: member, role: "user", modules: ["funnels"] });
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  it("sets tokens on every section page and gives the funnel's forms the same look", async () => {
    const res = await as((tx) =>
      setFunnelLook(tx, subAccountId, funnelId, {
        primaryColor: "#2F8F12",
        headingFont: "Fraunces",
        bodyFont: "DM Sans",
        tokens: { background: "#FFFFFF", surface: "#f6faf3", text: "#1c232b", heading: "#0c1118", border: "#d9dde1", accent2: "#1f6d0a", buttonText: "#ffffff", radius: 18, buttonRadius: 12 },
      }),
    );
    expect(res.updated).toBeGreaterThanOrEqual(3);
    expect(res.forms).toBeGreaterThanOrEqual(1);
    const look = await as((tx) => getFunnelLook(tx, subAccountId, funnelId));
    expect(look.theme).toMatchObject({ primaryColor: "#2f8f12", headingFont: "Fraunces", bodyFont: "DM Sans", tokens: { background: "#ffffff", heading: "#0c1118", accent2: "#1f6d0a", radius: 18 } });
    expect(look.forms).toBe(res.forms);

    const f = (await as((tx) => getFunnel(tx, subAccountId, funnelId)))!;
    const regId = f.assets.forms!.registration!;
    const form = (await as((tx) => getForm(tx, subAccountId, regId)))!;
    expect(form.settings.theme).toMatchObject({ preset: "light", matchPage: false, background: "#f6faf3", text: "#1c232b", inputBorder: "#d9dde1", buttonBg: "#2f8f12", buttonGradient: "#1f6d0a", buttonText: "#ffffff", font: "DM Sans", headingFont: "Fraunces", radius: 12 });

    // A token set to null is cleared, the rest kept; forms: false leaves the forms alone.
    await t.admin.update(forms).set({ settings: { ...form.settings, theme: { preset: "light", matchPage: false } } }).where(eq(forms.id, regId));
    const res2 = await as((tx) => setFunnelLook(tx, subAccountId, funnelId, { tokens: { accent2: null }, forms: false }));
    expect(res2.forms).toBe(0);
    const after = await as((tx) => getFunnelLook(tx, subAccountId, funnelId));
    expect(after.theme?.tokens).not.toHaveProperty("accent2");
    expect(after.theme?.tokens).toMatchObject({ heading: "#0c1118" });
    expect((await as((tx) => getForm(tx, subAccountId, regId)))!.settings.theme).toEqual({ preset: "light", matchPage: false });

    // A dark surface makes the forms dark.
    expect(formThemeForPage({ primaryColor: "#2f8f12", style: "light", font: "sans", tokens: { surface: "#0c1118" } })).toMatchObject({ preset: "dark", background: "#0c1118", buttonGradient: null });
    // Bad values are refused.
    await expect(as((tx) => setFunnelLook(tx, subAccountId, funnelId, { tokens: { background: "white" } }))).rejects.toThrow();
    await expect(as((tx) => setFunnelLook(tx, subAccountId, funnelId, { tokens: { radius: 80 } }))).rejects.toThrow();

    // tokens: null clears them all.
    await as((tx) => setFunnelLook(tx, subAccountId, funnelId, { tokens: null, forms: false }));
    expect((await as((tx) => getFunnelLook(tx, subAccountId, funnelId))).theme).not.toHaveProperty("tokens");
  });

  it("puts an HTML page on the landing step: same address, domain home page, form hand-off, overview", async () => {
    const before = (await as((tx) => getFunnel(tx, subAccountId, funnelId)))!;
    const landing = before.steps.find((s) => s.key === "sales")!;
    const oldPageId = landing.pageId!;
    const oldSlug = landing.slug!;
    const regId = before.assets.forms!.registration!;
    await as((tx) => addDomain(tx, { agencyId, subAccountId }, "lp.example.in", oldPageId));
    await as((tx) => addDomain(tx, { agencyId, subAccountId }, "other.example.in", before.steps.find((s) => s.key === "watch")!.pageId!));
    const html = await as((tx) =>
      createHtmlPage(tx, scope(), { title: "GPC design", slug: "gpc-source", html: `<!doctype html><title>GPC</title><a class="btn" data-asr-popup="${regId}">Watch for ₹99</a>` }),
    );

    // Only page steps, not the same page, not another funnel's step.
    const checkout = before.steps.find((s) => s.kind === "checkout")!;
    await expect(as((tx) => replaceFunnelStepPage(tx, subAccountId, funnelId, checkout.id, html.id))).rejects.toThrow("Only page steps");
    await expect(as((tx) => replaceFunnelStepPage(tx, subAccountId, funnelId, landing.id, oldPageId))).rejects.toThrow("already this step's page");
    const watchPage = before.steps.find((s) => s.key === "watch")!.pageId!;
    await expect(as((tx) => replaceFunnelStepPage(tx, subAccountId, funnelId, landing.id, watchPage))).rejects.toThrow("already a step");

    const out = (await as((tx) => replaceFunnelStepPage(tx, subAccountId, funnelId, landing.id, html.id)))!;
    expect(out).toMatchObject({ pageId: html.id, slug: oldSlug, previousPageId: oldPageId, previousSlug: `${oldSlug}-old`, forms: [{ formId: regId, shownOnNewPage: true }] });
    const after = (await as((tx) => getFunnel(tx, subAccountId, funnelId)))!;
    const step = after.steps.find((s) => s.id === landing.id)!;
    expect(step).toMatchObject({ key: "sales", pageId: html.id, slug: oldSlug });
    expect((await as((tx) => getPage(tx, subAccountId, oldPageId)))!.slug).toBe(`${oldSlug}-old`);
    const [d] = await t.admin.select({ home: domains.homePageId }).from(domains).where(eq(domains.hostname, "lp.example.in"));
    expect(d!.home).toBe(html.id);

    // The pop-up form on the HTML page still hands off to the checkout (the step after the landing page).
    const form = (await as((tx) => getForm(tx, subAccountId, regId)))!;
    expect(form.settings.redirectUrl).toMatch(/\/pay\//);

    // The Paid VSL overview reads it as an HTML landing page with its pop-up wired; hero edits are refused.
    const ov = await as((tx) => paidVslOverview(tx, subAccountId, funnelId));
    expect(ov.landing).toMatchObject({ pageId: html.id, kind: "html", hero: null, popup: { formId: regId, wired: true } });
    await expect(as((tx) => updatePaidVsl(tx, scope(), funnelId, { landing: { heading: "New" } }))).rejects.toThrow("website (HTML) page");

    // keepAddress: false keeps the new page's own address.
    const html2 = await as((tx) => createHtmlPage(tx, scope(), { title: "Other", slug: "gpc-other", html: "<!doctype html><title>2</title>" }));
    const out2 = (await as((tx) => replaceFunnelStepPage(tx, subAccountId, funnelId, landing.id, html2.id, { keepAddress: false })))!;
    expect(out2).toMatchObject({ slug: "gpc-other", previousSlug: oldSlug, forms: [{ formId: regId, shownOnNewPage: false }] });
    // The domain follows the swap all the same; another domain's home page stays.
    const homes = async () => Object.fromEntries((await t.admin.select({ hostname: domains.hostname, home: domains.homePageId }).from(domains)).map((x) => [x.hostname, x.home]));
    expect(await homes()).toMatchObject({ "lp.example.in": html2.id, "other.example.in": watchPage });

    // The Domains page's dropdown: published first, with addresses, unpublished and unused pages marked.
    await as((tx) => publishPage(tx, subAccountId, html2.id));
    const choices = await as((tx) => listDomainPageChoices(tx, subAccountId));
    expect(choices[0]).toMatchObject({ id: html2.id, label: "Other (/gpc-other)", published: true, used: true });
    expect(choices.find((c) => c.id === html.id)!.label).toBe(`GPC design (/${oldSlug} · not published · unused)`);
    expect(choices.find((c) => c.id === watchPage)).toMatchObject({ published: false, used: true });
  });

  it("only admins can swap a step's page; the look follows page editing", async () => {
    const f = (await as((tx) => getFunnel(tx, subAccountId, funnelId)))!;
    const landing = f.steps.find((s) => s.key === "sales")!;
    const html = await as((tx) => createHtmlPage(tx, scope(), { title: "Third", slug: "gpc-third", html: "<!doctype html><title>3</title>" }));
    await expect(as((tx) => replaceFunnelStepPage(tx, subAccountId, funnelId, landing.id, html.id), member)).rejects.toThrow("Only admins");
    // The look is written through RLS like any page edit, so a member with the funnels module may set it.
    await expect(as((tx) => setFunnelLook(tx, subAccountId, funnelId, { tokens: { text: "#000000" } }), member)).resolves.toMatchObject({ updated: 3 });
    // Someone outside the account can't.
    const outsider = await t.createUser("outsider@example.com");
    await expect(as((tx) => setFunnelLook(tx, subAccountId, funnelId, { tokens: { text: "#111111" } }), outsider)).rejects.toThrow();
  });
});
