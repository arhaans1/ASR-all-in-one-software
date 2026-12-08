import { contacts, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { bulkSetField, createAgency, exportContactsByIds, createContact, createCustomField, createSubAccount } from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let viewer: string;
let agencyId: string;
let subAccountId: string;
let otherSub: string;
let ids: string[];
let foreignId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const scope = (sub = () => subAccountId) => ({ agencyId, subAccountId: sub(), userId: owner });
const read = async () =>
  new Map(
    (await t.admin.select({ id: contacts.id, company: contacts.companyName, source: contacts.source, custom: contacts.customFields }).from(contacts).where(eq(contacts.subAccountId, subAccountId))).map(
      (r) => [r.id, r],
    ),
  );

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  viewer = await t.createUser("viewer@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR Media", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  otherSub = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Other" }));
  ids = await as(owner, async (tx) => [
    (await createContact(tx, scope(), { firstName: "Asha", source: "Website" })).id,
    (await createContact(tx, scope(), { firstName: "Ravi" })).id,
    (await createContact(tx, scope(), { firstName: "Vikram" })).id,
  ]);
  foreignId = await as(owner, async (tx) => (await createContact(tx, scope(() => otherSub), { firstName: "Elsewhere" })).id);
  await as(owner, async (tx) => {
    await createCustomField(tx, scope(), { label: "City", type: "text" });
    await createCustomField(tx, scope(), { label: "Plan", type: "select", options: ["Basic", "Pro"] });
    await createCustomField(tx, scope(), { label: "Renewal", type: "date" });
    await createCustomField(tx, scope(), { label: "VIP", type: "checkbox" });
  });
});
afterAll(async () => {
  await t?.cleanup();
});

describe("Bulk Update field", () => {
  it("sets and clears Company and Source, counting only contacts that change", async () => {
    expect(await as(owner, (tx) => bulkSetField(tx, subAccountId, ids, "source", "  Website "))).toBe(2);
    expect(await as(owner, (tx) => bulkSetField(tx, subAccountId, ids, "source", "Website"))).toBe(0);
    expect(await as(owner, (tx) => bulkSetField(tx, subAccountId, ids.slice(0, 2), "company_name", "Acme"))).toBe(2);
    expect(await as(owner, (tx) => bulkSetField(tx, subAccountId, ids, "company_name", null))).toBe(2);
    const rows = await read();
    expect([...rows.values()].every((r) => r.source === "Website" && r.company === null)).toBe(true);
    await expect(as(owner, (tx) => bulkSetField(tx, subAccountId, ids, "source", "x".repeat(101)))).rejects.toThrow("Source: keep it to 100 characters.");
  });

  it("sets custom fields checked like the contact page (choices, dates, yes/no), and clears them", async () => {
    expect(await as(owner, (tx) => bulkSetField(tx, subAccountId, ids, "cf:city", "Pune"))).toBe(3);
    expect(await as(owner, (tx) => bulkSetField(tx, subAccountId, ids, "cf:plan", "pro"))).toBe(3);
    expect(await as(owner, (tx) => bulkSetField(tx, subAccountId, ids, "cf:plan", "Pro"))).toBe(0);
    expect(await as(owner, (tx) => bulkSetField(tx, subAccountId, ids, "cf:renewal", "30/11/2026"))).toBe(3);
    expect(await as(owner, (tx) => bulkSetField(tx, subAccountId, ids.slice(1), "cf:vip", "yes"))).toBe(2);
    let rows = await read();
    expect(rows.get(ids[0]!)!.custom).toEqual({ city: "Pune", plan: "Pro", renewal: "2026-11-30" });
    expect(rows.get(ids[1]!)!.custom).toMatchObject({ vip: true });

    await expect(as(owner, (tx) => bulkSetField(tx, subAccountId, ids, "cf:plan", "Gold"))).rejects.toThrow(`Plan: "Gold" isn't one of the choices`);
    await expect(as(owner, (tx) => bulkSetField(tx, subAccountId, ids, "cf:renewal", "soon"))).rejects.toThrow("isn't a date");
    await expect(as(owner, (tx) => bulkSetField(tx, subAccountId, ids, "cf:nope", "x"))).rejects.toThrow("That field no longer exists.");
    await expect(as(owner, (tx) => bulkSetField(tx, subAccountId, ids, "email", "x"))).rejects.toThrow("Pick a field to update.");

    expect(await as(owner, (tx) => bulkSetField(tx, subAccountId, ids, "cf:city", null))).toBe(3);
    expect(await as(owner, (tx) => bulkSetField(tx, subAccountId, ids, "cf:city", null))).toBe(0);
    rows = await read();
    expect(rows.get(ids[0]!)!.custom).toEqual({ plan: "Pro", renewal: "2026-11-30" });
  });

  it("won't change read-only fields or another account's contacts", async () => {
    // The app's own tracking fields (UTM source and the rest) are read-only.
    await expect(as(owner, (tx) => bulkSetField(tx, subAccountId, ids, "cf:utm_source", "x"))).rejects.toThrow("filled by the app");
    expect(await as(owner, (tx) => bulkSetField(tx, subAccountId, [foreignId], "source", "Ads"))).toBe(0);
  });

  it("changes nothing for someone outside the account", async () => {
    expect(await as(viewer, (tx) => bulkSetField(tx, subAccountId, ids, "source", "Ads"))).toBe(0);
    await expect(as(viewer, (tx) => bulkSetField(tx, subAccountId, ids, "cf:plan", "Pro"))).rejects.toThrow("That field no longer exists.");
  });
});

describe("Export the ticked contacts", () => {
  it("returns just those contacts, oldest first, never another account's", async () => {
    const rows = await as(owner, (tx) => exportContactsByIds(tx, subAccountId, [ids[2]!, ids[0]!, foreignId]));
    expect(rows.map((r) => r.firstName)).toEqual(["Asha", "Vikram"]);
    expect(await as(viewer, (tx) => exportContactsByIds(tx, subAccountId, ids))).toEqual([]);
    await expect(as(owner, (tx) => exportContactsByIds(tx, subAccountId, []))).rejects.toThrow("Select at least one contact");
  });
});
