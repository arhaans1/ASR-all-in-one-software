import { contacts, subAccountMembers, withUser, workflowEnrollments, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  bulkEnroll,
  bulkSetOwner,
  cleanFilter,
  createAgency,
  createSmartList,
  createSubAccount,
  createWorkflow,
  decodeFilter,
  deleteSmartList,
  describeFilter,
  encodeFilter,
  listContacts,
  listSmartLists,
  matchingContactIds,
  moveSmartList,
  saveWorkflow,
  setWorkflowStatus,
  updateSmartList,
  type ContactQuery,
} from "../src";

let t: TestDb;
let owner: string;
let member: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const ids: Record<string, string> = {};
const names = async (filter: ContactQuery) =>
  (await as(owner, (tx) => listContacts(tx, subAccountId, { ...filter, limit: 50 }))).rows.map((r) => r.firstName).sort();

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  member = await t.createUser("member@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: member, role: "user", modules: ["contacts"] });
  const day = (d: string) => new Date(`${d}T06:00:00Z`);
  const rows = await t.admin
    .insert(contacts)
    .values([
      { agencyId, subAccountId, firstName: "Asha", email: "asha@example.com", phone: "+919810000001", tags: ["vip", "webinar"], source: "Facebook ads", customFields: { utm_source: "facebook", city: "Pune" }, createdAt: day("2026-11-01") },
      { agencyId, subAccountId, firstName: "Bala", email: "bala@example.com", tags: ["webinar"], source: "facebook ads", customFields: { utm_source: "google" }, createdAt: day("2026-11-20"), ownerUserId: member },
      { agencyId, subAccountId, firstName: "Chitra", phone: "+919810000003", tags: ["vip", "cold"], source: "Referral", createdAt: new Date() },
      { agencyId, subAccountId, firstName: "Dev", email: "dev@example.com", tags: [], emailStatus: "bounced", customFields: { city: "Delhi" }, createdAt: day("2026-10-15") },
      { agencyId, subAccountId, firstName: "Esha", email: "esha@example.com", tags: ["webinar"], unsubscribedAt: new Date(), createdAt: day("2026-11-21") },
    ])
    .returning({ id: contacts.id, firstName: contacts.firstName });
  for (const r of rows) ids[r.firstName!] = r.id;
});

afterAll(async () => {
  await t?.cleanup();
});

describe("contact filters", () => {
  it("tags all / any / none, source, has and missing", async () => {
    expect(await names({ tagsAll: ["vip", "webinar"] })).toEqual(["Asha"]);
    expect(await names({ tagsAny: ["cold", "webinar"] })).toEqual(["Asha", "Bala", "Chitra", "Esha"]);
    expect(await names({ tagsNone: ["webinar"] })).toEqual(["Chitra", "Dev"]);
    expect(await names({ tagsAll: ["vip"], tag: "cold" })).toEqual(["Chitra"]);
    // Tags ignore case, as automations and broadcasts do.
    expect(await names({ tagsAll: ["VIP", "Webinar"] })).toEqual(["Asha"]);
    expect(await names({ tagsAny: ["COLD"] })).toEqual(["Chitra"]);
    expect(await names({ tagsNone: ["WEBINAR"] })).toEqual(["Chitra", "Dev"]);
    expect(await names({ tag: "Vip" })).toEqual(["Asha", "Chitra"]);
    expect(await names({ source: "FACEBOOK ADS" })).toEqual(["Asha", "Bala"]);
    expect(await names({ has: ["email", "phone"] })).toEqual(["Asha"]);
    expect(await names({ missing: ["email"] })).toEqual(["Chitra"]);
  });

  it("dates are India days; within N days counts from now", async () => {
    expect(await names({ createdFrom: "2026-11-01", createdTo: "2026-11-20" })).toEqual(["Asha", "Bala"]);
    expect(await names({ createdTo: "2026-10-31" })).toEqual(["Dev"]);
    expect(await names({ createdWithinDays: 1 })).toEqual(["Chitra"]);
  });

  it("marketing email, owner and field conditions (standard, custom and tracking fields)", async () => {
    expect(await names({ emailable: true })).toEqual(["Asha", "Bala"]);
    expect(await names({ owner: "none", tagsAny: ["webinar"] })).toEqual(["Asha", "Esha"]);
    expect(await names({ owner: member })).toEqual(["Bala"]);
    expect(await names({ fields: [{ key: "utm_source", op: "is", value: "Facebook" }] })).toEqual(["Asha"]);
    expect(await names({ fields: [{ key: "utm_source", op: "is_not", value: "facebook" }] })).toEqual(["Bala", "Chitra", "Dev", "Esha"]);
    expect(await names({ fields: [{ key: "city", op: "not_empty", value: "" }] })).toEqual(["Asha", "Dev"]);
    expect(await names({ fields: [{ key: "city", op: "empty", value: "" }, { key: "email", op: "contains", value: "EXAMPLE" }] })).toEqual(["Bala", "Esha"]);
    // A like wildcard in the value is matched literally.
    expect(await names({ fields: [{ key: "first_name", op: "contains", value: "%" }] })).toEqual([]);
    expect(await names({ q: "chitra" })).toEqual(["Chitra"]);
  });

  it("cleans, encodes for the address and describes filters", () => {
    const f = cleanFilter({ q: " ", tagsAll: ["vip", "vip"], emailable: false, has: [], fields: [{ key: "utm_source", op: "is", value: "facebook" }], junk: 1 });
    expect(f).toEqual({ tagsAll: ["vip"], fields: [{ key: "utm_source", op: "is", value: "facebook" }] });
    const encoded = encodeFilter({ ...f, q: "प्रिया" });
    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeFilter(encoded)).toEqual({ ...f, q: "प्रिया" });
    expect(decodeFilter("not base64!")).toEqual({});
    expect(decodeFilter(encodeFilter({}))).toEqual({});
    expect(cleanFilter({ owner: "someone" })).toEqual({});
    expect(describeFilter({ tagsAll: ["vip"], createdWithinDays: 7, missing: ["phone"], owner: "none", fields: [{ key: "utm_source", op: "not_empty", value: "" }] }, { field: () => "UTM source" })).toEqual([
      "Tag: vip",
      "Added in the last 7 days",
      "No phone",
      "No owner",
      "UTM source is not empty",
    ]);
  });
});

describe("smart lists", () => {
  it("are saved, counted live, renamed, reordered and deleted", async () => {
    await expect(as(owner, (tx) => createSmartList(tx, scope(), "Nothing", {}))).rejects.toThrow("Add a search or filter");
    const vip = await as(owner, (tx) => createSmartList(tx, scope(), "VIPs", { tagsAll: ["vip"] }));
    const fb = await as(member, (tx) => createSmartList(tx, { agencyId, subAccountId, userId: member }, "From Facebook", { fields: [{ key: "utm_source", op: "is", value: "facebook" }] }));
    let lists = await as(member, (tx) => listSmartLists(tx, subAccountId));
    expect(lists.map((l) => [l.name, l.count])).toEqual([
      ["VIPs", 2],
      ["From Facebook", 1],
    ]);
    // Members change: a new VIP joins the list without saving anything.
    await t.admin.update(contacts).set({ tags: ["vip"] }).where(eq(contacts.id, ids.Dev!));
    expect((await as(owner, (tx) => listSmartLists(tx, subAccountId)))[0]!.count).toBe(3);

    await as(owner, (tx) => moveSmartList(tx, subAccountId, fb, "up"));
    await as(owner, (tx) => updateSmartList(tx, subAccountId, vip, { name: "Top clients", filter: { tagsAll: ["vip"], has: ["email"] } }));
    lists = await as(owner, (tx) => listSmartLists(tx, subAccountId));
    expect(lists.map((l) => [l.name, l.count])).toEqual([
      ["From Facebook", 1],
      ["Top clients", 2],
    ]);
    await expect(as(owner, (tx) => createSmartList(tx, scope(), "Top clients", { q: "x" }))).rejects.toThrow("already a list");
    await expect(as(owner, (tx) => updateSmartList(tx, subAccountId, vip, { filter: { q: "" } }))).rejects.toThrow("Add a search or filter");

    await as(owner, (tx) => deleteSmartList(tx, subAccountId, fb));
    expect((await as(owner, (tx) => listSmartLists(tx, subAccountId))).map((l) => l.name)).toEqual(["Top clients"]);
    await expect(as(owner, (tx) => deleteSmartList(tx, subAccountId, fb))).rejects.toThrow("can't delete");
  });
});

describe("bulk actions on every matching contact", () => {
  it("collects matching ids and assigns or clears an owner", async () => {
    const webinar = await as(owner, (tx) => matchingContactIds(tx, subAccountId, { tagsAll: ["webinar"] }));
    expect(webinar.sort()).toEqual([ids.Asha!, ids.Bala!, ids.Esha!].sort());
    expect(await as(owner, (tx) => bulkSetOwner(tx, { agencyId, subAccountId }, webinar, member))).toBe(3);
    expect(await names({ owner: member })).toEqual(["Asha", "Bala", "Esha"]);
    expect(await as(owner, (tx) => bulkSetOwner(tx, { agencyId, subAccountId }, [ids.Asha!], null))).toBe(1);
    const stranger = await t.createUser("stranger@example.com");
    await expect(as(owner, (tx) => bulkSetOwner(tx, { agencyId, subAccountId }, webinar, stranger))).rejects.toThrow("Pick someone");
  });

  it("adds contacts to an active automation once", async () => {
    const wf = await as(owner, (tx) => createWorkflow(tx, scope(), "Nurture"));
    await as(owner, (tx) => saveWorkflow(tx, subAccountId, wf, { name: "Nurture", trigger: { type: "contact_created" }, steps: [{ id: "a", type: "add_tag", tag: "nurtured" }] }));
    await expect(as(owner, (tx) => bulkEnroll(tx, wf, [ids.Asha!]))).rejects.toThrow("Turn the automation on");
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
    expect(await as(owner, (tx) => bulkEnroll(tx, wf, [ids.Asha!, ids.Bala!]))).toBe(2);
    expect(await as(owner, (tx) => bulkEnroll(tx, wf, [ids.Asha!, ids.Chitra!]))).toBe(1);
    // A member with only the contacts module can't start automations.
    await expect(as(member, (tx) => bulkEnroll(tx, wf, [ids.Dev!]))).rejects.toThrow("can't add contacts");
    const runs = await t.admin.select({ c: workflowEnrollments.contactId }).from(workflowEnrollments).where(eq(workflowEnrollments.workflowId, wf));
    expect(runs).toHaveLength(3);
  });
});
