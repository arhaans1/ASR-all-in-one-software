import { contacts, opportunities, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  canExportDeals,
  canImportContacts,
  createAgency,
  createCustomField,
  createOpportunity,
  createPipeline,
  createSubAccount,
  dealTable,
  exportOpportunities,
  importOpportunities,
  listCustomFields,
  listPipelinesWithStages,
  parseDealValue,
  toCsv,
} from "../src";

let t: TestDb;
let owner: string;
let member: string;
let agencyId: string;
let subAccountId: string;
let sales: { id: string; name: string; stages: { id: string; name: string }[] };
let renewals: { id: string; name: string; stages: { id: string; name: string }[] };
let priya: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  member = await t.createUser("member@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
  // A team member with Opportunities but not Contacts.
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: member, role: "user", modules: ["opportunities"] });
  await as(owner, (tx) => createPipeline(tx, scope(), { name: "Sales", stages: ["New", "Booked", "Paid"] }));
  await as(owner, (tx) => createPipeline(tx, scope(), { name: "Renewals", stages: ["Due"] }));
  const ps = await as(owner, (tx) => listPipelinesWithStages(tx, subAccountId));
  sales = ps.find((p) => p.name === "Sales")!;
  renewals = ps.find((p) => p.name === "Renewals")!;
  await as(owner, (tx) => createCustomField(tx, { agencyId, subAccountId }, { object: "opportunity", label: "Lead source", type: "text" }));
  const [c] = await t.admin
    .insert(contacts)
    .values({ agencyId, subAccountId, firstName: "Priya", lastName: "Sharma", email: "priya@example.com", phone: "+919810000001" })
    .returning({ id: contacts.id });
  priya = c!.id;
  await as(owner, (tx) => createOpportunity(tx, scope(), { contactId: priya, pipelineId: sales.id, stageId: sales.stages[1]!.id, title: "Website", value: 45000 }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("deal import", () => {
  it("parse amounts", () => {
    expect(parseDealValue("₹1,25,000.50")).toBe(125000.5);
    expect(parseDealValue("Rs. 500")).toBe(500);
    expect(parseDealValue("")).toBe(0);
    expect(parseDealValue("ten")).toBeNull();
  });

  it("match contacts by email or phone, add missing ones, pick stages by name and report bad rows", async () => {
    const res = await as(owner, (tx) =>
      importOpportunities(
        tx,
        scope(),
        [
          // Priya by phone typed without the country code: a second deal for her.
          { line: 2, title: "Ads retainer", phone: "98100 00001", stage: "paid", status: "Won", value: "₹60,000", custom: { lead_source: "Referral" } },
          // A new contact; no stage → the first stage; named after the contact.
          { line: 3, fullName: "Rahul Verma", email: "Rahul@Example.com", value: "12000" },
          // The same new contact again (by email): no second contact.
          { line: 4, title: "Upsell", email: "rahul@example.com", status: "lost", lostReason: "Budget" },
          { line: 5, title: "Bad stage", email: "priya@example.com", stage: "Closed" },
          { line: 6, title: "Bad status", email: "priya@example.com", status: "maybe" },
          { line: 7, title: "Bad value", email: "priya@example.com", value: "lots" },
          { line: 8, title: "No contact" },
          { line: 9 }, // blank line
        ],
        { pipelineId: sales.id, addTags: ["deal-import"] },
      ),
    );
    expect(res).toMatchObject({ created: 3, updated: 0, skipped: 1, contactsCreated: 1 });
    expect(res.errors).toEqual([
      { line: 5, message: 'Sales has no stage called "Closed".' },
      { line: 6, message: 'Status "maybe" isn\'t one of open, won, lost or abandoned.' },
      { line: 7, message: '"lots" isn\'t an amount.' },
      { line: 8, message: "Add at least a name, email or phone" },
    ]);

    const rows = await as(owner, (tx) => exportOpportunities(tx, subAccountId, { pipelineId: sales.id }));
    const byTitle = Object.fromEntries(rows.map((r) => [r.title, r]));
    expect(byTitle["Ads retainer"]).toMatchObject({ stage: "Paid", status: "won", value: 60000, contactName: "Priya Sharma", customFields: { lead_source: "Referral" } });
    expect(byTitle["Rahul Verma"]).toMatchObject({ stage: "New", status: "open", value: 12000, email: "rahul@example.com" });
    expect(byTitle.Upsell).toMatchObject({ status: "lost", lostReason: "Budget", contactName: "Rahul Verma" });
    const [rahul] = await t.admin.select().from(contacts).where(eq(contacts.email, "rahul@example.com"));
    expect(rahul).toMatchObject({ firstName: "Rahul", lastName: "Verma", tags: ["deal-import"], source: "Deal import" });
  });

  it("skip or update a deal with the same name for the same contact in the pipeline", async () => {
    const row = { line: 2, title: "website", email: "priya@example.com", stage: "Paid", value: "50000" };
    const skipped = await as(owner, (tx) => importOpportunities(tx, scope(), [row], { pipelineId: sales.id }));
    expect(skipped).toMatchObject({ created: 0, skipped: 1 });

    const updated = await as(owner, (tx) => importOpportunities(tx, scope(), [row], { pipelineId: sales.id, onDuplicate: "update" }));
    expect(updated).toMatchObject({ created: 0, updated: 1 });
    const [deal] = await t.admin.select().from(opportunities).where(eq(opportunities.title, "Website"));
    expect(deal).toMatchObject({ value: "50000.00", stageId: sales.stages[2]!.id, status: "open" });

    // Another pipeline is a different deal.
    const other = await as(owner, (tx) => importOpportunities(tx, scope(), [{ ...row, stage: "" }], { pipelineId: renewals.id }));
    expect(other).toMatchObject({ created: 1 });
  });

  it("don't add contacts when turned off or when the person can't import contacts", async () => {
    const off = await as(owner, (tx) => importOpportunities(tx, scope(), [{ line: 2, title: "X", email: "new@example.com" }], { pipelineId: sales.id, createContacts: false }));
    expect(off.errors).toEqual([{ line: 2, message: "No contact has this email or phone." }]);

    expect(await as(member, (tx) => canImportContacts(tx, subAccountId))).toBe(false);
    const memberScope = { agencyId, subAccountId, userId: member };
    const res = await as(member, (tx) => importOpportunities(tx, memberScope, [{ line: 2, title: "Y", email: "new@example.com" }], { pipelineId: sales.id }));
    expect(res).toMatchObject({ created: 0, contactsCreated: 0 });
    expect(res.errors).toEqual([{ line: 2, message: "No contact has this email or phone, and you can't add contacts." }]);
  });

  it("refuse a pipeline from elsewhere", async () => {
    await expect(as(owner, (tx) => importOpportunities(tx, scope(), [], { pipelineId: "00000000-0000-4000-8000-000000000000" }))).rejects.toThrow("That pipeline doesn't exist here.");
  });
});

describe("deal export", () => {
  it("export by pipeline and status as CSV rows, with deal fields", async () => {
    expect(await as(owner, (tx) => canExportDeals(tx, subAccountId))).toBe(true);
    const won = await as(owner, (tx) => exportOpportunities(tx, subAccountId, { pipelineId: sales.id, status: "won" }));
    expect(won.map((r) => r.title)).toEqual(["Ads retainer"]);
    const all = await as(owner, (tx) => exportOpportunities(tx, subAccountId));
    // Pipelines in order, then stages in order.
    expect(all.map((r) => `${r.pipeline}/${r.stage}`)).toEqual(["Sales/New", "Sales/New", "Sales/Paid", "Sales/Paid", "Renewals/Due"]);

    const fields = await as(owner, (tx) => listCustomFields(tx, subAccountId, "opportunity"));
    const table = dealTable(won, fields, "Asia/Kolkata");
    expect(table[0]).toEqual(["Deal name", "Pipeline", "Stage", "Status", "Value", "Currency", "Lost reason", "Contact name", "Email", "Phone", "Company", "Owner", "Lead source", "Created", "Updated"]);
    expect(table[1]!.slice(0, 13)).toEqual(["Ads retainer", "Sales", "Paid", "Won", 60000, "INR", null, "Priya Sharma", "priya@example.com", "+919810000001", null, "owner", "Referral"]);
    expect(toCsv(table)).toContain('"Ads retainer",Sales,Paid,Won,60000,INR,,Priya Sharma,priya@example.com,+919810000001,,owner,Referral'.replace(/"/g, ""));
  });

  it("only export deals the person can see, and only with Export contacts", async () => {
    expect(await as(member, (tx) => canExportDeals(tx, subAccountId))).toBe(false);
    // Without Contacts the contact columns are empty.
    const rows = await as(member, (tx) => exportOpportunities(tx, subAccountId, { pipelineId: sales.id, status: "won" }));
    expect(rows[0]).toMatchObject({ title: "Ads retainer", contactName: "", email: null });
  });
});
