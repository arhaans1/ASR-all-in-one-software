import { contactNotes, contacts, opportunities, pipelineStages, pipelines, withAnon, withUser, workflowEnrollments, type UserTx } from "@asr/db";
import { and, asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createHtmlPage,
  createPage,
  createSubAccount,
  createWorkflow,
  emptyPage,
  getPublishedPage,
  listPages,
  publishPage,
  renderSiteHtml,
  saveHtmlPage,
  saveWorkflow,
  setWorkflowStatus,
  siteFormFields,
  submitSiteForm,
  unpublishPage,
} from "../src";
import { publishedPageKind, publishedPageLight } from "../src/domains";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const anon = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const HTML = `<!doctype html><html><head><title>Smile Dental</title></head><body><h1>Hi {{custom_values.x}}</h1>
<form method="post" action="{{form_action}}"><input name="name"><input name="email"><input name="phone"><textarea name="message"></textarea></form></body></html>`;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("website pages (whole HTML documents)", () => {
  it("map common field names to the contact; everything else is a note; '_' fields are controls", () => {
    expect(siteFormFields({ "Full Name": "Asha Rao Mehta", Email: "ASHA@Example.com", "mobile-number": "98765 43210", message: "Need a cleaning", _redirect: "/thanks", _hp: "" })).toEqual({
      contact: { first_name: "Asha", last_name: "Rao Mehta", email: "asha@example.com", phone: "98765 43210" },
      fields: { message: "Need a cleaning" },
    });
    expect(siteFormFields({ first_name: "Dev", lastname: "K", whatsapp: "+91 99999 00000", email: " " }).contact).toEqual({ first_name: "Dev", last_name: "K", phone: "+91 99999 00000" });
  });

  it("are drafts until published, then served as written (only {{form_action}} is filled)", async () => {
    const page = await as((tx) => createHtmlPage(tx, scope(), { title: "Home", html: HTML }));
    expect((await as((tx) => listPages(tx, subAccountId))).find((p) => p.id === page.id)).toMatchObject({ isHtml: true, publishedAt: null });
    expect(await anon((tx) => publishedPageKind(tx, subAccountId, "home"))).toBeNull();
    await expect(anon((tx) => submitSiteForm(tx, page.id, { email: "a@example.com" }))).rejects.toThrow("isn't available");

    await as((tx) => publishPage(tx, subAccountId, page.id));
    expect(await anon((tx) => publishedPageKind(tx, subAccountId, "home"))).toBe("html");
    const live = (await anon((tx) => getPublishedPage(tx, subAccountId, "home")))!;
    expect(live.content.html).toBe(HTML);
    const served = renderSiteHtml(live.content.html!, live.id);
    expect(served).toContain(`action="/api/forms/site/${page.id}"`);
    expect(served).toContain("{{custom_values.x}}");

    // Built pages are 'sections'; the HTML editor refuses them.
    const built = await as((tx) => createPage(tx, scope(), { title: "Offer", content: emptyPage() }));
    await as((tx) => publishPage(tx, subAccountId, built.id));
    expect(await anon((tx) => publishedPageKind(tx, subAccountId, "offer"))).toBe("sections");
    // Light (docs/FUNNELS.md "Speed"): built pages without an Order form section; never website pages or missing ones.
    expect(await anon((tx) => publishedPageLight(tx, subAccountId, "offer"))).toBe(true);
    expect(await anon((tx) => publishedPageLight(tx, subAccountId, "home"))).toBe(false);
    expect(await anon((tx) => publishedPageLight(tx, subAccountId, "missing"))).toBe(false);
    const order = await as((tx) => createPage(tx, scope(), { title: "Order", content: { ...emptyPage(), sections: [{ id: "c", type: "checkout", heading: "Join", subheading: null, productId: null }] } as never }));
    await as((tx) => publishPage(tx, subAccountId, order.id));
    expect(await anon((tx) => publishedPageLight(tx, subAccountId, "order"))).toBe(false);
    await expect(as((tx) => saveHtmlPage(tx, subAccountId, built.id, HTML))).rejects.toThrow("built from sections");
    await expect(anon((tx) => submitSiteForm(tx, built.id, { email: "a@example.com" }))).rejects.toThrow("isn't available");
  });

  it("leads become contacts with a deal at New Lead in an auto-made 'Website Leads' pipeline, and start automations", async () => {
    const wf = await as((tx) => createWorkflow(tx, scope(), "Website lead"));
    await as((tx) => saveWorkflow(tx, subAccountId, wf, { name: "Website lead", trigger: { type: "website_form_submitted" }, steps: [{ id: "a", type: "add_tag", tag: "web" }] }));
    await as((tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
    const [{ id: pageId }] = [(await as((tx) => listPages(tx, subAccountId))).find((p) => p.slug === "home")!];

    const asha = await anon((tx) => submitSiteForm(tx, pageId, { name: "Asha Rao", email: "asha@example.com", phone: "98765 43210", message: "Need a cleaning", service: "Cleaning" }));
    const [c] = await t.admin.select().from(contacts).where(eq(contacts.id, asha));
    expect(c).toMatchObject({ firstName: "Asha", lastName: "Rao", email: "asha@example.com", source: "Website: Home" });
    expect(c!.tags).toContain("website-lead");
    const notes = await t.admin.select().from(contactNotes).where(eq(contactNotes.contactId, asha));
    expect(notes[0]!.body).toBe('Website form on "Home"\nmessage: Need a cleaning\nservice: Cleaning');

    const pipes = await t.admin.select().from(pipelines).where(and(eq(pipelines.subAccountId, subAccountId), eq(pipelines.name, "Website Leads")));
    expect(pipes).toHaveLength(1);
    const stages = await t.admin.select().from(pipelineStages).where(eq(pipelineStages.pipelineId, pipes[0]!.id)).orderBy(asc(pipelineStages.position));
    expect(stages.map((s) => s.name)).toEqual(["New Lead", "Contacted", "Qualified", "Won", "Lost"]);
    const deals = () => t.admin.select().from(opportunities).where(eq(opportunities.pipelineId, pipes[0]!.id));
    expect(await deals()).toEqual([expect.objectContaining({ contactId: asha, stageId: stages[0]!.id, title: "Asha Rao: Home", status: "open" })]);
    expect(await t.admin.select().from(workflowEnrollments).where(and(eq(workflowEnrollments.workflowId, wf), eq(workflowEnrollments.contactId, asha)))).toHaveLength(1);

    // The same person again (matched by phone digits): updated, one more note, still one open deal.
    expect(await anon((tx) => submitSiteForm(tx, pageId, { name: "Asha", phone: "+91 98765-43210", message: "Any slots Friday?" }))).toBe(asha);
    expect(await deals()).toHaveLength(1);
    expect(await t.admin.select().from(contactNotes).where(eq(contactNotes.contactId, asha))).toHaveLength(2);

    // Someone new: a second deal in the same pipeline.
    const dev = await anon((tx) => submitSiteForm(tx, pageId, { email: "dev@example.com" }));
    expect((await deals()).map((d) => d.contactId).sort()).toEqual([asha, dev].sort());
    expect(await t.admin.select().from(pipelines).where(and(eq(pipelines.subAccountId, subAccountId), eq(pipelines.name, "Website Leads")))).toHaveLength(1);

    await expect(anon((tx) => submitSiteForm(tx, pageId, { message: "hi" }))).rejects.toThrow("email or phone");
    await expect(anon((tx) => submitSiteForm(tx, pageId, { email: "nope" }))).rejects.toThrow("valid email");
    // Lookalikes of the big providers are refused with the fix (website pages too).
    await expect(anon((tx) => submitSiteForm(tx, pageId, { email: "asha@gmaio.com" }))).rejects.toThrow("Did you mean asha@gmail.com?");
  });

  it("unpublishing takes the page and its form offline", async () => {
    const page = (await as((tx) => listPages(tx, subAccountId))).find((p) => p.slug === "home")!;
    await as((tx) => saveHtmlPage(tx, subAccountId, page.id, "<!doctype html><p>v2</p>"));
    expect((await anon((tx) => getPublishedPage(tx, subAccountId, "home")))!.content.html).toBe(HTML); // draft only
    await as((tx) => unpublishPage(tx, subAccountId, page.id));
    expect(await anon((tx) => publishedPageKind(tx, subAccountId, "home"))).toBeNull();
    await expect(anon((tx) => submitSiteForm(tx, page.id, { email: "late@example.com" }))).rejects.toThrow("isn't available");
  });
});
