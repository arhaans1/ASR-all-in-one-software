import { withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  answerToCustomValue,
  createAgency,
  createContact,
  createCustomField,
  createSubAccount,
  fieldTypeLabel,
  formatCustomValue,
  getContact,
  importContacts,
  listCustomFields,
  parseCustomValues,
  updateContactCustomFields,
} from "../src";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
});
afterAll(async () => {
  await t?.cleanup();
});

const def = { id: "", object: "contact" as const, key: "branches", label: "Branches", type: "list" as const, options: [], groupId: null, folder: null, placeholder: null, position: 0, isSystem: false, readOnly: false };

describe("Text-box list custom fields", () => {
  it("keeps one entry per line (or semicolon), without blanks or repeats", () => {
    expect(fieldTypeLabel("list")).toBe("Text-box list");
    expect(parseCustomValues([def], { branches: " Anna Nagar \n\nT. Nagar\nAnna Nagar; Velachery " })).toEqual({
      set: { branches: ["Anna Nagar", "T. Nagar", "Velachery"] },
      clear: [],
      errors: [],
    });
    expect(parseCustomValues([def], { branches: "  \n " })).toEqual({ set: {}, clear: ["branches"], errors: [] });
    expect(parseCustomValues([def], { branches: Array.from({ length: 21 }, (_, i) => `Branch ${i}`).join("\n") }).errors).toEqual(["Branches: up to 20 entries"]);
    expect(parseCustomValues([def], { branches: "x".repeat(501) }).errors).toEqual(["Branches: keep each entry to 500 characters"]);
  });

  it("shows entries with commas and keeps form answers", () => {
    expect(formatCustomValue({ type: "list" }, ["Anna Nagar", "T. Nagar"])).toBe("Anna Nagar, T. Nagar");
    expect(answerToCustomValue({ type: "list" }, "Mylapore\nAdyar\nMylapore")).toEqual(["Mylapore", "Adyar"]);
    expect(answerToCustomValue({ type: "list" }, " ")).toBeNull();
  });

  it("is created, saved on contacts and imported from CSV", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    await as(owner, (tx) => createCustomField(tx, { agencyId, subAccountId }, { label: "Branches", type: "list" }));
    const defs = (await as(owner, (tx) => listCustomFields(tx, subAccountId))).filter((d) => !d.isSystem);
    expect(defs.map((d) => [d.key, d.type, d.options])).toEqual([["branches", "list", []]]);

    const c = await as(owner, (tx) => createContact(tx, scope, { firstName: "Priya" }, parseCustomValues(defs, { branches: "Anna Nagar\nAdyar" })));
    expect((await as(owner, (tx) => getContact(tx, subAccountId, c.id)))?.customFields).toEqual({ branches: ["Anna Nagar", "Adyar"] });
    await as(owner, (tx) => updateContactCustomFields(tx, subAccountId, c.id, parseCustomValues(defs, { branches: "Velachery" })));
    expect((await as(owner, (tx) => getContact(tx, subAccountId, c.id)))?.customFields).toEqual({ branches: ["Velachery"] });

    const r = await as(owner, (tx) =>
      importContacts(tx, scope, [{ line: 2, phone: "+919800011122", firstName: "Kiran", custom: { branches: "Mylapore; Adyar" } }], { onDuplicate: "skip" }),
    );
    expect(r).toMatchObject({ created: 1, errors: [] });
  });
});
