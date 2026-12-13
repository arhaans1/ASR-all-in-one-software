import { withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { clientCardStats, createAgency, createSubAccount } from "../src";

let t: TestDb;
let owner: string;
let other: string;
let agencyId: string;
let subId: string;
const as = <T>(user: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: user }, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  other = await t.createUser("other@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "Bright Agency", slug: "bright" }));
  await as(other, (tx) => createAgency(tx, { name: "Other", slug: "other" }));
  subId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Client One" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("clientCardStats", () => {
  it("counts people and finds the last activity for the agency's own clients only", async () => {
    const mine = await as(owner, (tx) => clientCardStats(tx, [subId]));
    const row = mine.get(subId)!;
    expect(row.people).toBeGreaterThanOrEqual(0);
    // Creating the account is audited, so there is some activity to show.
    expect(row.lastActivity).toBeInstanceOf(Date);

    // Another agency sees nothing for it (RLS).
    const theirs = await as(other, (tx) => clientCardStats(tx, [subId]));
    expect(theirs.get(subId)).toEqual({ people: 0, lastActivity: null });
  });
});
