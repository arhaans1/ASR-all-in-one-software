import { contacts, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  bulkAddTag,
  bulkDeleteContacts,
  bulkRemoveTag,
  createAgency,
  createContact,
  createCustomField,
  createSubAccount,
  deleteContact,
  deleteCustomField,
  exportContacts,
  fieldKey,
  formatCustomValue,
  getContact,
  importContacts,
  listContacts,
  listCustomFields,
  listTags,
  parseCustomValues,
  parseDate,
  toCsv,
  updateContact,
  updateContactField,
  updateCustomField,
} from "../src";
import { TYPED_PHONE_ERROR, typedPhoneError } from "../src/phone-typed";

// Every account also has the tracking fields (T4, system fields); these tests are about people's own.
const ownFields = <T extends { isSystem: boolean }>(defs: T[]) => defs.filter((d) => !d.isSystem);

let t: TestDb;
let owner: string;
let member: string;
let agencyId: string;
let subAccountId: string;

const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  member = await t.createUser("member@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: member, role: "user", modules: ["contacts"] });
});

afterAll(async () => {
  await t?.cleanup();
});

describe("typed phone numbers", () => {
  it("takes digits, spaces, +, - and brackets with 7 to 15 digits", () => {
    for (const ok of ["", null, undefined, "+91 98100 00000", "098450-55555", "+1 (415) 555-0123", "2345678"]) expect(typedPhoneError(ok)).toBeNull();
    for (const bad of ["xyzphone", "abcdef", "98100 00000 x", "12345", "()", "+12345678901234567"]) expect(typedPhoneError(bad)).toBe(TYPED_PHONE_ERROR);
  });

  it("are checked on create and edit; one saved before stays while other details change", async () => {
    await expect(as(owner, (tx) => createContact(tx, scope(), { firstName: "Letters", phone: "xyzphone" }))).rejects.toThrow(TYPED_PHONE_ERROR);
    const c = await as(owner, (tx) => createContact(tx, scope(), { firstName: "Typed", phone: "+91 98100 12121" }));
    expect(c.phone).toBe("+919810012121");
    const save = (firstName: string, phone: string | null) => as(owner, (tx) => updateContact(tx, subAccountId, c.id, { firstName, phone }));
    await expect(save("Typed", "abcdef")).rejects.toThrow(TYPED_PHONE_ERROR);
    await expect(as(owner, (tx) => updateContactField(tx, subAccountId, c.id, "phone", "abcdef"))).rejects.toThrow(TYPED_PHONE_ERROR);

    await t.admin.update(contacts).set({ phone: "abcdef" }).where(eq(contacts.id, c.id));
    expect(await save("Renamed", "abcdef")).toMatchObject({ firstName: "Renamed", phone: "abcdef" });
    expect(await as(owner, (tx) => updateContactField(tx, subAccountId, c.id, "firstName", "Again"))).toMatchObject({ value: "Again" });
    await expect(save("Renamed", "xyzphone")).rejects.toThrow(TYPED_PHONE_ERROR);
    expect(await as(owner, (tx) => updateContactField(tx, subAccountId, c.id, "phone", ""))).toMatchObject({ value: "" });
    await as(owner, (tx) => deleteContact(tx, subAccountId, c.id));
  });
});

describe("custom fields", () => {
  it("admins define fields; keys are stable and unique", async () => {
    await as(owner, (tx) => createCustomField(tx, { agencyId, subAccountId }, { label: "Budget (₹)", type: "number" }));
    await as(owner, (tx) => createCustomField(tx, { agencyId, subAccountId }, { label: "Lead stage", type: "select", options: ["Cold", "Warm", "Hot", "Warm"] }));
    await as(owner, (tx) => createCustomField(tx, { agencyId, subAccountId }, { label: "Next call", type: "date" }));
    await as(owner, (tx) => createCustomField(tx, { agencyId, subAccountId }, { label: "Paid", type: "checkbox" }));
    const defs = await as(member, (tx) => listCustomFields(tx, subAccountId).then(ownFields));
    expect(defs.map((d) => [d.key, d.type])).toEqual([
      ["budget", "number"],
      ["lead_stage", "select"],
      ["next_call", "date"],
      ["paid", "checkbox"],
    ]);
    expect(defs[1]!.options).toEqual(["Cold", "Warm", "Hot"]);
    await expect(as(owner, (tx) => createCustomField(tx, { agencyId, subAccountId }, { label: "budget (₹)", type: "text" }))).rejects.toThrow("already exists");
    await expect(as(owner, (tx) => createCustomField(tx, { agencyId, subAccountId }, { label: "Size", type: "select", options: [] }))).rejects.toThrow("at least one choice");
  });

  it("team members can read but not change them", async () => {
    await expect(as(member, (tx) => createCustomField(tx, { agencyId, subAccountId }, { label: "Mine", type: "text" }))).rejects.toThrow("Only admins");
  });

  it("parses typed values and reports bad ones", async () => {
    const defs = await as(owner, (tx) => listCustomFields(tx, subAccountId).then(ownFields));
    const r = parseCustomValues(defs, { budget: "₹1,50,000", lead_stage: "hot", next_call: "05/12/2026", paid: "Yes", unknown: "x" });
    expect(r).toEqual({ set: { budget: 150000, lead_stage: "Hot", next_call: "2026-12-05", paid: true }, clear: [], errors: [] });
    const bad = parseCustomValues(defs, { budget: "lots", lead_stage: "Frozen", next_call: "31/02/2026", paid: "" });
    expect(bad.errors).toHaveLength(3);
    expect(bad.set).toEqual({ paid: false });
    expect(parseCustomValues(defs, { budget: "" }).clear).toEqual(["budget"]);
    expect(parseDate("2026-02-29")).toBeNull();
    expect(fieldKey("  Customer's #1 Goal! ")).toBe("customer_s_1_goal");
    expect(formatCustomValue(defs[2]!, "2026-12-05")).toBe("05/12/2026");
  });

  it("values are saved on contacts, and deleting a field removes its values", async () => {
    const c = await as(owner, (tx) => createContact(tx, scope(), { firstName: "Priya" }, { set: { budget: 1000, paid: true }, clear: [] }));
    await as(owner, (tx) => updateContact(tx, subAccountId, c.id, { firstName: "Priya" }, { set: { budget: 2000 }, clear: ["paid"] }));
    expect((await as(owner, (tx) => getContact(tx, subAccountId, c.id)))?.customFields).toEqual({ budget: 2000 });

    const [budget] = await as(owner, (tx) => listCustomFields(tx, subAccountId).then(ownFields));
    await as(owner, (tx) => updateCustomField(tx, subAccountId, budget!.id, { label: "Monthly budget" }));
    expect((await as(owner, (tx) => listCustomFields(tx, subAccountId).then(ownFields)))[0]).toMatchObject({ key: "budget", label: "Monthly budget" });
    await as(owner, (tx) => deleteCustomField(tx, subAccountId, budget!.id));
    expect((await as(owner, (tx) => getContact(tx, subAccountId, c.id)))?.customFields).toEqual({});
    await as(owner, (tx) => createCustomField(tx, { agencyId, subAccountId }, { label: "Budget", type: "number" }));
  });
});

describe("import", () => {
  it("creates contacts, splits full names, adds tags and custom values, and reports bad rows", async () => {
    const r = await as(owner, (tx) =>
      importContacts(
        tx,
        scope(),
        [
          { line: 2, fullName: "Rahul Kumar Verma", email: "RAHUL@example.com", phone: "+919810000002", tags: "lead; webinar", custom: { budget: "25,000", lead_stage: "warm" } },
          { line: 3, firstName: "Anita", companyName: "Anita Foods", email: "anita@example.com" },
          { line: 4, firstName: "Bad", email: "not-an-email" },
          { line: 5, firstName: "Badder", custom: { lead_stage: "Frozen" } },
          { line: 6 },
          { line: 7, firstName: "Rahul again", email: "rahul@example.com" },
        ],
        { onDuplicate: "skip", addTags: ["imported"] },
      ),
    );
    expect(r).toEqual({
      created: 2,
      updated: 0,
      skipped: 2, // the blank row and the duplicate email within the file
      errors: [
        { line: 4, message: "Enter a valid email" },
        { line: 5, message: 'Lead stage: "Frozen" isn\'t one of the choices' },
      ],
    });
    const { rows } = await as(owner, (tx) => listContacts(tx, subAccountId, { q: "rahul" }));
    expect(rows[0]).toMatchObject({
      firstName: "Rahul",
      lastName: "Kumar Verma",
      email: "rahul@example.com",
      tags: ["lead", "webinar", "imported"],
      customFields: { budget: 25000, lead_stage: "Warm" },
    });
  });

  it("update mode fills in new details without erasing existing ones", async () => {
    const r = await as(owner, (tx) =>
      importContacts(tx, scope(), [{ line: 2, email: "rahul@example.com", companyName: "Verma & Sons", tags: "vip", custom: { lead_stage: "Hot" } }], {
        onDuplicate: "update",
      }),
    );
    expect(r).toMatchObject({ created: 0, updated: 1, skipped: 0 });
    const { rows } = await as(owner, (tx) => listContacts(tx, subAccountId, { q: "rahul" }));
    expect(rows[0]).toMatchObject({
      firstName: "Rahul",
      phone: "+919810000002",
      companyName: "Verma & Sons",
      tags: ["imported", "lead", "vip", "webinar"],
      customFields: { budget: 25000, lead_stage: "Hot" },
    });
  });
});

describe("tags and bulk actions", () => {
  it("lists tags with counts and filters by tag", async () => {
    const tags = await as(member, (tx) => listTags(tx, subAccountId));
    expect(tags).toEqual(
      expect.arrayContaining([
        { tag: "imported", count: 2 },
        { tag: "vip", count: 1 },
      ]),
    );
    const vip = await as(member, (tx) => listContacts(tx, subAccountId, { tag: "vip" }));
    expect(vip.rows.map((r) => r.email)).toEqual(["rahul@example.com"]);
  });

  it("adds and removes a tag on many contacts at once, without duplicating it", async () => {
    const { rows } = await as(member, (tx) => listContacts(tx, subAccountId, { tag: "imported" }));
    const ids = rows.map((r) => r.id);
    expect(await as(member, (tx) => bulkAddTag(tx, subAccountId, ids, "newsletter"))).toBe(2);
    expect(await as(member, (tx) => bulkAddTag(tx, subAccountId, ids, "newsletter"))).toBe(0);
    expect((await as(member, (tx) => listContacts(tx, subAccountId, { tag: "newsletter" }))).total).toBe(2);
    expect(await as(member, (tx) => bulkRemoveTag(tx, subAccountId, ids, "newsletter"))).toBe(2);
    expect((await as(member, (tx) => listContacts(tx, subAccountId, { tag: "newsletter" }))).total).toBe(0);
    // Tags ignore case: "Newsletter" doesn't add a second copy of "newsletter", and removing "NEWSLETTER" removes it.
    await as(member, (tx) => bulkAddTag(tx, subAccountId, ids, "newsletter"));
    expect(await as(member, (tx) => bulkAddTag(tx, subAccountId, ids, "Newsletter"))).toBe(0);
    expect(await as(member, (tx) => bulkRemoveTag(tx, subAccountId, ids, "NEWSLETTER"))).toBe(2);
    const after = await as(member, (tx) => listContacts(tx, subAccountId, { tag: "imported" }));
    expect(after.rows.every((r) => !r.tags.some((x) => x.toLowerCase() === "newsletter"))).toBe(true);
    await expect(as(member, (tx) => bulkAddTag(tx, subAccountId, [], "x"))).rejects.toThrow();
  });

  it("deletes selected contacts only in this account", async () => {
    const other = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Other" }));
    const stranger = await as(owner, (tx) => createContact(tx, { agencyId, subAccountId: other, userId: owner }, { firstName: "Elsewhere" }));
    const temp = await as(owner, (tx) => createContact(tx, scope(), { firstName: "Temp" }));
    expect(await as(owner, (tx) => bulkDeleteContacts(tx, subAccountId, [temp.id, stranger.id]))).toBe(1);
    expect(await as(owner, (tx) => getContact(tx, other, stranger.id))).not.toBeNull();
  });
});

describe("export", () => {
  it("exports matching contacts", async () => {
    const all = await as(member, (tx) => exportContacts(tx, subAccountId));
    const vip = await as(member, (tx) => exportContacts(tx, subAccountId, { tag: "vip" }));
    expect(all.length).toBeGreaterThan(vip.length);
    expect(vip.map((c) => c.email)).toEqual(["rahul@example.com"]);
  });

  it("writes safe CSV", () => {
    const csv = toCsv([
      ["Name", "Notes", "Phone", "Amount"],
      ['Priya "PS" Sharma', "=HYPERLINK(\"http://evil\")", "+91 98100 00001", -12.5],
      ["Line\nbreak", "@SUM(A1)", "-", null],
    ]);
    expect(csv.split("\r\n")[1]).toBe('"Priya ""PS"" Sharma","\'=HYPERLINK(""http://evil"")",+91 98100 00001,-12.5');
    expect(csv).toContain('"Line\nbreak",\'@SUM(A1),-,');
  });
});
