import { contacts, withService, withUser, workflowEvents, type UserTx } from "@asr/db";
import { randomBytes } from "node:crypto";
import { asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createContact,
  createCustomField,
  createCustomValue,
  createSubAccount,
  createWorkflow,
  runDueWorkflows,
  saveAgencyAiKey,
  saveAiCredential,
  setAgencyAiModel,
  setSubAccountAgencyAi,
  getAiConnection,
  saveWorkflow,
  setWorkflowStatus,
  UserFacingError,
  workflowInput,
  type AiClient,
  type AiCredential,
  type WorkflowStep,
} from "../src";
import { AI_PROVIDERS } from "../src/ai-providers";

// Automation step "Ask AI" (0328): the account's own AI key answers a prompt; {{ai.answer}}, saved to a field or value.
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });

const asked: { credential: AiCredential; prompt: string }[] = [];
let reply: (prompt: string) => string = (p) => `Answer to: ${p}`;
const ai = (credential: AiCredential): AiClient => ({
  provider: credential.provider,
  model: credential.model,
  async generate({ prompt }) {
    asked.push({ credential, prompt });
    const text = reply(prompt);
    if (text === "FAIL") throw new UserFacingError("Claude rejected the API key. Check it in AI settings.");
    return { data: { answer: text } as never, inputTokens: 30, outputTokens: 12 };
  },
});

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
});

afterAll(async () => {
  await t?.cleanup();
});

async function runSteps(name: string, steps: WorkflowStep[], contactId: string) {
  const wf = await as((tx) => createWorkflow(tx, scope(), name));
  await as((tx) => saveWorkflow(tx, subAccountId, wf, { name, trigger: { type: "tag_added", tag: "never" }, steps }));
  await as((tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
  await t.admin.execute(sql`insert into workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id) values (${agencyId}, ${subAccountId}, ${wf}, ${contactId})`);
  await runDueWorkflows(run, { ai });
  return t.admin.select().from(workflowEvents).where(eq(workflowEvents.workflowId, wf)).orderBy(asc(workflowEvents.createdAt));
}
const details = (events: { kind: string; detail: string | null }[]) => events.filter((e) => e.kind !== "enrolled" && e.kind !== "completed").map((e) => [e.kind, e.detail]);

describe("Ask AI step", () => {
  it("is skipped without an AI key, and the run carries on", async () => {
    const c = (await as((tx) => createContact(tx, scope(), { firstName: "Asha", email: "asha-ai@example.com" }))).id;
    const events = await runSteps("No key", [{ id: "a", type: "ai_prompt", prompt: "Hi", saveTo: "none", target: "" }, { id: "n", type: "add_note", body: "after" }], c);
    expect(details(events)[0]).toEqual(["skipped", "Ask AI: no AI key: add one under Settings → AI"]);
    expect(events.at(-1)!.kind).toBe("completed");
    expect(asked).toEqual([]);
  });

  it("answers with the account's key, fills merge fields, saves to a field and a custom value, and later steps see {{ai.answer}}", async () => {
    await as((tx) => saveAiCredential(tx, scope(), { provider: "anthropic", model: "claude-sonnet-5-5", apiKey: "sk-ant-test-key-1234567890" }));
    await as((tx) => createCustomField(tx, scope(), { label: "Enquiry summary", type: "text" }));
    await as((tx) => createCustomValue(tx, scope(), { name: "Daily tip", value: "old" }));
    const c = (await as((tx) => createContact(tx, scope(), { firstName: "Bala", email: "bala-ai@example.com" }))).id;
    reply = (p) => (p.includes("tip") ? "Floss daily." : `Bala wants braces`);
    const events = await runSteps(
      "Summarise",
      [
        { id: "a", type: "ai_prompt", prompt: "Summarise {{contact.first_name}}'s enquiry", saveTo: "field", target: "enquiry_summary" },
        { id: "n", type: "add_note", body: "AI said: {{ai.answer}} / field: {{contact.enquiry_summary}}" },
        { id: "b", type: "ai_prompt", prompt: "A dental tip", saveTo: "custom_value", target: "daily_tip" },
        { id: "m", type: "add_note", body: "Tip: {{custom_values.daily_tip}}" },
      ],
      c,
    );
    expect(asked.map((a) => a.prompt)).toEqual(["Summarise Bala's enquiry", "A dental tip"]);
    expect(asked[0]!.credential).toMatchObject({ provider: "anthropic", model: "claude-sonnet-5-5", apiKey: "sk-ant-test-key-1234567890" });
    expect(details(events).map((d) => d[1])).toEqual(["Ask AI → enquiry_summary: “Bala wants braces”", "Add note: AI said: {{ai.answer}} / field: {{contact.enquiry_summary}}", "Ask AI → {{custom_values.daily_tip}}: “Floss daily.”", "Add note: Tip: {{custom_values.daily_tip}}"]);
    const [row] = await t.admin.select({ cf: contacts.customFields }).from(contacts).where(eq(contacts.id, c));
    expect(row!.cf).toMatchObject({ enquiry_summary: "Bala wants braces" });
    const notes = await t.admin.execute<{ body: string }>(sql`select body from contact_notes where contact_id = ${c} order by created_at`);
    expect(notes.map((n) => n.body)).toEqual(["AI said: Bala wants braces / field: Bala wants braces", "Tip: Floss daily."]);
    // Each answer is one AI request (and its tokens) in the agency's usage.
    const usage = await t.admin.execute<{ meter: string; n: number }>(sql`select meter, sum(quantity)::int as n from usage_events where agency_id = ${agencyId} and meter like 'ai_%' group by meter order by meter`);
    expect(usage).toEqual([{ meter: "ai_requests", n: 2 }, { meter: "ai_tokens", n: 84 }]);
  });

  it("keeps {{ai.answer}} across a wait, and skips with the reason when the AI fails or the plan's limit is reached", async () => {
    const c = (await as((tx) => createContact(tx, scope(), { firstName: "Chitra", email: "chitra-ai@example.com" }))).id;
    reply = () => "Remember me";
    await runSteps("Across a wait", [{ id: "a", type: "ai_prompt", prompt: "x", saveTo: "none", target: "" }, { id: "w", type: "wait", amount: 1, unit: "minutes" }, { id: "n", type: "add_note", body: "Later: {{ai.answer}}" }], c);
    await t.admin.execute(sql`update workflow_enrollments set next_run_at = now() - interval '1 minute' where contact_id = ${c} and status = 'active'`);
    await runDueWorkflows(run, { ai });
    const [note] = await t.admin.execute<{ body: string }>(sql`select body from contact_notes where contact_id = ${c}`);
    expect(note!.body).toBe("Later: Remember me");

    reply = () => "FAIL";
    const failed = await runSteps("Fails", [{ id: "a", type: "ai_prompt", prompt: "x", saveTo: "none", target: "" }], c);
    expect(details(failed)[0]).toEqual(["skipped", "Ask AI: the AI couldn't answer: Claude rejected the API key. Check it in AI settings."]);

    await t.admin.execute(sql`update agencies set plan = 'free' where id = ${agencyId}`);
    await t.admin.execute(sql`insert into usage_events (agency_id, sub_account_id, meter, quantity) values (${agencyId}, ${subAccountId}, 'ai_requests', 200)`);
    reply = () => "never";
    const n = asked.length;
    const limited = await runSteps("Over the limit", [{ id: "a", type: "ai_prompt", prompt: "x", saveTo: "none", target: "" }], c);
    expect(details(limited)[0]).toEqual(["skipped", "Ask AI: this month's AI request limit has been reached"]);
    expect(asked.length).toBe(n);
  });

  it("needs the field or custom value it saves to", () => {
    const base = { name: "x", trigger: { type: "contact_created" } };
    expect(workflowInput.safeParse({ ...base, steps: [{ id: "a", type: "ai_prompt", prompt: "x", saveTo: "field" }] }).error?.issues[0]?.message).toBe("Choose the contact field for the “Ask AI” answer");
    expect(workflowInput.safeParse({ ...base, steps: [{ id: "a", type: "ai_prompt", prompt: "", saveTo: "none" }] }).success).toBe(false);
  });

  it("uses the agency's key when the account has none of its own, with the model the agency picked (Settings → AI)", async () => {
    // A second agency and client account, so the plan and usage above don't matter.
    const agency2 = await as((tx) => createAgency(tx, { name: "Second", slug: "second-ai" }));
    const sub2 = await as((tx) => createSubAccount(tx, { agencyId: agency2, name: "Gym" }));
    const scope2 = { agencyId: agency2, subAccountId: sub2, userId: owner };
    const c = (await as((tx) => createContact(tx, scope2, { firstName: "Divya", email: "divya-ai@example.com" }))).id;
    const runIn = async (name: string) => {
      const wf = await as((tx) => createWorkflow(tx, scope2, name));
      await as((tx) => saveWorkflow(tx, sub2, wf, { name, trigger: { type: "tag_added", tag: "never" }, steps: [{ id: "a", type: "ai_prompt", prompt: name, saveTo: "none", target: "" }] }));
      await as((tx) => setWorkflowStatus(tx, sub2, wf, "active"));
      await t.admin.execute(sql`insert into workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id) values (${agency2}, ${sub2}, ${wf}, ${c})`);
      await runDueWorkflows(run, { ai });
      return asked.find((a) => a.prompt === name)?.credential;
    };
    reply = () => "ok";
    await as((tx) => saveAgencyAiKey(tx, agency2, { provider: "openai", apiKey: "sk-agency-test-key-1234567890" }));
    expect(await runIn("agency default model")).toMatchObject({ provider: "openai", model: AI_PROVIDERS.openai.defaultModel, apiKey: "sk-agency-test-key-1234567890" });
    await as((tx) => setAgencyAiModel(tx, agency2, "openai", "gpt-5-mini"));
    expect(await runIn("agency picked model")).toMatchObject({ provider: "openai", model: "gpt-5-mini" });
    // The agency turns its AI off for this account: the step doesn't fall back to the agency's key.
    await as((tx) => setSubAccountAgencyAi(tx, sub2, false));
    expect(await as((tx) => getAiConnection(tx, sub2))).toMatchObject({ agency: "off", inUse: null });
    expect(await runIn("agency off")).toBeUndefined();
    await as((tx) => setSubAccountAgencyAi(tx, sub2, true));
    expect((await as((tx) => getAiConnection(tx, sub2))).inUse).toEqual({ source: "agency", label: "Your agency's AI" });
    // The account's own key takes over.
    await as((tx) => saveAiCredential(tx, scope2, { provider: "anthropic", model: "claude-sonnet-5-5", apiKey: "sk-ant-own-test-key-1234567890" }));
    expect(await runIn("own key")).toMatchObject({ provider: "anthropic", apiKey: "sk-ant-own-test-key-1234567890" });
  });
});
