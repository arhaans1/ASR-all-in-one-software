import { customObjectRecordContacts, customObjectRecords, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  contactObjectRecords,
  createAgency,
  createContact,
  createCustomObject,
  createObjectRecord,
  createSubAccount,
  deleteContact,
  deleteCustomObject,
  deleteObjectRecord,
  getCustomObject,
  getObjectRecord,
  linkRecordContacts,
  listCustomObjects,
  listObjectRecords,
  setCustomObjectFields,
  unlinkRecordContact,
  updateCustomObject,
  updateObjectRecord,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let member: string;
let agencyId: string;
let subAccountId: string;
let otherSub: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const scope = (sub = subAccountId) => ({ agencyId, subAccountId: sub });
const contact = (firstName: string, sub = subAccountId) =>
  as(owner, (tx) => createContact(tx, { agencyId, subAccountId: sub, userId: owner }, { firstName })).then((c) => c.id);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  member = await t.createUser("member@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Realty" }));
  otherSub = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Gym" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: member, role: "user", modules: ["contacts"] });
});
afterAll(async () => {
  await t?.cleanup();
});

describe("custom objects", () => {
  it("admins define an object with fields; field keys stay put and types can't change", async () => {
    const id = await as(owner, (tx) =>
      createCustomObject(tx, scope(), {
        name: "Property",
        pluralName: "Properties",
        primaryLabel: "Address",
        fields: [
          { label: "Price", type: "monetary" },
          { label: "Bedrooms", type: "number" },
          { label: "Status", type: "select", options: ["For sale", "Sold", "For sale"] },
        ],
      }),
    );
    const o = (await as(owner, (tx) => getCustomObject(tx, subAccountId, "property")))!;
    expect(o.id).toBe(id);
    expect(o.fields).toEqual([
      { key: "price", label: "Price", type: "monetary", options: [] },
      { key: "bedrooms", label: "Bedrooms", type: "number", options: [] },
      { key: "status", label: "Status", type: "select", options: ["For sale", "Sold"] },
    ]);

    // Renaming keeps the key; a new field with a taken key gets its own.
    const fields = await as(owner, (tx) =>
      setCustomObjectFields(tx, subAccountId, id, [
        { key: "price", label: "Asking price", type: "monetary" },
        { key: "status", label: "Status", type: "select", options: ["For sale", "Sold", "Rented"] },
        { label: "Price", type: "text" },
      ]),
    );
    expect(fields.map((f) => [f.key, f.label])).toEqual([
      ["price", "Asking price"],
      ["status", "Status"],
      ["price_2", "Price"],
    ]);
    await expect(as(owner, (tx) => setCustomObjectFields(tx, subAccountId, id, [{ key: "price", label: "Price", type: "text" }]))).rejects.toThrow("can't change type");
    await expect(as(owner, (tx) => setCustomObjectFields(tx, subAccountId, id, [{ label: "A", type: "select" }]))).rejects.toThrow("at least one choice");
    await expect(
      as(owner, (tx) => setCustomObjectFields(tx, subAccountId, id, [{ label: "Same", type: "text" }, { label: "same", type: "number" }])),
    ).rejects.toThrow("its own name");

    // Unique names and keys per account; another account can reuse them.
    await expect(as(owner, (tx) => createCustomObject(tx, scope(), { name: "property", pluralName: "Props" }))).rejects.toThrow("already an object");
    const gym = await as(owner, (tx) => createCustomObject(tx, scope(otherSub), { name: "Property", pluralName: "Properties" }));
    expect((await as(owner, (tx) => getCustomObject(tx, otherSub, gym)))!.key).toBe("property");

    await as(owner, (tx) => updateCustomObject(tx, subAccountId, id, { name: "Listing", pluralName: "Listings", primaryLabel: "Address" }));
    expect((await as(owner, (tx) => listCustomObjects(tx, subAccountId))).map((x) => [x.key, x.pluralName, x.records])).toEqual([["property", "Listings", 0]]);
  });

  it("records hold typed values, link to contacts, and show on the contact", async () => {
    const o = (await as(owner, (tx) => getCustomObject(tx, subAccountId, "property")))!;
    const asha = await contact("Asha");
    const bala = await contact("Bala");
    const gymPerson = await contact("Gym person", otherSub);

    const id = await as(owner, (tx) =>
      createObjectRecord(tx, scope(), o.id, { name: "12 MG Road", values: { price: "₹45,00,000", Status: "For sale" }, contactIds: [asha] }),
    );
    let r = (await as(owner, (tx) => getObjectRecord(tx, subAccountId, id)))!;
    expect(r.values).toEqual({ price: 4_500_000, status: "For sale" });
    expect(r.contacts.map((c) => c.name)).toEqual(["Asha"]);

    await expect(as(owner, (tx) => updateObjectRecord(tx, subAccountId, id, { values: { status: "Demolished" } }))).rejects.toThrow("Status");
    await expect(as(owner, (tx) => updateObjectRecord(tx, subAccountId, id, { values: { colour: "red" } }))).rejects.toThrow("no field called");
    await as(owner, (tx) => updateObjectRecord(tx, subAccountId, id, { values: { status: "Sold", price: "" } }));
    r = (await as(owner, (tx) => getObjectRecord(tx, subAccountId, id)))!;
    expect(r.values).toEqual({ status: "Sold" });
    expect(r.name).toBe("12 MG Road");

    // Linking skips repeats and contacts from other accounts.
    expect(await as(owner, (tx) => linkRecordContacts(tx, scope(), id, [asha, bala, gymPerson]))).toBe(1);
    expect(await as(owner, (tx) => contactObjectRecords(tx, subAccountId, bala))).toEqual([
      { id, name: "12 MG Road", objectId: o.id, objectName: "Listing", pluralName: "Listings" },
    ]);
    expect((await as(owner, (tx) => listObjectRecords(tx, subAccountId, o.id, { q: "mg" }))).map((x) => [x.name, x.contacts])).toEqual([["12 MG Road", 2]]);
    expect(await as(owner, (tx) => listObjectRecords(tx, subAccountId, o.id, { q: "100%" }))).toEqual([]);

    await as(owner, (tx) => unlinkRecordContact(tx, subAccountId, id, bala));
    // Deleting a contact removes its links, not the record.
    await as(owner, (tx) => deleteContact(tx, subAccountId, asha));
    expect(await t.admin.select().from(customObjectRecordContacts).where(eq(customObjectRecordContacts.recordId, id))).toEqual([]);
    expect((await as(owner, (tx) => getObjectRecord(tx, subAccountId, id)))!.name).toBe("12 MG Road");
  });

  it("team members work with records but can't change objects; without Contacts they see nothing", async () => {
    const o = (await as(owner, (tx) => getCustomObject(tx, subAccountId, "property")))!;
    await expect(as(member, (tx) => createCustomObject(tx, scope(), { name: "Vehicle", pluralName: "Vehicles" }))).rejects.toThrow("Only admins");
    await expect(as(member, (tx) => setCustomObjectFields(tx, subAccountId, o.id, []))).rejects.toThrow("Only admins");
    await expect(as(member, (tx) => deleteCustomObject(tx, subAccountId, o.id))).rejects.toThrow("Only admins");

    const id = await as(member, (tx) => createObjectRecord(tx, scope(), o.id, { name: "Plot 7" }));
    await as(member, (tx) => updateObjectRecord(tx, subAccountId, id, { name: "Plot 7A" }));
    await expect(as(member, (tx) => deleteObjectRecord(tx, subAccountId, id))).rejects.toThrow("permission to delete");

    await t.admin.update(subAccountMembers).set({ modules: [] }).where(eq(subAccountMembers.userId, member));
    expect(await as(member, (tx) => listCustomObjects(tx, subAccountId))).toEqual([]);
    expect(await as(member, (tx) => getObjectRecord(tx, subAccountId, id))).toBeNull();
    await expect(as(member, (tx) => createObjectRecord(tx, scope(), o.id, { name: "Nope" }))).rejects.toThrow("No custom object");
    await t.admin.update(subAccountMembers).set({ modules: ["contacts"] }).where(eq(subAccountMembers.userId, member));

    // Deleting the object takes its records with it.
    await as(owner, (tx) => deleteCustomObject(tx, subAccountId, o.id));
    expect(await t.admin.select().from(customObjectRecords).where(eq(customObjectRecords.objectId, o.id))).toEqual([]);
  });
});
