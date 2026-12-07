import { contactNotes, contacts, customFieldDefinitions, socialAccounts, socialLeads, subAccountMembers, withService, withUser, workflowEnrollments, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { createHmac, randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createContact,
  createSubAccount,
  createWorkflow,
  encryptSecret,
  handleSocialWebhook,
  leadToContact,
  listLeadForms,
  listSocialLeads,
  mergeContacts,
  parseLeadgenWebhook,
  saveWorkflow,
  setWorkflowStatus,
  socialPageWebhookFields,
  socialScopes,
  subscribeSocialWebhooks,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

const SECRET = "test-app-secret";
let t: TestDb;
let owner: string;
let noContacts: string; // Conversations only
let agencyId: string;
let subAccountId: string;
let otherSub: string;
let fb: string;
let otherFb: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);

// A fake Graph API (no real tokens).
type Call = { method: string; path: string; params: Record<string, string> };
let calls: Call[] = [];
function graph(handlers: Record<string, unknown>) {
  return (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const params = Object.fromEntries(method === "GET" ? url.searchParams : new URLSearchParams(String(init?.body ?? "")));
    const c = { method, path: url.pathname.replace(/^\/v[\d.]+\//, ""), params };
    calls.push(c);
    const h = handlers[`${method} ${c.path}`];
    if (h === undefined) return Response.json({ error: { message: `no handler for ${method} ${c.path}`, code: 100 } }, { status: 400 });
    return Response.json(h);
  }) as unknown as typeof fetch;
}
const sign = (raw: string) => `sha256=${createHmac("sha256", SECRET).update(raw).digest("hex")}`;
const leadgen = (leadgenId: string, formId = "5551") => ({
  object: "page",
  entry: [{ id: "111", time: 1764000000, changes: [{ field: "leadgen", value: { leadgen_id: leadgenId, page_id: "111", form_id: formId, ad_id: "7001", created_time: 1764000000 } }] }],
});
const metaLead = (leadgenId: string, email: string, formId = "5551") => ({
  [`GET ${leadgenId}`]: {
    id: leadgenId, created_time: "2026-12-01T10:00:00+0000", form_id: formId, ad_id: "7001", ad_name: "Free consult ad", campaign_name: "Winter",
    field_data: [
      { name: "full_name", values: ["Priya Sharma Rao"] },
      { name: "email", values: [email] },
      { name: "phone_number", values: ["+919876500000"] },
      { name: "city", values: ["Pune"] },
      { name: "What is your budget?", values: ["₹50,000"] },
    ],
  },
  [`GET ${formId}`]: { name: formId === "5551" ? "Free consult form" : "Other form" },
});
const deliver = (body: unknown, handlers: Record<string, unknown>) => {
  const raw = JSON.stringify(body);
  return handleSocialWebhook(run, raw, sign(raw), { fetch: graph(handlers), appSecret: SECRET });
};

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  noContacts = await t.createUser("inbox@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  otherSub = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Fit Gym" }));
  await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId, userId: noContacts, role: "user", modules: ["conversations"] });
  const token = encryptSecret("page-token-111");
  const [a, c] = await t.admin
    .insert(socialAccounts)
    .values([
      { agencyId, subAccountId, platform: "facebook", externalId: "111", pageId: "111", name: "Smile Dental", encryptedToken: token, connectedBy: owner },
      { agencyId, subAccountId: otherSub, platform: "facebook", externalId: "111", pageId: "111", name: "Smile Dental", encryptedToken: token, connectedBy: owner },
    ])
    .returning({ id: socialAccounts.id });
  fb = a!.id;
  otherFb = c!.id;
  await t.admin.insert(customFieldDefinitions).values([
    { agencyId, subAccountId, key: "city", label: "City" },
    { agencyId, subAccountId, key: "what_is_your_budget", label: "Budget" },
  ]);
});

afterAll(async () => {
  await t?.cleanup();
});

beforeEach(() => {
  process.env.SOCIAL_META_LEADS = "1";
  calls = [];
});
afterEach(() => {
  delete process.env.SOCIAL_META_LEADS;
});

describe("parsing and mapping", () => {
  it("reads leadgen changes only", () => {
    expect(parseLeadgenWebhook(leadgen("9001"))).toEqual([{ pageId: "111", leadgenId: "9001", formId: "5551", adId: "7001", createdTime: new Date(1764000000 * 1000).toISOString() }]);
    expect(parseLeadgenWebhook({ object: "instagram", entry: leadgen("9001").entry })).toEqual([]);
    expect(parseLeadgenWebhook({ object: "page", entry: [{ id: "111", changes: [{ field: "feed", value: { leadgen_id: "1" } }] }] })).toEqual([]);
    expect(parseLeadgenWebhook({ object: "page", entry: [{ id: "111", changes: [{ field: "leadgen", value: { leadgen_id: "abc" } }] }] })).toEqual([]);
  });

  it("maps Meta's answers to the contact and custom field keys", () => {
    const r = leadToContact([
      { name: "full_name", values: ["Priya Sharma Rao"] },
      { name: "EMAIL", values: ["Priya@Example.com"] },
      { name: "phone_number", values: ["+919876500000"] },
      { name: "What is your budget?", values: ["₹50,000"] },
      { name: "services", values: ["Braces", "Whitening"] },
    ]);
    expect(r.contact).toEqual({ email: "priya@example.com", phone: "+919876500000", first_name: "Priya", last_name: "Sharma Rao" });
    expect(r.custom).toEqual({ what_is_your_budget: "₹50,000", services: "Braces, Whitening" });
  });

  it("asks for lead permissions and the leadgen field only when SOCIAL_META_LEADS=1", () => {
    expect(socialScopes({})).not.toContain("leads_retrieval");
    expect(socialScopes({ SOCIAL_META_LEADS: "1" })).toEqual(expect.arrayContaining(["leads_retrieval", "pages_manage_ads"]));
    expect(socialPageWebhookFields({})).toEqual(["feed", "messages"]);
    expect(socialPageWebhookFields({ SOCIAL_META_LEADS: "1" })).toEqual(["feed", "messages", "leadgen"]);
  });

  it("subscribes Pages to leadgen when on", async () => {
    const r = await subscribeSocialWebhooks(run, subAccountId, { fetch: graph({ "POST 111/subscribed_apps": { success: true } }), appSecret: SECRET });
    expect(r.on).toBe(1);
    expect(calls.find((c) => c.path === "111/subscribed_apps")?.params.subscribed_fields).toBe("feed,messages,leadgen");
  });
});

describe("recording leads", () => {
  it("adds the contact, keeps the answers, fills fields, adds a note and starts the matching automations once", async () => {
    const any = await as(owner, (tx) => createWorkflow(tx, { agencyId, subAccountId, userId: owner }, "Any lead"));
    await as(owner, (tx) => saveWorkflow(tx, subAccountId, any, { name: "Any lead", trigger: { type: "facebook_lead_form", accountId: null, formIds: [] }, steps: [{ id: "a", type: "add_tag", tag: "fb-lead" }] }));
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, any, "active"));
    const other = await as(owner, (tx) => createWorkflow(tx, { agencyId, subAccountId, userId: owner }, "Other form"));
    await as(owner, (tx) => saveWorkflow(tx, subAccountId, other, { name: "Other form", trigger: { type: "facebook_lead_form", accountId: fb, formIds: ["5552"] }, steps: [{ id: "a", type: "add_tag", tag: "fb-lead-2" }] }));
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, other, "active"));

    const r = await deliver(leadgen("9001"), metaLead("9001", "priya@example.com"));
    expect(r).toEqual({ ok: true, recorded: 2 }); // both client accounts that connected the Page
    expect(calls.find((c) => c.path === "9001")?.params.access_token).toBe("page-token-111");

    const [lead] = await t.admin.select().from(socialLeads).where(eq(socialLeads.accountId, fb));
    expect(lead).toMatchObject({ leadgenId: "9001", formId: "5551", formName: "Free consult form", adId: "7001", adName: "Free consult ad", campaignName: "Winter", pageId: "111" });
    expect(lead!.submittedAt.toISOString()).toBe("2026-12-01T10:00:00.000Z");
    const [c] = await t.admin.select().from(contacts).where(eq(contacts.id, lead!.contactId));
    expect(c).toMatchObject({ firstName: "Priya", lastName: "Sharma Rao", email: "priya@example.com", phone: "+919876500000", source: "Facebook lead form: Free consult form" });
    expect(c!.customFields).toMatchObject({ city: "Pune", what_is_your_budget: "₹50,000" });
    const notes = await t.admin.select().from(contactNotes).where(eq(contactNotes.contactId, c!.id));
    expect(notes[0]!.body).toContain('Facebook lead form "Free consult form" on Smile Dental (ad: Free consult ad)');
    expect(notes[0]!.body).toContain("What is your budget?: ₹50,000");

    const runs = await t.admin.select().from(workflowEnrollments).where(eq(workflowEnrollments.contactId, c!.id));
    expect(runs.map((e) => e.workflowId)).toEqual([any]);
    expect(runs[0]!.context).toMatchObject({ lead: { form_id: "5551", form_name: "Free consult form", ad_name: "Free consult ad", leadgen_id: "9001" } });

    // Meta retries: nothing new.
    expect(await deliver(leadgen("9001"), metaLead("9001", "priya@example.com"))).toEqual({ ok: true, recorded: 0 });
    expect(await t.admin.select().from(socialLeads).where(eq(socialLeads.accountId, fb))).toHaveLength(1);

    // A lead on the other form matches the narrowed automation too (and finds the same contact by email).
    await deliver(leadgen("9002", "5552"), metaLead("9002", "priya@example.com", "5552"));
    const after = await t.admin.select().from(socialLeads).where(eq(socialLeads.accountId, fb));
    expect(after.map((l) => l.contactId)).toEqual([c!.id, c!.id]);
    expect((await t.admin.select().from(workflowEnrollments).where(eq(workflowEnrollments.workflowId, other))).map((e) => e.contactId)).toEqual([c!.id]);
  });

  it("ignores leads while turned off, wrong signatures, and leads without email or phone", async () => {
    delete process.env.SOCIAL_META_LEADS;
    expect(await deliver(leadgen("9101"), metaLead("9101", "off@example.com"))).toEqual({ ok: true, recorded: 0 });
    expect(calls).toHaveLength(0);
    process.env.SOCIAL_META_LEADS = "1";
    const raw = JSON.stringify(leadgen("9102"));
    expect(await handleSocialWebhook(run, raw, "sha256=bad", { fetch: graph(metaLead("9102", "x@example.com")), appSecret: SECRET })).toEqual({ ok: false, recorded: 0 });
    const noContact = { "GET 9103": { id: "9103", form_id: "5551", field_data: [{ name: "city", values: ["Pune"] }] }, "GET 5551": { name: "Free consult form" } };
    expect(await deliver(leadgen("9103"), noContact)).toEqual({ ok: true, recorded: 0 });
    expect(await t.admin.select().from(socialLeads).where(eq(socialLeads.leadgenId, "9103"))).toHaveLength(0);
    // Meta errors (e.g. a token without leads_retrieval) don't break the webhook.
    expect(await deliver(leadgen("9104"), {})).toEqual({ ok: true, recorded: 0 });
  });

  it("people with Contacts see the leads and forms; others and other accounts don't; merging keeps them", async () => {
    const forms = await as(owner, (tx) => listLeadForms(tx, subAccountId));
    expect([...forms].sort((a, b) => a.id.localeCompare(b.id))).toEqual([
      { id: "5551", name: "Free consult form", accountId: fb },
      { id: "5552", name: "Other form", accountId: fb },
    ]);
    expect(await as(owner, (tx) => listSocialLeads(tx, subAccountId, { formId: "5551" }))).toHaveLength(1);
    expect(await as(noContacts, (tx) => listSocialLeads(tx, subAccountId))).toHaveLength(0);
    expect(await as(noContacts, (tx) => listSocialLeads(tx, otherSub))).toHaveLength(0);
    // People can't write leads.
    const someone = (await as(owner, (tx) => listSocialLeads(tx, subAccountId)))[0]!.contactId;
    await expect(as(owner, (tx) => tx.insert(socialLeads).values({ agencyId, subAccountId, accountId: fb, contactId: someone, leadgenId: "1", formId: "1", pageId: "111" }))).rejects.toThrow();

    const lead = (await as(owner, (tx) => listSocialLeads(tx, subAccountId)))[0]!;
    const { id: keep } = await as(owner, (tx) => createContact(tx, { agencyId, subAccountId, userId: owner }, { firstName: "Keep", email: "keep@example.com" }));
    await as(owner, (tx) => mergeContacts(tx, keep, [lead.contactId]));
    expect((await t.admin.select().from(socialLeads).where(eq(socialLeads.accountId, fb))).every((l) => l.contactId === keep)).toBe(true);
    expect(await t.admin.select().from(socialLeads).where(eq(socialLeads.accountId, otherFb))).toHaveLength(2); // the other account's copies are untouched
  });
});
