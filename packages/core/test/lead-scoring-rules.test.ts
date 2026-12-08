import { contacts, subAccountMembers, withService, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createContact, createSubAccount, deleteScoreRule, getWorkflow, listScoreRules, listWorkflows, runDueWorkflows, saveScoreRule, saveWorkflow, scoreRuleFrom, scoreRuleTrigger, SCORE_EVENTS, SCORE_RULE_FOLDER, setScoreRuleOn, type ScoreEvent } from "../src";

let t: TestDb;
let owner: string;
let member: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  member = await t.createUser("member@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: member, role: "user", modules: ["contacts", "automations"] });
});

afterAll(async () => {
  await t?.cleanup();
});

describe("lead scoring rules", () => {
  it("every event's trigger reads back as the same rule", () => {
    const ref = "11111111-2222-4333-8444-555555555555";
    for (const event of Object.keys(SCORE_EVENTS) as ScoreEvent[]) {
      const r = SCORE_EVENTS[event].ref === "tag" ? "vip" : SCORE_EVENTS[event].ref ? ref : "";
      const rule = scoreRuleFrom({ id: "w", name: "n", status: "active", trigger: scoreRuleTrigger(event, r), steps: [{ id: "score", type: "adjust_score", mode: "subtract", amount: 5 }] });
      expect(rule, event).toMatchObject({ event, ref: r, points: -5 });
    }
    // Changed in the builder into something more: no longer a rule.
    expect(scoreRuleFrom({ id: "w", name: "n", status: "active", trigger: scoreRuleTrigger("tag_added", "x"), steps: [{ id: "a", type: "add_tag", tag: "y" }] })).toBeNull();
    expect(scoreRuleFrom({ id: "w", name: "n", status: "active", trigger: { type: "email_event", event: "opened", source: "workflow", broadcastId: null, workflowId: null }, steps: [{ id: "score", type: "adjust_score", mode: "add", amount: 5 }] })).toBeNull();
  });

  it("are automations in the Lead scoring folder that change the score", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    await expect(as(owner, (tx) => saveScoreRule(tx, scope, null, { event: "tag_added", ref: "", points: 5 }))).rejects.toThrow("Choose the tag");
    await expect(as(owner, (tx) => saveScoreRule(tx, scope, null, { event: "email_opened", points: 0 }))).rejects.toThrow("other than 0");
    await expect(as(member, (tx) => saveScoreRule(tx, { ...scope, userId: member }, null, { event: "email_opened", points: 1 }))).rejects.toThrow("Only admins");

    const hot = await as(owner, (tx) => saveScoreRule(tx, scope, null, { event: "tag_added", ref: "hot", points: 20 }));
    const reply = await as(owner, (tx) => saveScoreRule(tx, scope, null, { event: "customer_replied", points: 3 }));
    const cold = await as(owner, (tx) => saveScoreRule(tx, scope, null, { event: "tag_added", ref: "cold", points: -15 }));
    const list = await as(owner, (tx) => listWorkflows(tx, subAccountId));
    expect(list.filter((w) => w.folder === SCORE_RULE_FOLDER).map((w) => [w.name, w.status])).toEqual(
      expect.arrayContaining([
        ["Gets a tag: hot (+20)", "active"],
        ["Replies (email or WhatsApp) (+3)", "active"],
        ["Gets a tag: cold (-15)", "active"],
      ]),
    );

    // Edit one, pause one; one changed in the builder is listed apart.
    await as(owner, (tx) => saveScoreRule(tx, scope, hot, { event: "tag_added", ref: "hot", points: 25 }));
    await as(owner, (tx) => setScoreRuleOn(tx, subAccountId, reply, false));
    const w = (await as(owner, (tx) => getWorkflow(tx, subAccountId, cold)))!;
    const other = await as(owner, (tx) => saveScoreRule(tx, scope, null, { event: "email_clicked", points: 2 }));
    await as(owner, (tx) => saveWorkflow(tx, subAccountId, other, { name: "Clicks and tags", trigger: scoreRuleTrigger("email_clicked", ""), steps: [{ id: "score", type: "adjust_score", mode: "add", amount: 2 }, { id: "t", type: "add_tag", tag: "clicker" }] }));
    const { rules, other: changed } = await as(owner, (tx) => listScoreRules(tx, subAccountId));
    expect(rules.map((r) => [r.event, r.ref, r.points, r.status])).toEqual([
      ["tag_added", "hot", 25, "active"],
      ["customer_replied", "", 3, "paused"],
      ["tag_added", "cold", -15, "active"],
    ]);
    expect(changed.map((c) => c.name)).toEqual(["Clicks and tags"]);
    expect(w.name).toBe("Gets a tag: cold (-15)");

    // They score contacts like any automation.
    const c = (await as(owner, (tx) => createContact(tx, scope, { firstName: "Hema", email: "hema@example.com", tags: ["hot", "cold"] }))).id;
    await runDueWorkflows(run, {});
    const [row] = await t.admin.select({ score: contacts.leadScore }).from(contacts).where(eq(contacts.id, c));
    expect(row!.score).toBe(10);

    await as(owner, (tx) => deleteScoreRule(tx, subAccountId, cold));
    expect((await as(owner, (tx) => listScoreRules(tx, subAccountId))).rules).toHaveLength(2);
  });
});
