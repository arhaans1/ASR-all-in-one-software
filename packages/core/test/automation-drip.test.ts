import { withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createContact, createSubAccount, createWorkflow, describeStep, runDueWorkflows, saveWorkflow, setWorkflowStatus, workflowInput } from "../src";

// Automation step "Drip" (0329): at most N contacts every X minutes / hours / days; the rest wait for the next batch.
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
async function enroll(wf: string, count: number) {
  for (let i = 0; i < count; i++) {
    const c = (await as((tx) => createContact(tx, scope(), { firstName: `P${++n}`, email: `p${n}@example.com` }))).id;
    await t.admin.execute(sql`insert into workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id) values (${agencyId}, ${subAccountId}, ${wf}, ${c})`);
  }
}
const notes = async (wf: string) =>
  Number((await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from contact_notes where contact_id in (select contact_id from workflow_enrollments where workflow_id = ${wf})`))[0]!.n);
/** Minutes from now until each waiting run is due, rounded. */
const waiting = async (wf: string) =>
  (await t.admin.execute<{ m: number }>(sql`select round(extract(epoch from next_run_at - now()) / 60)::int as m from workflow_enrollments where workflow_id = ${wf} and status = 'active' order by next_run_at`)).map((r) => r.m);

describe("Drip step", () => {
  it("lets a batch through now and gives the rest later batches, counted across runs", async () => {
    const wf = await as((tx) => createWorkflow(tx, scope(), "Drip"));
    await as((tx) =>
      saveWorkflow(tx, subAccountId, wf, {
        name: "Drip",
        trigger: { type: "tag_added", tag: "never" },
        steps: [
          { id: "d", type: "drip", batchSize: 2, every: 1, unit: "hours" },
          { id: "n", type: "add_note", body: "released" },
        ],
      }),
    );
    await as((tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));

    await enroll(wf, 5);
    await runDueWorkflows(run);
    expect(await notes(wf)).toBe(2);
    expect(await waiting(wf)).toEqual([60, 60, 120]);
    const [ev] = await t.admin.execute<{ detail: string }>(sql`select detail from workflow_events where workflow_id = ${wf} and kind = 'waiting' limit 1`);
    expect(ev!.detail).toMatch(/^Drip: 2 contacts every hour \(next batch at /);

    // A later contact joins the last batch with room (the third, due in 2 hours), then the one after.
    await enroll(wf, 2);
    await runDueWorkflows(run);
    expect(await waiting(wf)).toEqual([60, 60, 120, 120, 180]);

    // When their time comes, they carry on.
    await t.admin.execute(sql`update workflow_enrollments set next_run_at = now() - interval '1 minute' where workflow_id = ${wf} and status = 'active' and next_run_at < now() + interval '61 minutes'`);
    await runDueWorkflows(run);
    expect(await notes(wf)).toBe(4);

    // Once the last batch is more than an interval ago, a new contact goes straight through.
    await t.admin.execute(sql`update workflow_enrollments set status = 'completed' where workflow_id = ${wf}`);
    await t.admin.execute(
      sql`update workflow_enrollments set context = context || jsonb_build_object('dripAt', to_char((now() - interval '5 hours') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')) where workflow_id = ${wf}`,
    );
    await enroll(wf, 1);
    await runDueWorkflows(run);
    expect(await notes(wf)).toBe(5);
  });

  it("checks its settings, and only the runner can pick batches", async () => {
    const base = { name: "x", trigger: { type: "contact_created" } };
    expect(workflowInput.safeParse({ ...base, steps: [{ id: "d", type: "drip", batchSize: 0, every: 1, unit: "hours" }] }).success).toBe(false);
    const parsed = workflowInput.parse({ ...base, steps: [{ id: "d", type: "drip" }] }).steps[0]!;
    expect(parsed).toMatchObject({ batchSize: 50, every: 1, unit: "hours" });
    expect(describeStep({ id: "d", type: "drip", batchSize: 1, every: 3, unit: "days" })).toBe("Drip: 1 contact every 3 days");
    const [g] = await t.admin.execute<{ auth: boolean; svc: boolean }>(
      sql`select has_function_privilege('authenticated', 'app.workflow_drip_slot(uuid, text, int, int)', 'execute') as auth, has_function_privilege('app_service', 'app.workflow_drip_slot(uuid, text, int, int)', 'execute') as svc`,
    );
    expect(g).toEqual({ auth: false, svc: true });
  });
});
