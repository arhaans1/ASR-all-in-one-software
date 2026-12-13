import { opportunities, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  availableMergeTags,
  buildMergeContext,
  createAgency,
  createContact,
  createCustomField,
  createCustomFieldGroup,
  createCustomValue,
  createOpportunity,
  createSubAccount,
  deleteCustomField,
  deleteCustomValue,
  formatCustomValue,
  getBoard,
  listCustomFields,
  listCustomValues,
  listPipelineSummaries,
  listStages,
  parseCustomValues,
  renderTemplate,
  unknownTags,
  updateCustomField,
  updateCustomValue,
  updateOpportunity,
  locationMergeFields,
  STANDARD_CONTACT_TAGS,
} from "../src";

// Every account also has the tracking fields (T4, system fields); these tests are about people's own.
const ownFields = <T extends { isSystem: boolean }>(defs: T[]) => defs.filter((d) => !d.isSystem);

let t: TestDb;
let owner: string;
let member: string;
let agencyId: string;
let subAccountId: string;

const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const scope = () => ({ agencyId, subAccountId });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  member = await t.createUser("member@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Dr. Mehta Clinic" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: member, role: "user", modules: ["contacts"] });
});

afterAll(async () => {
  await t?.cleanup();
});

describe("new field types", () => {
  it("parses and formats every type", async () => {
    const groupId = await as(owner, (tx) => createCustomFieldGroup(tx, scope(), { name: "Qualification" }));
    const make = (label: string, type: Parameters<typeof createCustomField>[2]["type"], options?: string[]) =>
      as(owner, (tx) => createCustomField(tx, scope(), { label, type, options, groupId, placeholder: "e.g." }));
    await make("Notes", "textarea");
    await make("Alt email", "email");
    await make("Alt phone", "phone");
    await make("Budget", "monetary");
    await make("Services", "multi_select", ["Implants", "Braces", "Whitening"]);
    await make("Preferred time", "radio", ["Morning", "Evening"]);
    const defs = await as(owner, (tx) => listCustomFields(tx, subAccountId).then(ownFields));
    // The old folder text follows the group's name for one release.
    expect(defs.every((d) => d.groupId === groupId && d.folder === "Qualification" && d.placeholder === "e.g.")).toBe(true);

    const ok = parseCustomValues(defs, {
      notes: "Line 1\nLine 2",
      alt_email: "Priya@Example.com",
      alt_phone: "+91 98100-00001",
      budget: "₹1,25,000.50",
      services: "implants; Whitening",
      preferred_time: "evening",
    });
    expect(ok.errors).toEqual([]);
    expect(ok.set).toEqual({
      notes: "Line 1\nLine 2",
      alt_email: "priya@example.com",
      alt_phone: "+91 98100-00001",
      budget: 125000.5,
      services: ["Implants", "Whitening"],
      preferred_time: "Evening",
    });
    const bad = parseCustomValues(defs, { alt_email: "nope", alt_phone: "call me", services: "Implants, Botox", preferred_time: "Night" });
    expect(bad.errors).toHaveLength(4);
    expect(formatCustomValue({ type: "monetary" }, 125000.5)).toBe("₹1,25,000.50");
    expect(formatCustomValue({ type: "multi_select" }, ["Implants", "Whitening"])).toBe("Implants, Whitening");
  });

  it("choice fields need choices; group and placeholder can be edited", async () => {
    await expect(as(owner, (tx) => createCustomField(tx, scope(), { label: "Size", type: "radio", options: [] }))).rejects.toThrow("at least one choice");
    const [notes] = await as(owner, (tx) => listCustomFields(tx, subAccountId).then(ownFields));
    await as(owner, (tx) => updateCustomField(tx, subAccountId, notes!.id, { label: "Notes", groupId: null, placeholder: "Anything else?" }));
    const [after] = await as(owner, (tx) => listCustomFields(tx, subAccountId).then(ownFields));
    expect(after).toMatchObject({ groupId: null, folder: null, placeholder: "Anything else?" });
  });
});

describe("deal (opportunity) custom fields", () => {
  it("are separate from contact fields and stored on deals", async () => {
    // Same name as a contact field is fine: they belong to different records.
    await as(owner, (tx) => createCustomField(tx, scope(), { object: "opportunity", label: "Budget", type: "monetary" }));
    await as(owner, (tx) => createCustomField(tx, scope(), { object: "opportunity", label: "Close date", type: "date" }));
    const dealFields = await as(owner, (tx) => listCustomFields(tx, subAccountId, "opportunity"));
    expect(dealFields.map((f) => f.key)).toEqual(["budget", "close_date"]);

    const contact = await as(owner, (tx) => createContact(tx, { ...scope(), userId: owner }, { firstName: "Priya" }));
    const [p] = await as(owner, (tx) => listPipelineSummaries(tx, subAccountId));
    const [stage] = await as(owner, (tx) => listStages(tx, subAccountId, p!.id));
    const deal = await as(owner, (tx) =>
      createOpportunity(tx, { ...scope(), userId: owner }, { pipelineId: p!.id, stageId: stage!.id, contactId: contact.id, title: "Implants" }, {
        set: { budget: 90000 },
        clear: [],
      }),
    );
    await as(owner, (tx) =>
      updateOpportunity(tx, subAccountId, deal.id, { title: "Implants", value: 90000, contactId: contact.id, status: "open" }, { set: { close_date: "2026-12-20" }, clear: [] }),
    );
    const board = await as(owner, (tx) => getBoard(tx, subAccountId, p!.id));
    expect(board.flatMap((s) => s.opportunities)[0]?.customFields).toEqual({ budget: 90000, close_date: "2026-12-20" });

    // A team member without Opportunities can't see deal fields.
    expect(await as(member, (tx) => listCustomFields(tx, subAccountId, "opportunity"))).toEqual([]);

    // Deleting a deal field clears it from deals only.
    await as(owner, (tx) => deleteCustomField(tx, subAccountId, dealFields[0]!.id));
    const [row] = await t.admin.select({ cf: opportunities.customFields }).from(opportunities).where(eq(opportunities.id, deal.id));
    expect(row?.cf).toEqual({ close_date: "2026-12-20" });
    expect((await as(owner, (tx) => listCustomFields(tx, subAccountId).then(ownFields))).some((f) => f.key === "budget")).toBe(true);
  });
});

describe("custom values and merge tags", () => {
  it("admins manage custom values; keys stay stable", async () => {
    const id = await as(owner, (tx) => createCustomValue(tx, scope(), { name: "Booking link", value: "https://cal.example/mehta", folder: "Links" }));
    await as(owner, (tx) => createCustomValue(tx, scope(), { name: "Support phone", value: "+91 22 4000 1234" }));
    await expect(as(owner, (tx) => createCustomValue(tx, scope(), { name: "booking link", value: "x" }))).rejects.toThrow("already exists");
    await expect(as(member, (tx) => createCustomValue(tx, scope(), { name: "Mine", value: "x" }))).rejects.toThrow("Only admins");
    await as(owner, (tx) => updateCustomValue(tx, subAccountId, id, { name: "Book a visit", value: "https://cal.example/mehta-new" }));
    await expect(as(owner, (tx) => updateCustomValue(tx, subAccountId, id, { name: "SUPPORT PHONE", value: "x" }))).rejects.toThrow("already exists");
    await as(owner, (tx) => updateCustomValue(tx, subAccountId, id, { name: "book a visit", value: "https://cal.example/mehta-new" })); // its own name, other capitals
    await as(owner, (tx) => updateCustomValue(tx, subAccountId, id, { name: "Book a visit", value: "https://cal.example/mehta-new" }));
    const values = await as(member, (tx) => listCustomValues(tx, subAccountId));
    expect(values.map((v) => [v.key, v.name, v.value])).toEqual([
      ["booking_link", "Book a visit", "https://cal.example/mehta-new"], // folder "Links"
      ["support_phone", "Support phone", "+91 22 4000 1234"], // no folder: listed after folders
    ]);
    const temp = await as(owner, (tx) => createCustomValue(tx, scope(), { name: "Temp", value: "" }));
    await as(owner, (tx) => deleteCustomValue(tx, subAccountId, temp));
  });

  it("renders templates with contact fields, custom values, fallbacks and dates", async () => {
    const values = await as(owner, (tx) => listCustomValues(tx, subAccountId));
    const fields = await as(owner, (tx) => listCustomFields(tx, subAccountId).then(ownFields));
    const ctx = buildMergeContext({
      contact: { firstName: "Priya", lastName: "Sharma", email: "priya@example.com", phone: "+91 98100 00001", companyName: null, customFields: { services: ["Implants"] } },
      contactFields: fields,
      values,
      locationName: "Dr. Mehta Clinic",
      agencyName: "ASR",
    });
    const out = renderTemplate(
      "Hi {{contact.first_name}}, thanks for asking about {{ contact.services }}. Book: {{custom_values.booking_link}} " +
        "or call {{custom_values.support_phone}}. {{contact.company_name | \"No company\"}} · {{location.name}} · {{unknown.tag}}·{{right_now.year}}",
      { ...ctx, now: new Date("2026-11-30T10:00:00Z") },
    );
    expect(out).toBe(
      "Hi Priya, thanks for asking about Implants. Book: https://cal.example/mehta-new or call +91 22 4000 1234. No company · Dr. Mehta Clinic · ·2026",
    );
    expect(renderTemplate("Hi {{contact.first_name | there}}!", {})).toBe("Hi there!");
    const known = new Set(availableMergeTags(fields, values).map((t) => t.tag));
    expect(unknownTags("{{contact.first_name}} {{custom_values.nope}} {{right_now.date}}", known)).toEqual(["custom_values.nope"]);
  });

  it("fills {{location.phone}} and {{location.address}} from Settings → Account, and lists them in the merge-field picker", () => {
    const ctx = buildMergeContext({ contact: { firstName: "Priya", lastName: null, email: null, phone: null, companyName: null, customFields: {} }, contactFields: [], values: [], locationName: "Dr. Mehta Clinic", locationPhone: "+91 22 4000 1234", locationAddress: "12 MG Road, Bengaluru" });
    expect(renderTemplate("{{location.name}} · {{location.phone}} · {{location.address}}", ctx)).toBe("Dr. Mehta Clinic · +91 22 4000 1234 · 12 MG Road, Bengaluru");
    // Not set yet: the fallback, or empty.
    const none = buildMergeContext({ contact: { firstName: "Priya", lastName: null, email: null, phone: null, companyName: null, customFields: {} }, contactFields: [], values: [], locationName: "Dr. Mehta Clinic" });
    expect(renderTemplate("Call {{location.phone | \"us\"}}{{location.address}}", none)).toBe("Call us");
    expect(locationMergeFields("Clinic", "  ", null)).toEqual({ name: "Clinic", phone: undefined, address: undefined });
    const tags = STANDARD_CONTACT_TAGS.map((t) => t.tag);
    expect(tags).toEqual(expect.arrayContaining(["location.name", "location.phone", "location.address"]));
  });

  it("fills {{right_now.*}} in the account's time zone, not the server's UTC (India's when none is set)", () => {
    // 1:30 am on Sunday 6 Dec in India is still Saturday 5 Dec in UTC and in Los Angeles.
    const now = new Date("2026-12-05T20:00:00Z");
    const tags = "{{right_now.date}} · {{right_now.day_of_week}} · {{right_now.month_name}} {{right_now.year}} · {{right_now.time}}";
    expect(renderTemplate(tags, { now })).toBe("06/12/2026 · Sunday · December 2026 · 1:30 am");
    expect(renderTemplate(tags, { now, timeZone: "Asia/Kolkata" })).toBe("06/12/2026 · Sunday · December 2026 · 1:30 am");
    expect(renderTemplate(tags, { now, timeZone: "America/Los_Angeles" })).toBe("05/12/2026 · Saturday · December 2026 · 12:00 pm");
    // New Year's Eve in Los Angeles, already 1 January in India.
    expect(renderTemplate("{{right_now.year}}", { now: new Date("2027-01-01T03:00:00Z"), timeZone: "America/Los_Angeles" })).toBe("2026");
    expect(renderTemplate("{{right_now.date}}", { now, timeZone: "Not/AZone" })).toBe("06/12/2026");
  });
});
