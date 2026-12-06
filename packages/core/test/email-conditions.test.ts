import { withService, withUser, workflowEvents, type UserTx } from "@asr/db";
import { asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createContact, createSubAccount, createWorkflow, describeStep, runDueWorkflows, saveWorkflow, setWorkflowStatus, workflowInput, type WorkflowStep } from "../src";

// If / else and "Wait until" on whether the contact opened / clicked this automation's email (0334).
let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
});

afterAll(async () => {
  await t?.cleanup();
});

let n = 0;
/** A contact in a new active automation with `steps` (not run yet), and a way to record its emails. */
async function enrolled(steps: WorkflowStep[] = [{ id: "w", type: "wait", amount: 1, unit: "days" }]) {
  const contactId = (await as((tx) => createContact(tx, scope(), { firstName: `P${++n}`, email: `p${n}@example.com` }))).id;
  const wf = await as((tx) => createWorkflow(tx, scope(), `Flow ${n}`));
  await as((tx) => saveWorkflow(tx, subAccountId, wf, { name: `Flow ${n}`, trigger: { type: "tag_added", tag: "never" }, steps }));
  await as((tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
  const [en] = await t.admin.execute<{ id: string }>(sql`insert into workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id, enrolled_at) values (${agencyId}, ${subAccountId}, ${wf}, ${contactId}, now() - interval '1 hour') returning id`);
  const [cv] = await t.admin.execute<{ id: string }>(sql`insert into conversations (agency_id, sub_account_id, contact_id) values (${agencyId}, ${subAccountId}, ${contactId}) returning id`);
  /** An email this automation sent them (`ago`: minutes ago), optionally opened / clicked. */
  const email = async (stepId: string, opts: { opened?: boolean; clicked?: boolean; ago?: number; workflowId?: string } = {}) => {
    const at = sql`now() - make_interval(mins => ${opts.ago ?? 10})`;
    await t.admin.execute(
      sql`insert into messages (agency_id, sub_account_id, conversation_id, direction, channel, body, status, workflow_id, workflow_step_id, created_at, opened_at, clicked_at)
          values (${agencyId}, ${subAccountId}, ${cv!.id}, 'outbound', 'email', 'Hi', 'sent', ${opts.workflowId ?? wf}, ${stepId}, ${at},
                  ${opts.opened || opts.clicked ? sql`now()` : null}, ${opts.clicked ? sql`now()` : null})`,
    );
  };
  const check = async (kind: string, field = "") => (await run((tx) => tx.execute<{ ok: boolean }>(sql`select app.workflow_check(${en!.id}, ${kind}, '', ${field}, '') as ok`)))[0]!.ok;
  return { wf, enrollmentId: en!.id, contactId, email, check };
}
const details = async (wf: string) =>
  (await t.admin.select().from(workflowEvents).where(eq(workflowEvents.workflowId, wf)).orderBy(asc(workflowEvents.createdAt)))
    .filter((e) => e.kind !== "enrolled" && e.kind !== "completed")
    .map((e) => [e.kind, e.detail]);

describe("Email opened / clicked conditions", () => {
  it("If / else: an email of this run of this automation, any or one step's; a click counts as an open", async () => {
    const a = await enrolled();
    expect(await a.check("opened_email")).toBe(false);
    await a.email("e1"); // sent, not opened
    await a.email("e2", { opened: true, ago: 120 }); // before this run began
    const other = await enrolled();
    await a.email("e3", { opened: true, workflowId: other.wf }); // another automation's email
    expect(await a.check("opened_email")).toBe(false);
    await a.email("e2", { clicked: true });
    expect(await a.check("opened_email")).toBe(true);
    expect(await a.check("clicked_email")).toBe(true);
    expect(await a.check("opened_email", "e2")).toBe(true);
    expect(await a.check("opened_email", "e1")).toBe(false);
    expect(await a.check("clicked_email", "e1")).toBe(false);
  });

  it("branches a run on it, and Wait until carries on once they click", async () => {
    const steps: WorkflowStep[] = [
      { id: "b", type: "if_else", condition: "opened_email", tag: "", field: "e1", value: "", yes: [{ id: "y", type: "add_note", body: "opened" }], no: [{ id: "n", type: "add_note", body: "not opened" }] },
      { id: "w", type: "wait_until", condition: "clicked", tag: "", stepId: "", amount: 2, unit: "days" },
      { id: "after", type: "add_note", body: "clicked" },
    ];
    expect(describeStep(steps[0]!)).toBe("If they opened the chosen email");
    expect(describeStep(steps[1]!)).toBe("Wait until they click a link in the email (at most 2 days)");
    const a = await enrolled(steps);
    await a.email("e1", { opened: true });
    await runDueWorkflows(run);
    const first = (await details(a.wf)).map((d) => d[1]);
    expect(first.slice(0, 2)).toEqual(["If they opened the chosen email: yes", "Add note: opened"]);
    expect(first[2]).toMatch(/^Wait until they click a link in the email \(at most 2 days\) \(until .+ at the latest\)$/);

    await a.email("e1", { clicked: true });
    await t.admin.execute(sql`update workflow_enrollments set next_run_at = now() where id = ${a.enrollmentId}`);
    await runDueWorkflows(run);
    const d = (await details(a.wf)).map((x) => x[1]);
    expect(d.slice(-2)).toEqual(["Wait until they click a link in the email (at most 2 days): they did", "Add note: clicked"]);
  });

  it("accepts the settings, and only the runner can call the helper", async () => {
    const base = { name: "x", trigger: { type: "contact_created" } };
    expect(workflowInput.parse({ ...base, steps: [{ id: "w", type: "wait_until", condition: "opened", amount: 1, unit: "days" }] }).steps[0]).toMatchObject({ stepId: "" });
    expect(workflowInput.safeParse({ ...base, steps: [{ id: "b", type: "if_else", condition: "clicked_email", yes: [], no: [] }] }).success).toBe(true);
    const [g] = await t.admin.execute<{ a: boolean; s: boolean }>(
      sql`select has_function_privilege('authenticated', 'app.workflow_email_engaged(uuid, text, text)', 'execute') as a, has_function_privilege('app_service', 'app.workflow_email_engaged(uuid, text, text)', 'execute') as s`,
    );
    expect(g).toEqual({ a: false, s: true });
  });
});
