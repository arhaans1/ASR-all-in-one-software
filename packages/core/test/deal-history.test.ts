import { opportunities, pipelineStages, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  contactActivity,
  createAgency,
  createContact,
  createOpportunity,
  createPipeline,
  createSubAccount,
  dealHistory,
  dealMoney,
  moveOpportunity,
  setOpportunityStatus,
} from "../src";

let t: TestDb;
let owner: string;
let sam: string;
let outsider: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const scope = (userId = owner) => ({ agencyId, subAccountId, userId });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  sam = await t.createUser("sam@example.com");
  outsider = await t.createUser("contacts-only@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await t.admin.insert(subAccountMembers).values([
    { subAccountId, agencyId, userId: sam, role: "user", modules: ["contacts", "opportunities"] },
    { subAccountId, agencyId, userId: outsider, role: "user", modules: ["contacts"] },
  ]);
});
afterAll(async () => {
  await t?.cleanup();
});

describe("deal history (docs/CONTACTS.md \"Deal history\")", () => {
  it("lists stage, value, owner and status changes with who made them and when, oldest first", async () => {
    const pipelineId = await as(owner, (tx) => createPipeline(tx, { agencyId, subAccountId }, { name: "Sales", stages: ["New lead", "Qualified", "Booked"] }));
    const stages = await t.admin.select().from(pipelineStages).where(eq(pipelineStages.pipelineId, pipelineId)).orderBy(asc(pipelineStages.position));
    const priya = await as(owner, (tx) => createContact(tx, scope(), { firstName: "Priya", email: "priya@example.com" }));
    const deal = await as(owner, (tx) => createOpportunity(tx, scope(), { pipelineId, stageId: stages[0]!.id, contactId: priya.id, title: "Braces", value: 10000 }));
    await as(owner, (tx) => moveOpportunity(tx, subAccountId, deal.id, stages[1]!.id));
    await as(sam, (tx) => tx.update(opportunities).set({ ownerUserId: sam }).where(eq(opportunities.id, deal.id)));
    await t.admin.execute(sql`update public.opportunities set value = 25000 where id = ${deal.id}`);
    await as(sam, (tx) => setOpportunityStatus(tx, subAccountId, deal.id, "won"));
    await as(owner, (tx) => setOpportunityStatus(tx, subAccountId, deal.id, "open"));

    const rows = await as(owner, (tx) => dealHistory(tx, subAccountId, deal.id));
    expect(rows.map((r) => [r.kind, r.text, r.by])).toEqual([
      ["created", "Added in Sales · New lead", "owner"],
      ["stage", "Stage: New lead → Qualified", "owner"],
      ["owner", "Owner: owner → sam", "sam"],
      ["value", `Value: ${dealMoney(10000, "INR")} → ${dealMoney(25000, "INR")}`, null],
      ["status", "Status: Open → Won", "sam"],
      ["status", "Status: Won → Open", "owner"],
    ]);
    for (let i = 1; i < rows.length; i++) expect(rows[i]!.at.getTime()).toBeGreaterThanOrEqual(rows[i - 1]!.at.getTime());
    // Read with the Opportunities module only.
    expect(await as(outsider, (tx) => dealHistory(tx, subAccountId, deal.id))).toEqual([]);

    // The contact's Activity shows the moves and changes, not only "Deal added".
    const activity = await as(owner, (tx) => contactActivity(tx, subAccountId, priya.id, { kinds: ["deal"] }));
    const titles = activity.map((a) => a.title);
    expect(titles).toEqual(expect.arrayContaining([
      expect.stringMatching(/^Deal added/),
      "Deal moved: Braces · New lead → Qualified",
      expect.stringMatching(/^Deal updated: Braces · Owner: owner → sam$/),
      expect.stringMatching(/^Deal updated: Braces · Value: /),
      "Deal reopened: Braces",
    ]));
    expect(activity.find((a) => a.title === "Deal moved: Braces · New lead → Qualified")!.by).toBe("owner");
    // Won is already its own line; no duplicate.
    expect(titles.filter((x) => /won/i.test(x)).length).toBeLessThanOrEqual(1);
  });

  it("formats amounts in the deal's currency", () => {
    expect(dealMoney("12500", "INR")).toBe("₹12,500");
    expect(dealMoney(null, "INR")).toBe("₹0");
    expect(dealMoney(5, "NOPE")).toBe("NOPE 5");
  });
});
