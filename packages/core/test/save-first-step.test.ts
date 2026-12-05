import { contactNotes, workflowEnrollments, workflowEvents, withAnon, withUser, type UserTx } from "@asr/db";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createForm,
  createSubAccount,
  createWorkflow,
  FormValidationError,
  FUNNEL_TEMPLATES,
  getForm,
  listContacts,
  newField,
  saveForm,
  saveFormLead,
  saveWorkflow,
  setWorkflowStatus,
  submitForm,
  type FormField,
  type ResolveMx,
} from "../src";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let formId: string;
let workflowId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const visitor = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);
const mx: ResolveMx = async () => [{ exchange: "mx.example.net", priority: 10 }];

const FIELDS: FormField[] = [
  { ...newField("first_name", "name"), required: true },
  { ...newField("phone", "phone"), required: true },
  { ...newField("email", "email"), required: true },
  { ...newField("page_break", "step2"), label: "A few questions" },
  { ...newField("text", "business"), label: "Your business", required: true },
];

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  const scope = { agencyId, subAccountId, userId: owner };
  formId = await as(owner, (tx) => createForm(tx, scope, "Application", { fields: FIELDS }));
  workflowId = await as(owner, (tx) => createWorkflow(tx, scope, "Didn't finish"));
  await as(owner, (tx) =>
    saveWorkflow(tx, subAccountId, workflowId, {
      name: "Didn't finish",
      trigger: { type: "form_started", formId },
      steps: [{ id: "w", type: "wait", amount: 20, unit: "minutes" }, { id: "t", type: "add_tag", tag: "nudged" }],
      exitOn: [{ type: "form_submitted" }],
    }),
  );
  await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, workflowId, "active"));
});

afterAll(async () => {
  await t?.cleanup();
});

const step1 = { name: "Neha", phone: "98111 22233", email: "neha@smile-clinic.in" };

describe("save the lead after the first step", () => {
  it("is off by default: the form only saves on submit", async () => {
    expect((await as(owner, (tx) => getForm(tx, subAccountId, formId)))!.settings.saveFirstStep).toBe(false);
    await expect(visitor((tx) => saveFormLead(tx, formId, step1, { resolveMx: mx }))).rejects.toThrow("when it's submitted");
  });

  it("saves the contact after step 1, notes it once, and starts “Started a form” automations", async () => {
    const form = (await as(owner, (tx) => getForm(tx, subAccountId, formId)))!;
    await as(owner, (tx) => saveForm(tx, subAccountId, formId, { name: form.name, fields: form.fields, settings: { ...form.settings, saveFirstStep: true } }));

    // Step 1 is checked on its own (lead validation included); step 2's required field isn't needed yet.
    const err = await visitor((tx) => saveFormLead(tx, formId, { ...step1, phone: "99999 99999" }, { resolveMx: mx })).catch((e) => e);
    expect(err).toBeInstanceOf(FormValidationError);
    expect(err.fieldErrors).toEqual({ phone: expect.stringContaining("real number") });

    expect(await visitor((tx) => saveFormLead(tx, formId, step1, { resolveMx: mx }))).toBe(true);
    expect(await visitor((tx) => saveFormLead(tx, formId, { ...step1, name: "Neha K" }, { resolveMx: mx }))).toBe(true); // back and Next again

    const { rows } = await as(owner, (tx) => listContacts(tx, subAccountId, { q: "neha" }));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ firstName: "Neha", lastName: "K", email: "neha@smile-clinic.in", phone: "+919811122233" });
    const notes = await t.admin.select().from(contactNotes).where(eq(contactNotes.contactId, rows[0]!.id));
    expect(notes.map((n) => n.body)).toEqual(['Started the form "Application" (first step saved)']);
    const runs = await t.admin.select().from(workflowEnrollments).where(eq(workflowEnrollments.workflowId, workflowId));
    expect(runs).toEqual([expect.objectContaining({ contactId: rows[0]!.id, status: "active" })]);
  });

  it("finishing the form ends the run (goal) and records the full answers", async () => {
    await visitor((tx) => submitForm(tx, formId, { ...step1, business: "Dental clinic" }, {}, { resolveMx: mx }));
    const [run] = await t.admin.select().from(workflowEnrollments).where(eq(workflowEnrollments.workflowId, workflowId));
    expect(run!.status).toBe("completed");
    const goals = await t.admin.select().from(workflowEvents).where(and(eq(workflowEvents.enrollmentId, run!.id), eq(workflowEvents.kind, "goal")));
    expect(goals.map((g) => g.detail)).toEqual(["Goal reached: submitted a form"]);
  });

  it("needs an email or phone in step 1, and a form with steps", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const nameFirst = await as(owner, (tx) =>
      createForm(tx, scope, "Name first", { fields: [{ ...newField("first_name", "n") }, { ...newField("page_break", "b") }, { ...newField("email", "e"), required: true }], settings: { saveFirstStep: true } }),
    );
    expect(await visitor((tx) => saveFormLead(tx, nameFirst, { n: "Ravi" }))).toBe(false);
    const oneStep = await as(owner, (tx) => createForm(tx, scope, "One step", { settings: { saveFirstStep: true } }));
    await expect(visitor((tx) => saveFormLead(tx, oneStep, { f1: "Ravi", f2: "ravi@gmail.com" }))).rejects.toThrow("only one step");
  });

  it("the call-booking funnels use it: a two-step application and W0 for people who don't finish", () => {
    for (const type of ["long_form_call", "vsl_call"] as const) {
      const tpl = FUNNEL_TEMPLATES[type]!;
      const application = tpl.forms.find((f) => f.key === "application")!;
      expect(application.saveFirstStep).toBe(true);
      expect(application.fields.filter((f) => f.kind === "page_break")).toHaveLength(1);
      const w0 = tpl.workflows.find((w) => w.key === "started")!;
      expect(w0.name).toMatch(/^W0/);
    }
  });
});
