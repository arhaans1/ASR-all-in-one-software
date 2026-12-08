import { contacts, withService, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { checkWorkflowSteps, compileWorkflow, createAgency, createContact, createSubAccount, createWorkflow, emailSteps, programPositions, runDueWorkflows, saveWorkflow, setWorkflowStatus, workflowProgress, type WorkflowStep } from "../src";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
});

afterAll(async () => {
  await t?.cleanup();
});

const tag = (id: string, name: string) => ({ id, type: "add_tag" as const, tag: name });
const cond = { tag: "", field: "", value: "" };
const route: WorkflowStep = {
  id: "route",
  type: "if_else",
  condition: "has_tag",
  ...cond,
  tag: "hot",
  yes: [tag("y1", "path-hot")],
  branches: [
    { id: "warm", condition: "has_tag", ...cond, tag: "warm", steps: [tag("w1", "path-warm"), tag("w2", "path-warm-2")] },
    { id: "phone", condition: "has_phone", ...cond, steps: [tag("p1", "path-phone")] },
  ],
  no: [tag("n1", "path-cold")],
};

describe("If / else: else if branches", () => {
  it("compile to a test per branch; the first that matches runs, the rest jump to the end", () => {
    const p = compileWorkflow([route, tag("end", "done")]);
    expect(p.map((o) => (o.op === "goto" ? `goto ${o.to}` : o.op === "if" ? `if ${o.step.id} else→${o.elseAt}` : o.step.id))).toEqual([
      "if route else→3",
      "y1",
      "goto 11",
      "if warm else→7",
      "w1",
      "w2",
      "goto 11",
      "if phone else→10",
      "p1",
      "goto 11",
      "n1",
      "end",
    ]);
    expect(programPositions([route]).get("phone")).toBe(7);
    // Without branches the program is unchanged.
    expect(compileWorkflow([{ ...route, branches: [] }]).map((o) => o.op)).toEqual(["if", "run", "goto", "run"]);
    expect(compileWorkflow([{ ...route, branches: undefined }]).map((o) => o.op)).toEqual(["if", "run", "goto", "run"]);
  });

  it("check and number steps inside branches", () => {
    const stored = checkWorkflowSteps([route]);
    expect(stored[0]).toMatchObject({ branches: [{ id: "warm", steps: [{ id: "w1" }, { id: "w2" }] }, { id: "phone", condition: "has_phone" }] });
    expect(() => checkWorkflowSteps([{ ...route, branches: [{ id: "b", condition: "has_tag", steps: [{ id: "x", type: "add_tag" }] }] }])).toThrow(/Step 1 else if 1 step 1 \(add_tag\) tag:/);
    const withEmail = { ...route, branches: [{ id: "b", condition: "paid", ...cond, steps: [{ id: "e", type: "send_email", subject: "Thanks", body: "Hi", design: null }] }], no: [{ id: "e2", type: "send_email", subject: "Later", body: "Hi", design: null }] };
    expect(emailSteps([withEmail]).map((e) => e.label)).toEqual(["Email 1: Thanks", "Email 2: Later"]);
  });

  it("route each contact down the first matching branch", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const wf = await as(owner, (tx) => createWorkflow(tx, scope, "Routing"));
    const save = (steps: WorkflowStep[]) => as(owner, (tx) => saveWorkflow(tx, subAccountId, wf, { name: "Routing", trigger: { type: "contact_created" }, steps }));
    // A branch's condition is checked like the main one; ids stay unique.
    await expect(save([{ ...route, branches: [{ id: "warm", condition: "has_tag", ...cond, steps: [] }] }])).rejects.toThrow("Choose the tag");
    await expect(save([{ ...route, branches: [{ id: "y1", condition: "paid", ...cond, steps: [] }] }])).rejects.toThrow("same id");
    await expect(save([{ ...route, branches: [{ id: "d", condition: "paid", ...cond, steps: [{ id: "del", type: "delete_contact" }, tag("x", "x")] }] }])).rejects.toThrow("must be the last step");
    await save([route, tag("end", "done")]);
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));

    const hot = (await as(owner, (tx) => createContact(tx, scope, { firstName: "Hari", email: "hari@example.com", tags: ["hot", "warm"] }))).id;
    const warm = (await as(owner, (tx) => createContact(tx, scope, { firstName: "Wasim", email: "wasim@example.com", phone: "+919800000001", tags: ["warm"] }))).id;
    const phone = (await as(owner, (tx) => createContact(tx, scope, { firstName: "Priya", phone: "+919800000002" }))).id;
    const cold = (await as(owner, (tx) => createContact(tx, scope, { firstName: "Chetan", email: "chetan@example.com" }))).id;
    expect(await runDueWorkflows(run, {})).toMatchObject({ claimed: 4, completed: 4 });

    const tagsOf = async (id: string) => (await t.admin.select({ tags: contacts.tags }).from(contacts).where(eq(contacts.id, id)))[0]!.tags.sort();
    expect(await tagsOf(hot)).toEqual(["done", "hot", "path-hot", "warm"]);
    expect(await tagsOf(warm)).toEqual(["done", "path-warm", "path-warm-2", "warm"]);
    expect(await tagsOf(phone)).toEqual(["done", "path-phone"]);
    expect(await tagsOf(cold)).toEqual(["done", "path-cold"]);
    const details = (await as(owner, (tx) => workflowProgress(tx, wf))).recent.map((r) => r.detail);
    expect(details).toEqual(expect.arrayContaining(["If they have the tag “warm”: yes", "If they have the tag “warm”: no", expect.stringMatching(/^If .*phone.*: yes$/)]));
  });
});
