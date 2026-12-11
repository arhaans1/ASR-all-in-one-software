import { forms, pages, workflows, withUser, type UserTx } from "@asr/db";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addFunnelStep,
  createAgency,
  createPage,
  createSubAccount,
  duplicateFunnelStep,
  emptyPage,
  FUNNEL_KINDS,
  funnelStepPageType,
  getFunnel,
  instantiateFunnelTemplate,
  isAgencyFunnelKey,
  isReservedFunnelKey,
  moveFunnelStep,
  publishFunnel,
  removeFunnelStep,
  saveFunnelSettings,
} from "../src";

process.env.APP_URL = "https://crm.example.test";

let t: TestDb;
let owner: string;
let outsider: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>, sub = owner) => withUser(t.admin, { sub }, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const funnel = async (id: string) => (await as((tx) => getFunnel(tx, subAccountId, id)))!;
const sectionsOf = async (pageId: string) => {
  const [p] = await t.admin.select({ content: pages.content, publishedAt: pages.publishedAt }).from(pages).where(eq(pages.id, pageId));
  return (p!.content as { sections: { id: string; type: string; heading?: string; ctaHref?: string; formId?: string | null }[] }).sections;
};
const workflowSteps = async (ids: string[]) =>
  (await t.admin.select({ name: workflows.name, trigger: workflows.trigger, steps: workflows.steps }).from(workflows).where(inArray(workflows.id, ids))).map((w) => ({
    name: w.name,
    trigger: w.trigger as { type: string; formId?: string | null; formIds?: string[] },
    steps: (w.steps as { id: string; type: string }[]).map((s) => `${s.type}:${s.id}`),
  }));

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

describe("funnel type keys", () => {
  it("lists both new types; built-in keys are reserved, agency funnel types use the agency_ prefix", () => {
    expect(FUNNEL_KINDS.lead_gen.label).toBe("Lead generation");
    expect(FUNNEL_KINDS.blank.label).toBe("Start from scratch");
    for (const k of ["lead_gen", "blank", "free_webinar", "paid_vsl_call"]) expect(isReservedFunnelKey(k)).toBe(true);
    expect(isReservedFunnelKey("agency_dental_launch")).toBe(false);
    expect(isAgencyFunnelKey("agency_dental_launch")).toBe(true);
    expect(isAgencyFunnelKey("lead_gen")).toBe(false);
    expect(isAgencyFunnelKey("agency_")).toBe(false);
    expect(isAgencyFunnelKey("agency_Bad-Key")).toBe(false);
  });

  it("reads a page step's type from its key", () => {
    expect(funnelStepPageType("optin_1a2b3c4d")).toBe("optin");
    expect(funnelStepPageType("thank_you_1a2b3c4d")).toBe("thank_you");
    expect(funnelStepPageType("webinar_registration_00ff00ff")).toBe("webinar_registration");
    expect(funnelStepPageType("thank_you")).toBe("thank_you");
    expect(funnelStepPageType("registration")).toBe("webinar_registration");
    expect(funnelStepPageType("custom_1a2b3c4d")).toBe("custom");
    expect(funnelStepPageType("vsl")).toBe("custom");
    expect(funnelStepPageType("nonsense_1a2b3c4d")).toBe("custom");
  });
});

describe("Lead generation funnel", () => {
  let id: string;

  it("creates the opt-in page with the lead form, the download page, the pipeline and the automations", async () => {
    id = (await as((tx) => instantiateFunnelTemplate(tx, scope(), { type: "lead_gen", name: "Free guide", settings: { resourceLink: "https://example.com/guide.pdf" } }))).id;
    const f = await funnel(id);
    expect(f.type).toBe("lead_gen");
    expect(f.settings.sendResourceEmail).toBe(true);
    expect(f.steps.map((s) => [s.key, s.kind, s.slug])).toEqual([
      ["optin", "page", "free-guide"],
      ["thank_you", "page", "free-guide-thank-you"],
    ]);
    expect(f.pipeline?.name).toBeTruthy();
    expect(f.tags).toEqual(["fn-lg-lead"]);

    // The form: name, email and phone, all required, sending people to the download page.
    expect(f.forms).toHaveLength(1);
    const [form] = await t.admin.select({ id: forms.id, fields: forms.fields, settings: forms.settings }).from(forms).where(eq(forms.id, f.forms[0]!.id));
    expect((form!.fields as { kind: string; required: boolean }[]).map((x) => [x.kind, x.required])).toEqual([
      ["first_name", true],
      ["email", true],
      ["phone", true],
      ["consent", true],
    ]);
    expect((form!.settings as { redirectUrl: string }).redirectUrl).toBe(`https://crm.example.test/p/${subAccountId}/free-guide-thank-you`);

    const optin = await sectionsOf(f.steps[0]!.pageId!);
    expect(optin.map((s) => s.type)).toEqual(["hero", "features", "form"]);
    expect(optin[0]!.ctaHref).toBe("#form");
    expect(optin[2]!.formId).toBe(form!.id);
    const thanks = await sectionsOf(f.steps[1]!.pageId!);
    expect(thanks[0]!.ctaHref).toBe("{{funnel.resource_link}}");
    expect(f.merge.resource_link).toBe("https://example.com/guide.pdf");

    const wfs = await workflowSteps(f.workflows.map((w) => w.id));
    const lead = wfs.find((w) => w.name.endsWith("Lead form submitted"))!;
    expect(lead.trigger.type).toBe("form_submitted");
    expect([lead.trigger.formId, ...(lead.trigger.formIds ?? [])]).toContain(form!.id);
    expect(lead.steps).toEqual(["add_tag:lg-tag", expect.stringMatching(/:lg-deal/), "send_email:lg-email", expect.stringMatching(/:lg-notify$/)]);
    expect(wfs.some((w) => w.name.endsWith("Paid: deal to Won"))).toBe(true);

    // The pixel checklist item is done once a Meta dataset is picked; the lead magnet item once there's a link.
    expect(f.checklist.find((c) => c.key === "resource")?.done).toBe(true);
    expect(f.checklist.find((c) => c.key === "pixel")?.done).toBe(false);
  });

  it("turning the delivery email off rebuilds the automation without it (only while unpublished)", async () => {
    const f = await funnel(id);
    await as((tx) => saveFunnelSettings(tx, scope(), id, { ...f.settings, sendResourceEmail: false }));
    const g = await funnel(id);
    expect(g.settings.sendResourceEmail).toBe(false);
    const lead = (await workflowSteps(g.workflows.map((w) => w.id))).find((w) => w.name.endsWith("Lead form submitted"))!;
    expect(lead.steps.some((s) => s.startsWith("send_email"))).toBe(false);
  });

  it("its delivery email has no placeholder copy: only the template's pages are listed before publishing", async () => {
    const f = await funnel(id);
    await as((tx) => saveFunnelSettings(tx, scope(), id, { ...f.settings, sendResourceEmail: true }));
    const refused = await as((tx) => publishFunnel(tx, subAccountId, id)).then(() => "", (e: Error) => e.message);
    expect(refused).toMatch(/^Placeholder text is still in this funnel: Page “Opt-in page”: \[/);
    expect(refused).not.toMatch(/Automation “/);
    await as((tx) => publishFunnel(tx, subAccountId, id, { allowPlaceholders: true }));
    const g = await funnel(id);
    expect(g.status).toBe("published");
    await expect(as((tx) => saveFunnelSettings(tx, scope(), id, { ...g.settings, sendResourceEmail: false }))).rejects.toThrow(/Unpublish/);
  });
});

describe("Start from scratch funnel", () => {
  let id: string;
  const steps = async () => (await funnel(id)).steps;

  it("starts with no steps, forms, automations or pipeline", async () => {
    id = (await as((tx) => instantiateFunnelTemplate(tx, scope(), { type: "blank", name: "My launch" }))).id;
    const f = await funnel(id);
    expect(f.type).toBe("blank");
    expect(f.steps).toEqual([]);
    expect(f.forms).toEqual([]);
    expect(f.workflows).toEqual([]);
    expect(f.pipeline).toBeNull();
  });

  it("adds pages of a type: starter layout, blank, or a copy of one of the account's pages", async () => {
    const optin = await as((tx) => addFunnelStep(tx, scope(), id, { kind: "page", name: "Opt-in page", pageType: "optin", start: "layout" }));
    const thanks = await as((tx) => addFunnelStep(tx, scope(), id, { kind: "page", name: "Thank you", pageType: "thank_you", start: "blank", afterStepId: optin.id }));
    const src = await as((tx) => createPage(tx, scope(), { title: "Old sales page", slug: "old-sales", content: { ...emptyPage(), seo: { title: "Old", description: "x" } } }));
    const sales = await as((tx) => addFunnelStep(tx, scope(), id, { kind: "page", name: "Sales page", pageType: "sales", start: "copy", copyPageId: src.id, afterStepId: optin.id }));
    const s = await steps();
    expect(s.map((x) => [x.name, funnelStepPageType(x.key), x.slug])).toEqual([
      ["Opt-in page", "optin", "my-launch"],
      ["Sales page", "sales", "my-launch-sales-page"],
      ["Thank you", "thank_you", "my-launch-thank-you"],
    ]);
    expect((await sectionsOf(s[0]!.pageId!)).map((x) => x.type)).toEqual(["hero", "features", "form"]);
    expect((await sectionsOf(s[2]!.pageId!)).map((x) => x.type)).toEqual(["hero"]);
    // The copy has the same sections with new ids; the original is untouched.
    const copied = await sectionsOf(s[1]!.pageId!);
    const original = await sectionsOf(src.id);
    expect(copied.map((x) => x.type)).toEqual(original.map((x) => x.type));
    expect(copied.map((x) => x.id)).not.toEqual(original.map((x) => x.id));
    expect(sales.pageId).not.toBe(src.id);
    await expect(as((tx) => addFunnelStep(tx, scope(), id, { kind: "page", name: "Copy", start: "copy" }))).rejects.toThrow();
    expect(thanks.pageId).toBeTruthy();
  });

  it("duplicates a step right after it as a new draft page", async () => {
    const [, sales] = await steps();
    await as((tx) => duplicateFunnelStep(tx, scope(), id, sales!.id));
    const s = await steps();
    expect(s.map((x) => x.name)).toEqual(["Opt-in page", "Sales page", "Sales page (copy)", "Thank you"]);
    expect(funnelStepPageType(s[2]!.key)).toBe("sales");
    expect(s[2]!.pageId).not.toBe(s[1]!.pageId);
    expect(s[2]!.slug).toBe("my-launch-sales-page-copy");
    expect(s[2]!.publishedAt).toBeNull();
    expect(s.map((x) => x.position)).toEqual([0, 1, 2, 3]);
    await expect(as((tx) => duplicateFunnelStep(tx, scope(), id, sales!.id), outsider)).rejects.toThrow();
  });

  it("reorders, and can be emptied completely", async () => {
    const s = await steps();
    await as((tx) => moveFunnelStep(tx, subAccountId, id, s[3]!.id, 0));
    expect((await steps()).map((x) => x.name)).toEqual(["Thank you", "Opt-in page", "Sales page", "Sales page (copy)"]);
    for (const x of await steps()) await as((tx) => removeFunnelStep(tx, subAccountId, id, x.id, { force: true }));
    expect(await steps()).toEqual([]);
  });

  it("template funnels still keep their last step", async () => {
    const lg = (await as((tx) => instantiateFunnelTemplate(tx, scope(), { type: "lead_gen", name: "Guide two" }))).id;
    const s = (await funnel(lg)).steps;
    await as((tx) => removeFunnelStep(tx, subAccountId, lg, s[1]!.id, { force: true }));
    await expect(as((tx) => removeFunnelStep(tx, subAccountId, lg, s[0]!.id, { force: true }))).rejects.toThrow(/at least one step/);
  });
});
