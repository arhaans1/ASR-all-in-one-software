import { formSubmissions, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { cleanSubmissionFilter, createAgency, createForm, createSubAccount, deleteSubmissions, findSubmissions, UserFacingError } from "../src";

// docs/FORMS.md "Find and delete submissions": search, a date range in the account's time zone, Disqualified only,
// pages, and deleting (admins only, RLS).
let t: TestDb;
let owner: string;
let member: string;
let agencyId: string;
let subAccountId: string;
let formId: string;
let otherFormId: string;
const as = <T>(sub: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub }, fn);
const ids: Record<string, string> = {};

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  member = await t.createUser("member@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Kiln Studio" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: member, role: "user", modules: ["funnels"] });
  const scope = { agencyId, subAccountId, userId: owner };
  formId = await as(owner, (tx) => createForm(tx, scope, "Enquiry"));
  otherFormId = await as(owner, (tx) => createForm(tx, scope, "Other"));
  // 10:30 pm on 14 Dec in India is 5 pm UTC; 12:30 am on 15 Dec in India is 7 pm UTC on the 14th.
  const add = async (key: string, at: string, answers: { label: string; value: string }[], disqualified = false, form = formId) => {
    const [row] = await t.admin.insert(formSubmissions).values({ agencyId, subAccountId, formId: form, answers, disqualified, createdAt: new Date(at) }).returning({ id: formSubmissions.id });
    ids[key] = row!.id;
  };
  await add("asha", "2026-12-14T17:00:00Z", [{ label: "Name", value: "Asha Rao" }, { label: "Phone", value: "+919845012345" }]);
  await add("ravi", "2026-12-14T19:00:00Z", [{ label: "Name", value: "Ravi 100%" }, { label: "Email", value: "ravi@example.com" }], true);
  await add("meera", "2026-12-10T05:00:00Z", [{ label: "Name", value: "Meera" }, { label: "Budget", value: "Under 50_000" }]);
  await add("elsewhere", "2026-12-14T17:00:00Z", [{ label: "Name", value: "Asha Rao" }], false, otherFormId);
});

afterAll(async () => {
  await t?.cleanup();
});

const find = (filter: Parameters<typeof cleanSubmissionFilter>[0], opts: { limit?: number; offset?: number } = {}) =>
  as(member, (tx) => findSubmissions(tx, subAccountId, formId, cleanSubmissionFilter(filter), { ...opts, timeZone: "Asia/Kolkata" }));
const names = (r: { rows: { id: string }[] }) => r.rows.map((x) => Object.keys(ids).find((k) => ids[k] === x.id));

describe("findSubmissions", () => {
  it("lists one form's responses newest first, with the total, in pages", async () => {
    expect(names(await find({}))).toEqual(["ravi", "asha", "meera"]);
    const page = await find({}, { limit: 2, offset: 2 });
    expect(names(page)).toEqual(["meera"]);
    expect(page.total).toBe(3);
  });

  it("searches answers (any case, % and _ as typed) and phone digits however they're written", async () => {
    expect(names(await find({ q: "asha" }))).toEqual(["asha"]);
    expect(names(await find({ q: "100%" }))).toEqual(["ravi"]);
    expect(names(await find({ q: "50_0" }))).toEqual(["meera"]);
    expect(names(await find({ q: "98450 12345" }))).toEqual(["asha"]);
    expect((await find({ q: "nobody" })).total).toBe(0);
  });

  it("filters by days in the account's time zone, and Disqualified only", async () => {
    expect(names(await find({ from: "2026-12-14", to: "2026-12-14" }))).toEqual(["asha"]);
    expect(names(await find({ from: "2026-12-15" }))).toEqual(["ravi"]);
    expect(names(await find({ to: "2026-12-12" }))).toEqual(["meera"]);
    // The wrong way round is turned round; junk is ignored.
    expect(names(await find({ from: "2026-12-15", to: "2026-12-14" }))).toEqual(["ravi", "asha"]);
    expect((await find({ from: "yesterday" })).total).toBe(3);
    expect(names(await find({ disqualified: "1" }))).toEqual(["ravi"]);
  });
});

describe("deleteSubmissions", () => {
  it("is for the account's admins only; others are told so and nothing goes", async () => {
    await expect(as(member, (tx) => deleteSubmissions(tx, subAccountId, formId, [ids.meera!]))).rejects.toThrow("Only the account's admins");
    expect((await find({})).total).toBe(3);
  });

  it("deletes the chosen responses of this form only", async () => {
    expect(await as(owner, (tx) => deleteSubmissions(tx, subAccountId, formId, [ids.meera!, ids.elsewhere!, "not-an-id"]))).toBe(1);
    expect(names(await find({}))).toEqual(["ravi", "asha"]);
    const other = await as(owner, (tx) => findSubmissions(tx, subAccountId, otherFormId, {}));
    expect(other.total).toBe(1);
    await expect(as(owner, (tx) => deleteSubmissions(tx, subAccountId, formId, [ids.meera!]))).rejects.toThrow("already gone");
    await expect(as(owner, (tx) => deleteSubmissions(tx, subAccountId, formId, []))).rejects.toBeInstanceOf(UserFacingError);
  });
});
