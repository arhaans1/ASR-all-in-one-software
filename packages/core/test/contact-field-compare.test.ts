import { contacts, withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createSubAccount, dateCompareKind, describeFilter, fieldOpsFor, listContacts, type ContactQuery } from "../src";

let t: TestDb;
let owner: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const names = async (filter: ContactQuery) =>
  (await as(owner, (tx) => listContacts(tx, subAccountId, { ...filter, limit: 50 }))).rows.map((r) => r.firstName).sort();

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  const agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
  await t.admin.insert(contacts).values([
    { agencyId, subAccountId, firstName: "Asha", customFields: { birthday: "1990-05-04", visit_at: "2026-12-05T10:30", slot: "09:00", score: 72, spend: 1500.5 } },
    { agencyId, subAccountId, firstName: "Bala", customFields: { birthday: "1985-12-31", visit_at: "2026-12-04T18:00", slot: "14:30", score: 40, spend: 99 } },
    { agencyId, subAccountId, firstName: "Chitra", customFields: { birthday: "not sure", score: "n/a" } },
    { agencyId, subAccountId, firstName: "Dev" },
  ]);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("contact filters: before / after and more / less than", () => {
  it("compares dates, dates with times and times in order; values in another shape never match", async () => {
    expect(await names({ fields: [{ key: "birthday", op: "before", value: "1989-01-01" }] })).toEqual(["Bala"]);
    expect(await names({ fields: [{ key: "birthday", op: "after", value: "1989-01-01" }] })).toEqual(["Asha"]);
    // A day against a stored day and time: "after 4 Dec" leaves out times on 4 Dec.
    expect(await names({ fields: [{ key: "visit_at", op: "after", value: "2026-12-04" }] })).toEqual(["Asha"]);
    expect(await names({ fields: [{ key: "visit_at", op: "before", value: "2026-12-05" }] })).toEqual(["Bala"]);
    expect(await names({ fields: [{ key: "visit_at", op: "before", value: "2026-12-05T11:00" }] })).toEqual(["Asha", "Bala"]);
    expect(await names({ fields: [{ key: "slot", op: "before", value: "12:00" }] })).toEqual(["Asha"]);
    expect(await names({ fields: [{ key: "slot", op: "after", value: "12:00" }] })).toEqual(["Bala"]);
    // Not a date: nothing matches (rather than everything).
    expect(await names({ fields: [{ key: "birthday", op: "before", value: "next week" }] })).toEqual([]);
  });

  it("compares numbers and amounts as numbers, skipping values that aren't numbers", async () => {
    expect(await names({ fields: [{ key: "score", op: "gt", value: "50" }] })).toEqual(["Asha"]);
    expect(await names({ fields: [{ key: "score", op: "lt", value: "50" }] })).toEqual(["Bala"]);
    // 99 < 1000 as numbers (as text "99" > "1000").
    expect(await names({ fields: [{ key: "spend", op: "lt", value: "1000" }] })).toEqual(["Bala"]);
    expect(await names({ fields: [{ key: "spend", op: "gt", value: "1500.25" }] })).toEqual(["Asha"]);
    expect(await names({ fields: [{ key: "score", op: "gt", value: "lots" }] })).toEqual([]);
    // Combined with other conditions (all must match).
    expect(await names({ fields: [{ key: "score", op: "gt", value: "10" }, { key: "birthday", op: "after", value: "1989-01-01" }] })).toEqual(["Asha"]);
  });

  it("offers the right conditions per field type and describes them", () => {
    expect(fieldOpsFor("date")).toContain("before");
    expect(fieldOpsFor("time")).not.toContain("gt");
    expect(fieldOpsFor("monetary")).toContain("gt");
    expect(fieldOpsFor(undefined)).toEqual(["is", "is_not", "contains", "empty", "not_empty"]);
    expect(dateCompareKind("2026-12-05T10:30")).toBe("datetime");
    expect(dateCompareKind("5 Dec")).toBeNull();
    expect(describeFilter({ fields: [{ key: "score", op: "gt", value: "50" }] }, { field: () => "Score" })).toEqual(['Score is more than "50"']);
  });
});
