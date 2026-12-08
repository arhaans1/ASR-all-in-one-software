import { contacts, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createContact, createSubAccount, createWorkflow, getWorkflow, runDueWorkflows, saveWorkflow, setWorkflowStatus, workflowProgress, type WorkflowStep } from "../src";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await t.admin.execute(sql`update sub_accounts set timezone = 'Asia/Kolkata' where id = ${subAccountId}`);
});

afterAll(async () => {
  await t?.cleanup();
});

// docs/AUTOMATIONS-MCP.md "Time window". 2026-12-12 is a Saturday; India is UTC+5:30.
describe("Workflow time window", () => {
  it("holds a message back until the window opens; other steps run straight away", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const steps: WorkflowStep[] = [
      { id: "a", type: "add_tag", tag: "a" },
      { id: "m", type: "send_whatsapp", body: "Hi {{contact.first_name}}" } as WorkflowStep,
      { id: "b", type: "add_tag", tag: "b" },
    ];
    const window = { days: ["mon", "tue", "wed", "thu", "fri"] as ("mon" | "tue" | "wed" | "thu" | "fri")[], from: "09:00", to: "18:00" };
    const wf = await as((tx) => createWorkflow(tx, scope, "Office hours"));
    const save = (sendWindow: unknown) => as((tx) => saveWorkflow(tx, subAccountId, wf, { name: "Office hours", trigger: { type: "tag_added", tag: "never" }, steps, sendWindow: sendWindow as typeof window }));
    await expect(save({ ...window, days: [] })).rejects.toThrow("Pick at least one day for the time window");
    await expect(save({ ...window, from: "18:00", to: "09:00" })).rejects.toThrow("end after it starts");
    await save(window);
    expect((await as((tx) => getWorkflow(tx, subAccountId, wf)))!.sendWindow).toEqual(window);
    // Not sent: left as it is.
    await as((tx) => saveWorkflow(tx, subAccountId, wf, { name: "Office hours", trigger: { type: "tag_added", tag: "never" }, steps }));
    expect((await as((tx) => getWorkflow(tx, subAccountId, wf)))!.sendWindow).toEqual(window);
    await as((tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));

    const enroll = async (name: string) => {
      const c = (await as((tx) => createContact(tx, scope, { firstName: name, phone: `+9198000000${name.length}${name.charCodeAt(0) % 10}` }))).id;
      await t.admin.execute(sql`insert into workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id) values (${agencyId}, ${subAccountId}, ${wf}, ${c})`);
      return c;
    };
    const tags = async (id: string) => (await t.admin.select({ tags: contacts.tags }).from(contacts).where(eq(contacts.id, id)))[0]!.tags.sort();
    const enrollment = async (id: string) => (await t.admin.execute<{ next_run_at: Date; status: string; current_step: number }>(sql`select next_run_at, status, current_step from workflow_enrollments where contact_id = ${id}`))[0]!;

    // Saturday noon: the tag goes on, the message waits for Monday 09:00 (03:30 UTC).
    const sat = await enroll("Saturday");
    await runDueWorkflows(run, { now: () => new Date("2026-12-12T06:30:00Z") });
    expect(await tags(sat)).toEqual(["a"]);
    let e = await enrollment(sat);
    expect(e.status).toBe("active");
    expect(e.current_step).toBe(1);
    expect(new Date(e.next_run_at).toISOString()).toBe("2026-12-14T03:29:55.000Z");
    const details = (await as((tx) => workflowProgress(tx, wf))).recent.map((r) => `${r.kind} ${r.detail}`);
    expect(details).toContainEqual(expect.stringMatching(/^waiting WhatsApp: .*: outside the time window \(Mon–Fri 09:00–18:00\), waits until 2026-12-14 03:30 UTC$/));

    // Monday, 5 seconds before it opens: sent now (the runner ticks once a minute), then the rest.
    await t.admin.execute(sql`update workflow_enrollments set next_run_at = now() - interval '1 second' where contact_id = ${sat}`);
    await runDueWorkflows(run, { now: () => new Date("2026-12-14T03:29:55Z") });
    expect(await tags(sat)).toEqual(["a", "b"]);
    e = await enrollment(sat);
    expect(e.status).toBe("completed");
    const after = (await as((tx) => workflowProgress(tx, wf))).recent.map((r) => `${r.kind} ${r.detail}`);
    expect(after).toContainEqual(expect.stringMatching(/WhatsApp isn't connected/));

    // Monday 11:00: inside, straight through.
    const mon = await enroll("Monday");
    await runDueWorkflows(run, { now: () => new Date("2026-12-14T05:30:00Z") });
    expect(await tags(mon)).toEqual(["a", "b"]);
    expect((await enrollment(mon)).status).toBe("completed");

    // Turned off (null): any time.
    await save(null);
    expect((await as((tx) => getWorkflow(tx, subAccountId, wf)))!.sendWindow).toBeNull();
    const sun = await enroll("Sunday");
    await runDueWorkflows(run, { now: () => new Date("2026-12-13T16:30:00Z") });
    expect(await tags(sun)).toEqual(["a", "b"]);
  });
});
