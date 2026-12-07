import { withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { buildWorkflowWithAi, createAgency, createForm, createSubAccount, createWorkflow, getWorkflow, loadWorkflowCatalog, saveWorkflow, workflowAiPrompt, type AiClient, type BrandContext } from "../src";

// docs/AUTOMATIONS-MCP.md "Build with AI".
let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let formId: string;
const as = <T>(user: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: user }, fn);
const brand: BrandContext = { businessName: "Smile Dental", primaryColor: null, voice: "Warm", facts: [] };

const prompts: string[] = [];
let answers: Record<string, unknown>[] = [];
const fakeAi: AiClient = {
  provider: "anthropic",
  model: "test-model",
  async generate({ prompt, schema }) {
    prompts.push(prompt);
    return { data: schema.parse(answers.shift()), inputTokens: 100, outputTokens: 50 };
  },
};
const answer = (trigger: unknown, steps: unknown[], exitOn: unknown[] = []) => ({
  name: "Consultation follow-up",
  summary: "Welcomes new consultation leads and reminds the team to call.",
  trigger_json: JSON.stringify(trigger),
  steps_json: JSON.stringify(steps),
  exit_on_json: JSON.stringify(exitOn),
});

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await t.admin.execute(sql`update public.agencies set plan = 'pro' where id = ${agencyId}`);
  formId = await as(owner, (tx) => createForm(tx, { agencyId, subAccountId, userId: owner }, "Free consultation"));
});
afterAll(async () => {
  await t?.cleanup();
});

describe("Build with AI", () => {
  it("gives the AI the account's own ids and the step reference", async () => {
    const catalog = await as(owner, (tx) => loadWorkflowCatalog(tx, subAccountId));
    expect(catalog.forms).toEqual([{ id: formId, name: "Free consultation" }]);
    const { system, prompt } = workflowAiPrompt(brand, catalog, "Follow up consultation leads");
    expect(system).toContain(`Free consultation = ${formId}`);
    expect(system).toContain("send_whatsapp (");
    expect(system).toContain("Don't use these steps: delete_contact");
    expect(system).toContain("Tone of voice for messages: Warm");
    expect(prompt).toBe("Build this automation: Follow up consultation leads");
  });

  it("builds a checked draft, fixing a first answer that doesn't pass", async () => {
    const catalog = await as(owner, (tx) => loadWorkflowCatalog(tx, subAccountId));
    const madeUp = "11111111-2222-3333-4444-555555555555";
    answers = [
      answer({ type: "form_submitted", formIds: [madeUp] }, [{ type: "add_tag", tag: "lead" }]),
      answer({ type: "form_submitted", formIds: [formId] }, [
        { type: "send_whatsapp", channel: "qr", body: "Hi {{contact.first_name}}, thanks for booking a consultation!" },
        { type: "wait", amount: 1, unit: "days" },
        { type: "send_email", subject: "What to expect", text: "Hi {{contact.first_name}},\n\nHere's what happens at your visit." },
        { type: "if_else", condition: "booked", yes: [{ type: "add_tag", tag: "booked" }], no: [{ type: "create_task", title: "Call {{contact.first_name}}", body: "", dueAmount: 1, dueUnit: "days", assignTo: "owner" }] },
      ], [{ type: "appointment_booked" }]),
    ];
    const r = await buildWorkflowWithAi(fakeAi, brand, catalog, "When the consultation form is filled in, welcome them and follow up");
    expect(r.attempts).toBe(2);
    expect(r.usage).toEqual({ inputTokens: 200, outputTokens: 100 });
    expect(prompts.at(-1)).toContain("isn't in the account's list");
    const wf = r.workflow;
    expect(wf.trigger).toMatchObject({ type: "form_submitted", formIds: [formId] });
    expect(wf.steps.map((s) => s.type)).toEqual(["send_whatsapp", "wait", "send_email", "if_else"]);
    expect(wf.steps[2]).toMatchObject({ type: "send_email", subject: "What to expect", body: "Hi {{contact.first_name}},\n\nHere's what happens at your visit.", design: null });
    expect(new Set(wf.steps.map((s) => s.id)).size).toBe(4);
    expect(wf.exitOn).toEqual([{ type: "appointment_booked" }]);

    // Saved as a draft like any workflow (the action does this).
    const saved = await as(owner, async (tx) => {
      const id = await createWorkflow(tx, { agencyId, subAccountId, userId: owner }, wf.name);
      await saveWorkflow(tx, subAccountId, id, { name: wf.name, trigger: wf.trigger, steps: wf.steps, exitOn: wf.exitOn });
      return getWorkflow(tx, subAccountId, id);
    });
    expect(saved).toMatchObject({ name: "Consultation follow-up", status: "draft" });
    expect(saved!.steps).toHaveLength(4);
  });

  it("gives repeated step ids new ones and counts the steps inside If / else branches", async () => {
    const catalog = await as(owner, (tx) => loadWorkflowCatalog(tx, subAccountId));
    const tag = (id: string | undefined, t: string) => ({ ...(id ? { id } : {}), type: "add_tag", tag: t });
    answers = [
      answer({ type: "tag_added", tag: "lead" }, [
        tag("s1", "a"),
        tag("s1", "b"),
        tag(undefined, "c"),
        { id: "ai4", type: "if_else", condition: "has_tag", tag: "vip", yes: [tag("s1", "d")], no: [tag("ai4", "e")] },
      ]),
    ];
    const r = await buildWorkflowWithAi(fakeAi, brand, catalog, "Tag new leads a, b and c, then d for VIPs, else e");
    const ids = r.workflow.steps.flatMap((s) => (s.type === "if_else" ? [s.id, ...s.yes.map((x) => x.id), ...s.no.map((x) => x.id)] : [s.id]));
    expect(ids).toEqual(["s1", "ai2", "ai3", "ai4", "ai5", "ai6"]);

    const many = Array.from({ length: 15 }, (_, i) => tag(undefined, `t${i}`));
    const branchy = answer({ type: "tag_added", tag: "lead" }, [{ type: "if_else", condition: "has_tag", tag: "vip", yes: many, no: [] }, ...many.slice(0, 5)]);
    answers = [branchy, branchy];
    await expect(buildWorkflowWithAi(fakeAi, brand, catalog, "Lots of tags for VIPs and everyone")).rejects.toThrow("at most 20 steps");
  });

  it("refuses blocked steps and gives up after the second try", async () => {
    const catalog = await as(owner, (tx) => loadWorkflowCatalog(tx, subAccountId));
    answers = [answer({ type: "tag_added", tag: "spam" }, [{ type: "delete_contact" }]), answer({ type: "inbound_webhook" }, [{ type: "add_tag", tag: "x" }])];
    await expect(buildWorkflowWithAi(fakeAi, brand, catalog, "Delete everyone tagged spam")).rejects.toThrow("didn't pass the checks (Don't use the inbound_webhook trigger.)");
    expect(prompts.at(-1)).toContain("don't use delete_contact steps");
    await expect(buildWorkflowWithAi(fakeAi, brand, catalog, "short")).rejects.toThrow("Describe the automation");
    answers = [answer({ type: "tag_added", tag: "lead" }, [{ type: "wait", amount: 0, unit: "days" }]), answer({ type: "tag_added", tag: "lead" }, [])];
    await expect(buildWorkflowWithAi(fakeAi, brand, catalog, "Tag leads and wait a bit")).rejects.toThrow("Add at least one step.");
  });
});
