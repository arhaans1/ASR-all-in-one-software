import { forms, funnelSteps, withAnon, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addFunnelStep,
  createHtmlPage,
  createAgency,
  createSubAccount,
  funnelStepReferences,
  funnelStepUrlSchema,
  getFunnel,
  getPublishedPage,
  instantiateFunnelTemplate,
  moveFunnelStep,
  pageSlugRedirect,
  publishFunnel,
  publishFunnelStepPage,
  publishPage,
  removeFunnelStep,
  renameFunnelStep,
  saveFunnelSettings,
  setFunnelStepPath,
  setFunnelStepUrl,
  syncPageFunnels,
  ymdInZone,
  zonedTimeToUtc,
} from "../src";

process.env.APP_URL = "https://crm.example.test";

let t: TestDb;
let owner: string;
let outsider: string;
let agencyId: string;
let subAccountId: string;
let funnelId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>, sub = owner) => withUser(t.admin, { sub }, fn);
const anon = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const ORIGIN = "https://crm.example.test";
const page = (slug: string) => `${ORIGIN}/p/${subAccountId}/${slug}`;
const funnel = async () => (await as((tx) => getFunnel(tx, subAccountId, funnelId)))!;
const step = async (key: string) => (await funnel()).steps.find((s) => s.key === key)!;
const redirectOf = async () => {
  const f = await funnel();
  const [row] = await t.admin.select({ settings: forms.settings }).from(forms).where(eq(forms.id, f.forms[0]!.id));
  return (row!.settings as { redirectUrl: string | null }).redirectUrl;
};
const eventIn5Days = () => zonedTimeToUtc(ymdInZone(new Date(Date.now() + 5 * 86_400_000), "Asia/Kolkata"), "19:00", "Asia/Kolkata").toISOString();

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  outsider = await t.createUser("outsider@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  funnelId = (await as((tx) => instantiateFunnelTemplate(tx, scope(), { type: "free_webinar", name: "June class", settings: { eventStart: eventIn5Days() } }))).id;
});

afterAll(async () => {
  await t?.cleanup();
});

describe("funnel step editor", () => {
  it("renames a step (1 to 80 characters); outsiders can't", async () => {
    const s = await step("thank_you");
    await as((tx) => renameFunnelStep(tx, subAccountId, funnelId, s.id, "  Welcome page "));
    expect((await step("thank_you")).name).toBe("Welcome page");
    await expect(as((tx) => renameFunnelStep(tx, subAccountId, funnelId, s.id, " "))).rejects.toThrow();
    await expect(as((tx) => renameFunnelStep(tx, subAccountId, funnelId, s.id, "x".repeat(81)))).rejects.toThrow();
    await expect(as((tx) => renameFunnelStep(tx, subAccountId, funnelId, s.id, "Hacked"), outsider)).rejects.toThrow();
    expect((await step("thank_you")).name).toBe("Welcome page");
  });

  it("changes a page's address: the form follows, and the old address 308s to the new one once live", async () => {
    expect(await redirectOf()).toBe(page("june-class-thank-you"));
    const s = await step("thank_you");
    const r = await as((tx) => setFunnelStepPath(tx, subAccountId, funnelId, s.id, "Welcome"));
    expect(r).toMatchObject({ slug: "welcome", changed: true, previous: "june-class-thank-you" });
    expect(await redirectOf()).toBe(page("welcome"));
    // Drafts don't redirect; once published the old address points at the new one.
    expect(await anon((tx) => pageSlugRedirect(tx, subAccountId, "june-class-thank-you"))).toBeNull();
    await as((tx) => publishFunnel(tx, subAccountId, funnelId, { allowPlaceholders: true }));
    expect(await anon((tx) => pageSlugRedirect(tx, subAccountId, "june-class-thank-you"))).toBe("welcome");
    expect(await anon((tx) => getPublishedPage(tx, subAccountId, "welcome"))).not.toBeNull();
    expect(await anon((tx) => getPublishedPage(tx, subAccountId, "june-class-thank-you"))).toBeNull();
    // A second rename: both old addresses go straight to the newest one (no chains).
    await as((tx) => setFunnelStepPath(tx, subAccountId, funnelId, s.id, "welcome-aboard"));
    expect(await anon((tx) => pageSlugRedirect(tx, subAccountId, "june-class-thank-you"))).toBe("welcome-aboard");
    expect(await anon((tx) => pageSlugRedirect(tx, subAccountId, "welcome"))).toBe("welcome-aboard");
    expect(await redirectOf()).toBe(page("welcome-aboard"));
    // Same address again is a no-op; bad or taken addresses are refused.
    expect(await as((tx) => setFunnelStepPath(tx, subAccountId, funnelId, s.id, "welcome-aboard"))).toMatchObject({ changed: false });
    await expect(as((tx) => setFunnelStepPath(tx, subAccountId, funnelId, s.id, "Not ok!"))).rejects.toThrow();
    await expect(as((tx) => setFunnelStepPath(tx, subAccountId, funnelId, s.id, "-dash"))).rejects.toThrow();
    await expect(as((tx) => setFunnelStepPath(tx, subAccountId, funnelId, s.id, "june-class"))).rejects.toThrow(/already used by the page/);
    // Only page steps have an address.
    const offerId = (await step("offer")).id;
    await expect(as((tx) => setFunnelStepPath(tx, subAccountId, funnelId, offerId, "offer"))).rejects.toThrow(/Only page steps/);
    // Saving the settings keeps the new address.
    const f = await funnel();
    await as((tx) => saveFunnelSettings(tx, scope(), funnelId, f.settings));
    expect(await redirectOf()).toBe(page("welcome-aboard"));
  });

  it("sets a link step's address: https or a {{funnel.*}} field only", async () => {
    expect(funnelStepUrlSchema.safeParse("https://pay.example.com/x").success).toBe(true);
    expect(funnelStepUrlSchema.safeParse("{{funnel.offer_link}}").success).toBe(true);
    expect(funnelStepUrlSchema.safeParse("{{ funnel.replay_link }}").success).toBe(true);
    for (const bad of ["http://pay.example.com", "javascript:alert(1)", "{{funnel.nope}}", "{{contact.email}}", "/relative", "https://exa mple.com", ""]) expect(funnelStepUrlSchema.safeParse(bad).success, bad).toBe(false);
    const offer = await step("offer");
    await as((tx) => setFunnelStepUrl(tx, subAccountId, funnelId, offer.id, "https://pay.example.com/offer"));
    expect((await step("offer")).url).toBe("https://pay.example.com/offer");
    const roomId = (await step("room")).id;
    const regId = (await step("registration")).id;
    await expect(as((tx) => setFunnelStepUrl(tx, subAccountId, funnelId, roomId, "https://zoom.us/j/1"))).rejects.toThrow(/funnel settings/);
    await expect(as((tx) => setFunnelStepUrl(tx, subAccountId, funnelId, regId, "https://x.example.com"))).rejects.toThrow(/web address/);
  });

  it("reordering re-points the form to the new next step, and back", async () => {
    const offer = await step("offer");
    await as((tx) => moveFunnelStep(tx, subAccountId, funnelId, offer.id, 1));
    expect((await funnel()).steps.map((s) => s.key)).toEqual(["registration", "offer", "thank_you", "room"]);
    expect(await redirectOf()).toBe("https://pay.example.com/offer");
    await as((tx) => moveFunnelStep(tx, subAccountId, funnelId, offer.id, 99));
    expect((await funnel()).steps.map((s) => s.key)).toEqual(["registration", "thank_you", "room", "offer"]);
    expect((await funnel()).steps.map((s) => s.position)).toEqual([0, 1, 2, 3]);
    expect(await redirectOf()).toBe(page("welcome-aboard"));
    // Moving the registration page to the end leaves nothing after it: the template's choice stays.
    const reg = await step("registration");
    await as((tx) => moveFunnelStep(tx, subAccountId, funnelId, reg.id, 3));
    expect(await redirectOf()).toBe(page("welcome-aboard"));
    await as((tx) => moveFunnelStep(tx, subAccountId, funnelId, reg.id, 0));
    await expect(as((tx) => moveFunnelStep(tx, subAccountId, funnelId, reg.id, 1), outsider)).rejects.toThrow();
  });

  it("adds a page: in a live funnel the form skips it until it's published; adds a link step", async () => {
    const reg = await step("registration");
    const added = await as((tx) => addFunnelStep(tx, scope(), funnelId, { kind: "page", name: "Upsell offer", afterStepId: reg.id }));
    const f = await funnel();
    expect(f.steps.map((s) => s.name)).toEqual(["Webinar registration page", "Upsell offer", "Welcome page", "Webinar room and replay", "Offer"].map((n, i) => (i === 0 ? f.steps[0]!.name : n)));
    const s = f.steps.find((x) => x.id === added.id)!;
    expect(s).toMatchObject({ kind: "page", slug: "june-class-upsell-offer", publishedAt: null });
    // The funnel is live and the page is a draft: the form still goes to the thank-you page.
    expect(await redirectOf()).toBe(page("welcome-aboard"));
    await as((tx) => publishFunnelStepPage(tx, subAccountId, funnelId, added.id));
    expect(await redirectOf()).toBe(page("june-class-upsell-offer"));
    expect(await anon((tx) => getPublishedPage(tx, subAccountId, "june-class-upsell-offer"))).not.toBeNull();
    // A second page with the same name gets its own address.
    const again = await as((tx) => addFunnelStep(tx, scope(), funnelId, { kind: "page", name: "Upsell offer" }));
    expect((await funnel()).steps.at(-1)).toMatchObject({ id: again.id, slug: "june-class-upsell-offer-2" });
    const link = await as((tx) => addFunnelStep(tx, scope(), funnelId, { kind: "link", name: "Group", url: "{{funnel.whatsapp_group_link}}" }));
    expect((await funnel()).steps.at(-1)).toMatchObject({ id: link.id, kind: "link", url: "{{funnel.whatsapp_group_link}}" });
    await expect(as((tx) => addFunnelStep(tx, scope(), funnelId, { kind: "link", name: "Bad", url: "javascript:alert(1)" }))).rejects.toThrow();
    await expect(as((tx) => addFunnelStep(tx, scope(), funnelId, { kind: "page", name: "Nope" }), outsider)).rejects.toThrow();
  });

  it("attaches an existing (HTML) page as a step: it keeps its address, joins one funnel only, and the form follows once it's live", async () => {
    const reg = await step("registration");
    const site = await as((tx) => createHtmlPage(tx, scope(), { title: "Bonus page", slug: "bonus", html: "<!doctype html><html><body><h1>Bonus</h1></body></html>" }));
    const added = await as((tx) => addFunnelStep(tx, scope(), funnelId, { kind: "existing_page", pageId: site.id, afterStepId: reg.id }));
    expect(added.pageId).toBe(site.id);
    const s = (await funnel()).steps.find((x) => x.id === added.id)!;
    expect(s).toMatchObject({ kind: "page", name: "Bonus page", slug: "bonus", pageId: site.id });
    // Still a draft: the form skips it (to the upsell page added above); published outside the funnel editor, syncPageFunnels re-points the form.
    expect(await redirectOf()).toBe(page("june-class-upsell-offer"));
    await as((tx) => publishPage(tx, subAccountId, site.id));
    expect(await as((tx) => syncPageFunnels(tx, subAccountId, site.id))).toEqual([funnelId]);
    expect(await redirectOf()).toBe(page("bonus"));
    // A page is a step of one funnel only; pages of other accounts aren't found.
    await expect(as((tx) => addFunnelStep(tx, scope(), funnelId, { kind: "existing_page", pageId: site.id }))).rejects.toThrow(/already a step of the funnel "June class"/);
    await expect(as((tx) => addFunnelStep(tx, scope(), funnelId, { kind: "existing_page", pageId: "00000000-0000-4000-8000-000000000000" }))).rejects.toThrow(/no longer exists/);
    await as((tx) => removeFunnelStep(tx, subAccountId, funnelId, added.id));
    expect(await redirectOf()).toBe(page("june-class-upsell-offer"));
  });

  it("removing a step warns about what still points at it, keeps the page, and re-points the form", async () => {
    const upsell = (await funnel()).steps.find((s) => s.slug === "june-class-upsell-offer")!;
    // Nothing else points at the upsell page (the funnel's own form is re-pointed), so it just goes.
    expect(await as((tx) => funnelStepReferences(tx, subAccountId, funnelId, upsell.id))).toEqual([]);
    await as((tx) => removeFunnelStep(tx, subAccountId, funnelId, upsell.id));
    expect(await redirectOf()).toBe(page("welcome-aboard"));
    expect(await anon((tx) => getPublishedPage(tx, subAccountId, "june-class-upsell-offer"))).not.toBeNull(); // the page stays
    // The registration page shows the funnel's form, and W1's messages don't link to it: a warning, then removal with force.
    const reg = await step("registration");
    const refs = await as((tx) => funnelStepReferences(tx, subAccountId, funnelId, reg.id));
    expect(refs.map((r) => r.kind)).toContain("funnel_form");
    await expect(as((tx) => removeFunnelStep(tx, subAccountId, funnelId, reg.id))).rejects.toThrow(/Still in use/);
    // Another form sending people to the thank-you page shows up too.
    const thanks = await step("thank_you");
    const [other] = await t.admin.execute<{ id: string }>(sql`insert into forms (agency_id, sub_account_id, name, settings) values (${agencyId}, ${subAccountId}, 'Side form', ${JSON.stringify({ redirectUrl: page("welcome-aboard") })}::jsonb) returning id`);
    expect(await as((tx) => funnelStepReferences(tx, subAccountId, funnelId, thanks.id))).toEqual([{ kind: "form", id: other!.id, name: "Side form" }]);
    await as((tx) => removeFunnelStep(tx, subAccountId, funnelId, reg.id, { force: true }));
    const after = (await funnel()).steps;
    expect(after.map((s) => s.position)).toEqual([...after.keys()]);
    // The only step left can't be removed.
    for (const s of (await funnel()).steps.slice(1)) await as((tx) => removeFunnelStep(tx, subAccountId, funnelId, s.id, { force: true }));
    const last = (await funnel()).steps[0]!;
    await expect(as((tx) => removeFunnelStep(tx, subAccountId, funnelId, last.id, { force: true }))).rejects.toThrow(/at least one step/);
    expect(await t.admin.select().from(funnelSteps).where(eq(funnelSteps.funnelId, funnelId))).toHaveLength(1);
  });
});

describe("a funnel's look from the start (docs/FUNNELS.md \"Funnel look\")", () => {
  it("a new funnel's pages take the brand kit; an added step takes the funnel's own look, tokens and fonts included", async () => {
    const { saveBrandKit, setFunnelLook } = await import("../src");
    const { pages } = await import("@asr/db");
    const themeOf = async (pageId: string) =>
      ((await t.admin.select({ content: pages.content }).from(pages).where(eq(pages.id, pageId)))[0]!.content as { theme: Record<string, unknown> }).theme;
    await as((tx) => saveBrandKit(tx, { agencyId, subAccountId }, { colors: ["#0e7c66", "#f59e0b"], font: "serif", tagline: null, voice: null }));
    const branded = await as((tx) => instantiateFunnelTemplate(tx, scope(), { type: "lead_gen", name: "Brand check" }));
    const f = (await as((tx) => getFunnel(tx, subAccountId, branded.id)))!;
    const pageIds = f.steps.map((s) => s.pageId).filter((id): id is string => !!id);
    expect(pageIds.length).toBeGreaterThan(1);
    for (const id of pageIds) expect(await themeOf(id)).toMatchObject({ primaryColor: "#0e7c66", style: "light", font: "serif" });

    // The funnel's look changes; a step added afterwards starts in it.
    await as((tx) => setFunnelLook(tx, subAccountId, branded.id, { primaryColor: "#7c3aed", style: "dark", headingFont: "Poppins", tokens: { surface: "#111827", buttonRadius: 12 } }));
    const added = await as((tx) => addFunnelStep(tx, scope(), branded.id, { kind: "page", pageType: "custom", name: "Bonus", start: "blank" }));
    expect(await themeOf(added.pageId!)).toMatchObject({ primaryColor: "#7c3aed", style: "dark", headingFont: "Poppins", tokens: { surface: "#111827", buttonRadius: 12 } });
  });
});
