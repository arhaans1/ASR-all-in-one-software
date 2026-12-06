import { withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createCustomField, createSubAccount, ensureNumberContactField, listCustomFields } from "../src";

// The form scoring card's "New Number field": adds a Number contact field to save the score in, or reuses one.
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

describe("Number field for a form's score", () => {
  it("adds the field once, then reuses it", async () => {
    const scope = { agencyId, subAccountId };
    const made = await as(owner, (tx) => ensureNumberContactField(tx, scope, "  Assessment score "));
    expect(made).toMatchObject({ key: "assessment_score", label: "Assessment score", type: "number" });
    const again = await as(owner, (tx) => ensureNumberContactField(tx, scope, "assessment SCORE"));
    expect(again.key).toBe("assessment_score");
    const fields = await as(owner, (tx) => listCustomFields(tx, subAccountId, "contact"));
    expect(fields.filter((f) => f.key === "assessment_score")).toHaveLength(1);
    // An empty name falls back to "Assessment score".
    expect((await as(owner, (tx) => ensureNumberContactField(tx, scope, " "))).key).toBe("assessment_score");
  });

  it("won't reuse a field of another type with the same name", async () => {
    const scope = { agencyId, subAccountId };
    await as(owner, (tx) => createCustomField(tx, scope, { object: "contact", label: "Quiz result", type: "text" }));
    await expect(as(owner, (tx) => ensureNumberContactField(tx, scope, "Quiz result"))).rejects.toThrow(/isn't a Number field/);
  });

  it("is refused for someone outside the account", async () => {
    const stranger = await t.createUser("stranger@example.com");
    await expect(as(stranger, (tx) => ensureNumberContactField(tx, { agencyId, subAccountId }, "Score"))).rejects.toThrow();
  });
});
