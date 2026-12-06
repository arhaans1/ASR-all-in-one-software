import { contacts, workflowEnrollments, workflows, withService, withUser, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createCustomField,
  createSubAccount,
  createWorkflow,
  parseInboundWebhook,
  receiveInboundWebhook,
  regenerateInboundKey,
  runDueWorkflows,
  saveWorkflow,
  setWorkflowStatus,
  workflowInboundInfo,
} from "../src";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const svc = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
});
afterAll(async () => {
  await t?.cleanup();
});

describe("parseInboundWebhook", () => {
  it("flattens fields and finds the contact", () => {
    const r = parseInboundWebhook({ "Full Name": "Asha Rao", Email: "ASHA@Example.com ", phone: "+91 98765 43210", City: "Pune", tags: ["a", "b"], meta: { utm_source: "fb" }, n: 5, empty: "", nested: [{ x: 1 }] });
    expect(r.contact).toEqual({ first_name: "Asha", last_name: "Rao", email: "asha@example.com", phone: "+919876543210" });
    expect(r.fields).toEqual({ full_name: "Asha Rao", email: "ASHA@Example.com", phone: "+91 98765 43210", city: "Pune", tags: "a, b", meta_utm_source: "fb", n: "5" });
  });
  it("reads the contact from a nested contact object and data/fields without a prefix", () => {
    const r = parseInboundWebhook({ contact: { email: "bala@example.com", first_name: "Bala" }, data: { plan: "Gold" } });
    expect(r.contact).toEqual({ email: "bala@example.com", first_name: "Bala" });
    expect(r.fields).toEqual({ contact_email: "bala@example.com", contact_first_name: "Bala", plan: "Gold" });
  });
  it("drops an invalid email and caps the fields", () => {
    expect(parseInboundWebhook({ email: "not-an-email" }).contact).toEqual({});
    const many = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`f${i}`, "x"]));
    expect(Object.keys(parseInboundWebhook(many).fields)).toHaveLength(60);
    expect(parseInboundWebhook("nope")).toEqual({ contact: {}, custom: {}, fields: {} });
  });
});

describe("inbound webhook trigger", () => {
  it("creates the contact, fills custom fields, starts the run and renders {{webhook.*}}", async () => {
    await as(owner, (tx) => createCustomField(tx, scope(), { label: "City", type: "text" }));
    const wf = await as(owner, (tx) => createWorkflow(tx, scope(), "Zapier leads"));
    expect(await as(owner, (tx) => workflowInboundInfo(tx, subAccountId, wf))).toEqual({ key: null, sample: null, receivedAt: null });
    const steps = [{ id: "t", type: "add_tag" as const, tag: "from-{{webhook.city}}" }];
    await as(owner, (tx) => saveWorkflow(tx, subAccountId, wf, { name: "Zapier leads", trigger: { type: "inbound_webhook" }, steps, exitOn: [] }));
    const { key } = (await as(owner, (tx) => workflowInboundInfo(tx, subAccountId, wf)))!;
    expect(key).toMatch(/^[A-Za-z0-9_-]{24}$/);
    // Saving again keeps the key.
    await as(owner, (tx) => saveWorkflow(tx, subAccountId, wf, { name: "Zapier leads", trigger: { type: "inbound_webhook" }, steps, exitOn: [] }));
    expect((await as(owner, (tx) => workflowInboundInfo(tx, subAccountId, wf)))!.key).toBe(key);

    // Off: the request is kept as the sample (for building the steps) but nobody is enrolled.
    expect(await svc((tx) => receiveInboundWebhook(tx, key!, { email: "test@example.com", city: "Delhi" }))).toEqual({ ok: true, enrolled: false, reason: "off" });
    const info = (await as(owner, (tx) => workflowInboundInfo(tx, subAccountId, wf)))!;
    expect(info.sample).toEqual({ email: "test@example.com", city: "Delhi" });
    expect(info.receivedAt).not.toBeNull();
    expect(await t.admin.select().from(contacts).where(eq(contacts.email, "test@example.com"))).toHaveLength(0);

    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
    expect(await svc((tx) => receiveInboundWebhook(tx, key!, { name: "Asha Rao", email: "asha@example.com", city: "Pune", plan: "Gold" }))).toEqual({ ok: true, enrolled: true });
    const [c] = await t.admin.select().from(contacts).where(and(eq(contacts.subAccountId, subAccountId), eq(contacts.email, "asha@example.com")));
    expect(c).toMatchObject({ firstName: "Asha", lastName: "Rao", source: "Webhook: Zapier leads" });
    expect(c!.customFields).toMatchObject({ city: "Pune" });
    expect(c!.customFields).not.toHaveProperty("plan");
    const [enr] = await t.admin.select().from(workflowEnrollments).where(eq(workflowEnrollments.workflowId, wf));
    expect(enr).toMatchObject({ contactId: c!.id, status: "active" });

    await runDueWorkflows(svc, {});
    const [after] = await t.admin.select({ tags: contacts.tags }).from(contacts).where(eq(contacts.id, c!.id));
    expect(after!.tags).toContain("from-Pune");

    // The same contact again, while still in the run: not enrolled twice.
    await t.admin.update(workflowEnrollments).set({ status: "active" }).where(eq(workflowEnrollments.workflowId, wf));
    expect(await svc((tx) => receiveInboundWebhook(tx, key!, { email: "asha@example.com" }))).toEqual({ ok: true, enrolled: false });
  });

  it("refuses unknown keys, missing contacts, regenerated URLs and other trigger types", async () => {
    await expect(svc((tx) => receiveInboundWebhook(tx, "short", { email: "x@example.com" }))).rejects.toMatchObject({ code: "not_found" });
    await expect(svc((tx) => receiveInboundWebhook(tx, "A".repeat(24), { email: "x@example.com" }))).rejects.toMatchObject({ code: "not_found" });

    const wf = await as(owner, (tx) => createWorkflow(tx, scope(), "Site leads"));
    await as(owner, (tx) => saveWorkflow(tx, subAccountId, wf, { name: "Site leads", trigger: { type: "inbound_webhook" }, steps: [{ id: "w", type: "wait", amount: 1, unit: "days" }], exitOn: [] }));
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
    const { key } = (await as(owner, (tx) => workflowInboundInfo(tx, subAccountId, wf)))!;
    await expect(svc((tx) => receiveInboundWebhook(tx, key!, { city: "Pune" }))).rejects.toMatchObject({ code: "no_contact" });

    // A new URL: the old one stops working.
    const fresh = await as(owner, (tx) => regenerateInboundKey(tx, subAccountId, wf));
    expect(fresh).not.toBe(key);
    await expect(svc((tx) => receiveInboundWebhook(tx, key!, { email: "x@example.com" }))).rejects.toMatchObject({ code: "not_found" });
    expect(await svc((tx) => receiveInboundWebhook(tx, fresh, { phone: "98765 11111" }))).toEqual({ ok: true, enrolled: true });

    // Switched to another trigger: the URL no longer starts it.
    await as(owner, (tx) => saveWorkflow(tx, subAccountId, wf, { name: "Site leads", trigger: { type: "contact_created" }, steps: [{ id: "w", type: "wait", amount: 1, unit: "days" }], exitOn: [] }));
    await expect(svc((tx) => receiveInboundWebhook(tx, fresh, { email: "y@example.com" }))).rejects.toMatchObject({ code: "not_found" });
  });

  it("is only callable by the service role, and the key is visible only through RLS", async () => {
    const [w] = await t.admin.select({ key: workflows.inboundKey }).from(workflows).where(eq(workflows.name, "Zapier leads"));
    await expect(as(owner, (tx) => tx.execute(sql`select app.workflow_inbound(${w!.key}, '{}'::jsonb, '{}'::jsonb, '{}'::jsonb)`))).rejects.toThrow();
    const stranger = await t.createUser("stranger@example.com");
    const wfId = (await t.admin.select({ id: workflows.id }).from(workflows).where(eq(workflows.name, "Zapier leads")))[0]!.id;
    expect(await as(stranger, (tx) => workflowInboundInfo(tx, subAccountId, wfId))).toBeNull();
    await expect(as(stranger, (tx) => regenerateInboundKey(tx, subAccountId, wfId))).rejects.toThrow("Only people who can edit");
  });
});
