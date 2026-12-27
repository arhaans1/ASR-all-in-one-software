import { agencies, platformAdmins, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, testPhone, type TestDb } from "../../db/test/helpers";
import {
  addNote,
  assertWithinMeter,
  createAgency,
  createContact,
  createCustomValue,
  createSubAccount,
  createTask,
  getAgencyUsage,
  importContacts,
  inviteToAgency,
  listContacts,
  listAuditLog,
  recordUsage,
  setAgencyPlan,
  updateContact,
} from "../src";

let t: TestDb;
let owner: string;
let admin: string;
let clientAdmin: string;
let agencyId: string;
let subAccountId: string;

const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  admin = await t.createUser("admin@example.com");
  clientAdmin = await t.createUser("client-admin@example.com");
  await t.admin.insert(platformAdmins).values({ userId: admin });
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  await as(admin, (tx) => setAgencyPlan(tx, agencyId, "free"));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: clientAdmin, role: "admin" });
});

afterAll(async () => {
  await t?.cleanup();
});

describe("plan limits", () => {
  it("Free allows one client account", async () => {
    await expect(as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Second" }))).rejects.toThrow("allows 1 client account");
  });

  it("seats include pending invitations", async () => {
    // owner + client admin = 2 seats; one invite makes 3 (the Free limit).
    await as(owner, (tx) => inviteToAgency(tx, { agencyId, userId: owner }, { email: "a@example.com", phone: testPhone(), role: "staff" }));
    await expect(as(owner, (tx) => inviteToAgency(tx, { agencyId, userId: owner }, { email: "b@example.com", phone: testPhone(), role: "staff" }))).rejects.toThrow(
      "team members",
    );
  });

  it("contacts are limited across the agency, including imports", async () => {
    await t.admin.update(agencies).set({ plan: "free" }).where(eq(agencies.id, agencyId));
    const scope = { agencyId, subAccountId, userId: owner };
    const rows = Array.from({ length: 999 }, (_, i) => ({ line: i + 2, firstName: `P${i}`, email: `p${i}@example.com` }));
    await as(owner, (tx) => importContacts(tx, scope, rows.slice(0, 500), { onDuplicate: "skip" }));
    await as(owner, (tx) => importContacts(tx, scope, rows.slice(500), { onDuplicate: "skip" }));
    await as(owner, (tx) => createContact(tx, scope, { firstName: "Number 1000" }));
    await expect(as(owner, (tx) => createContact(tx, scope, { firstName: "One too many" }))).rejects.toThrow("1,000 contacts");
    // Re-importing existing emails (updates) doesn't count against the limit.
    const r = await as(owner, (tx) => importContacts(tx, scope, rows.slice(0, 10), { onDuplicate: "update" }));
    expect(r.updated).toBe(10);
  });

  it("upgrading lifts the limits; only the super admin can change plans", async () => {
    await expect(as(owner, (tx) => setAgencyPlan(tx, agencyId, "unlimited"))).rejects.toThrow("platform admin");
    await as(admin, (tx) => setAgencyPlan(tx, agencyId, "starter"));
    await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Second" }));
    const usage = await as(clientAdmin, (tx) => getAgencyUsage(tx, agencyId));
    expect(usage).toMatchObject({ plan: "starter", counts: { subAccounts: 2, contacts: 1000, seats: 2, pendingInvites: 1 } });
  });

  it("meters this month's usage", async () => {
    await as(clientAdmin, (tx) => recordUsage(tx, { agencyId, subAccountId, meter: "sms", quantity: 1999 }));
    await as(clientAdmin, (tx) => assertWithinMeter(tx, agencyId, "sms", 1));
    await expect(as(clientAdmin, (tx) => assertWithinMeter(tx, agencyId, "sms", 2))).rejects.toThrow("limit (2,000)");
    expect((await as(owner, (tx) => getAgencyUsage(tx, agencyId))).metered).toEqual({ sms: 1999 });
  });
});

describe("activity history", () => {
  it("pages through entries written in one transaction (same time) without skipping any", async () => {
    const scope = { agencyId, subAccountId };
    await as(owner, async (tx) => {
      for (const n of [1, 2, 3, 4, 5]) await createCustomValue(tx, scope, { name: `Paging ${n}`, value: "x" });
    });
    const all = await as(owner, (tx) => listAuditLog(tx, scope, { entityType: "custom_values", limit: 50 }));
    expect(all).toHaveLength(5);
    const seen: string[] = [];
    let before: string | undefined;
    for (let page = 0; page < 5; page++) {
      const rows = await as(owner, (tx) => listAuditLog(tx, scope, { entityType: "custom_values", limit: 2, before }));
      seen.push(...rows.map((r) => r.id));
      if (rows.length < 2) break;
      before = rows.at(-1)!.id;
    }
    expect(seen).toEqual(all.map((r) => r.id));
  });

  it("shows who changed what, with names, scoped to what the viewer may see", async () => {
    const { rows } = await as(owner, (tx) => listContacts(tx, subAccountId, { q: "Number 1000" }));
    await as(clientAdmin, (tx) => updateContact(tx, subAccountId, rows[0]!.id, { firstName: "Number 1000", phone: "+91 98100 00000" }));

    const feed = await as(owner, (tx) => listAuditLog(tx, { agencyId }, { limit: 5 }));
    expect(feed[0]).toMatchObject({
      actorName: "client-admin",
      summary: "updated contact",
      label: "Number 1000",
      changed: ["phone"],
      subAccountName: "Clinic",
    });
    const forContact = await as(clientAdmin, (tx) => listAuditLog(tx, { agencyId, entityId: rows[0]!.id }));
    expect(forContact.map((e) => e.summary)).toEqual(["updated contact", "added contact"]);
    // The contact's History (contactId) also shows its notes and tasks.
    const scope = { agencyId, subAccountId, userId: clientAdmin };
    await as(clientAdmin, (tx) => addNote(tx, scope, rows[0]!.id, { body: "Called, will visit Monday" }));
    await as(clientAdmin, (tx) => createTask(tx, scope, rows[0]!.id, { title: "Send the brochure" }));
    const history = await as(clientAdmin, (tx) => listAuditLog(tx, { agencyId, contactId: rows[0]!.id }));
    expect(history.map((e) => e.summary)).toEqual(["added task", "added note", "updated contact", "added contact"]);
    // Another contact's note stays out; a deleted note drops out (its rows no longer point at this contact).
    const other = (await as(owner, (tx) => listContacts(tx, subAccountId, { q: "p1@example.com" }))).rows[0]!;
    await as(clientAdmin, (tx) => addNote(tx, scope, other.id, { body: "Someone else" }));
    expect((await as(clientAdmin, (tx) => listAuditLog(tx, { agencyId, contactId: rows[0]!.id }))).map((e) => e.summary)).toEqual(
      history.map((e) => e.summary),
    );
    await t.admin.execute(sql`delete from contact_notes where contact_id = ${rows[0]!.id}`);
    expect((await as(clientAdmin, (tx) => listAuditLog(tx, { agencyId, contactId: rows[0]!.id }))).map((e) => e.summary)).toEqual([
      "added task",
      "updated contact",
      "added contact",
    ]);
    // The client admin's view is limited to their client account.
    const clientView = await as(clientAdmin, (tx) => listAuditLog(tx, { agencyId }, { limit: 200 }));
    expect(clientView.every((e) => e.subAccountId === subAccountId)).toBe(true);
  });
});
