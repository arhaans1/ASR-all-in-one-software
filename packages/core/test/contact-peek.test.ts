import { orders, products, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { addNote, contactPeek, createAgency, createContact, createCustomField, createSubAccount } from "../src";

/** The contact drawer on deal cards (docs/CONTACTS.md "Contact drawer"): read as the person, own fields without tracking. */

let t: TestDb;
let owner: string;
let agencyId: string;
let subA: string;
let contactId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const ALL = { calendars: true, payments: true, deals: true };

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subA = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Clinic A" }));
  const scope = { agencyId, subAccountId: subA, userId: owner };
  await as(owner, (tx) => createCustomField(tx, scope, { label: "Goal", type: "text" }));
  const c = await as(owner, (tx) => createContact(tx, scope, { firstName: "Asha", lastName: "Rao", email: "asha@example.com", tags: ["vip"] }));
  contactId = c.id;
  await t.admin.execute(sql`update contacts set custom_fields = custom_fields || ${JSON.stringify({ goal: "Straighter teeth", first_utm_source: "facebook", first_utm_medium: "paid", first_utm_campaign: "Summer", landing_page_url: "https://example.com/offer" })}::jsonb where id = ${contactId}`);
  await as(owner, (tx) => addNote(tx, scope, contactId, { body: "Wants a call on Friday" }));
  const [p] = await t.admin.insert(products).values({ agencyId, subAccountId: subA, name: "Course", amount: 69900 }).returning({ id: products.id });
  await t.admin.insert(orders).values({ id: randomUUID(), agencyId, subAccountId: subA, productId: p!.id, productName: "Course", contactId, amount: 69900, currency: "INR", provider: "razorpay", providerRef: "r1", status: "paid", paidAt: new Date() });
});

afterAll(async () => {
  await t?.cleanup();
});

describe("contactPeek", () => {
  it("shows who they are, their own fields, where they came from, payments and notes", async () => {
    const peek = (await as(owner, (tx) => contactPeek(tx, subA, contactId, ALL)))!;
    expect(peek.name).toBe("Asha Rao");
    expect(peek.email).toBe("asha@example.com");
    expect(peek.tags).toEqual(["vip"]);
    // Their own field shows; the tracking fields don't (they're under Tracking).
    expect(peek.fields).toEqual([{ label: "Goal", value: "Straighter teeth" }]);
    expect(peek.tracking.first).toMatchObject({ channel: "facebook / paid", campaign: "Summer", page: "https://example.com/offer" });
    expect(peek.payments).toEqual([expect.objectContaining({ productName: "Course", amount: 699, currency: "INR", status: "paid" })]);
    expect(peek.notes.map((n) => n.body)).toEqual(["Wants a call on Friday"]);
    expect(peek.appointments).toEqual([]);
    expect(peek.deals).toEqual([]);
    // Plain values only (a server action returns it as is).
    expect(JSON.parse(JSON.stringify(peek))).toEqual(peek);
  });

  it("leaves out the parts whose module the person can't see", async () => {
    const peek = (await as(owner, (tx) => contactPeek(tx, subA, contactId, { calendars: false, payments: false, deals: false })))!;
    expect(peek.appointments).toBeNull();
    expect(peek.payments).toBeNull();
    expect(peek.deals).toBeNull();
  });

  it("shows nothing to someone outside the account", async () => {
    const stranger = await t.createUser("stranger@example.com");
    expect(await as(stranger, (tx) => contactPeek(tx, subA, contactId, ALL))).toBeNull();
  });
});
