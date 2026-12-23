import { contacts, withService, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { createHmac, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  checkWebhookUrl,
  compileWorkflow,
  createAgency,
  createContact,
  createSubAccount,
  createWorkflow,
  isPrivateAddress,
  programPositions,
  runDueWorkflows,
  saveWorkflow,
  sendWebhook,
  setWorkflowStatus,
  workflowProgress,
  type WorkflowStep,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const publicLookup = async () => ["93.184.216.34"];

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
});

afterAll(async () => {
  await t?.cleanup();
});

const tag = (id: string, t: string): WorkflowStep => ({ id, type: "add_tag", tag: t });

describe("if / else program", () => {
  it("compiles branches to a flat program the runner walks by position", () => {
    const steps: WorkflowStep[] = [
      tag("a", "first"),
      { id: "b", type: "if_else", condition: "has_tag", tag: "vip", field: "", value: "", yes: [{ id: "y1", type: "add_tag", tag: "y1" }, { id: "y2", type: "add_tag", tag: "y2" }], no: [{ id: "n1", type: "add_tag", tag: "n1" }] },
      tag("c", "after"),
    ];
    const p = compileWorkflow(steps);
    expect(p.map((o) => (o.op === "goto" ? `goto ${o.to}` : o.op === "if" ? `if else→${o.elseAt}` : o.step.id))).toEqual(["a", "if else→5", "y1", "y2", "goto 6", "n1", "c"]);
    expect([...programPositions(steps).entries()]).toEqual([["a", 0], ["b", 1], ["y1", 2], ["y2", 3], ["n1", 5], ["c", 6]]);
    // Empty branches still work: yes falls straight through to the jump.
    expect(compileWorkflow([{ ...(steps[1] as Extract<WorkflowStep, { type: "if_else" }>), yes: [], no: [] }]).map((o) => o.op)).toEqual(["if", "goto"]);
  });
});

describe("outbound webhooks", () => {
  it("only reach public https addresses", async () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.20.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:10.0.0.1", "::ffff:7f00:1", "::ffff:a9fe:a9fe", "64:ff9b::a00:1"]) expect(isPrivateAddress(ip), ip).toBe(true);
    for (const ip of ["93.184.216.34", "8.8.8.8", "2606:4700::1111", "::ffff:808:808"]) expect(isPrivateAddress(ip), ip).toBe(false);
    expect(await checkWebhookUrl("http://example.com/x", publicLookup)).toContain("https");
    expect(await checkWebhookUrl("https://localhost/x", publicLookup)).toContain("isn't public");
    expect(await checkWebhookUrl("https://user:pw@example.com/x", publicLookup)).toContain("user name");
    expect(await checkWebhookUrl("https://169.254.169.254/latest", publicLookup)).toContain("isn't public");
    expect(await checkWebhookUrl("https://sneaky.example.com/x", async () => ["93.184.216.34", "10.0.0.5"])).toContain("isn't public"); // any private answer refuses
    expect(await checkWebhookUrl("https://hooks.example.com/x", publicLookup)).toBeNull();
  });

  it("signs the body when there's a secret, doesn't follow redirects, and reports failures", async () => {
    const seen: { headers: Headers; body: string; redirect?: string }[] = [];
    const ok = (async (_u: string, init?: RequestInit) => (seen.push({ headers: new Headers(init?.headers), body: String(init?.body), redirect: init?.redirect }), new Response("ok"))) as unknown as typeof fetch;
    const now = () => new Date("2026-12-07T05:00:00Z");
    expect(await sendWebhook("https://hooks.example.com/x", { a: 1 }, "s3cret", { fetch: ok, lookup: publicLookup, now })).toEqual({ ok: true, status: 200 });
    const ts = String(Math.floor(now().getTime() / 1000));
    expect(seen[0]!.headers.get("x-asr-timestamp")).toBe(ts);
    expect(seen[0]!.headers.get("x-asr-signature")).toBe(`sha256=${createHmac("sha256", "s3cret").update(`${ts}.{"a":1}`).digest("hex")}`);
    expect(seen[0]!.redirect).toBe("manual");
    await sendWebhook("https://hooks.example.com/x", { a: 1 }, "", { fetch: ok, lookup: publicLookup });
    expect(seen[1]!.headers.get("x-asr-signature")).toBeNull();
    const fail = (async () => new Response("no", { status: 500 })) as unknown as typeof fetch;
    expect(await sendWebhook("https://hooks.example.com/x", {}, "", { fetch: fail, lookup: publicLookup })).toEqual({ ok: false, error: "HTTP 500" });
    const redirect = (async () => new Response(null, { status: 302, headers: { location: "http://169.254.169.254/" } })) as unknown as typeof fetch;
    expect(await sendWebhook("https://hooks.example.com/x", {}, "", { fetch: redirect, lookup: publicLookup })).toEqual({ ok: false, error: "HTTP 302" });
  });
});

describe("automations with If / else and webhooks", () => {
  it("sends each contact down the right branch, carries on after it, and posts the webhook", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const wf = await as(owner, (tx) => createWorkflow(tx, scope, "Lead routing"));
    const steps: WorkflowStep[] = [
      {
        id: "route",
        type: "if_else",
        condition: "has_tag",
        tag: "vip",
        field: "",
        value: "",
        yes: [{ id: "y1", type: "add_tag", tag: "vip-path" }, { id: "hook", type: "webhook", url: "https://hooks.example.com/vip", secret: "" }],
        no: [{ id: "n1", type: "add_tag", tag: "regular-path" }],
      },
      { id: "src", type: "if_else", condition: "field_equals", tag: "", field: "source", value: "INSTAGRAM", yes: [{ id: "ig", type: "add_tag", tag: "from-ig" }], no: [] },
      { id: "plan", type: "if_else", condition: "field_equals", tag: "", field: "plan", value: "gold", yes: [{ id: "gold", type: "add_tag", tag: "gold-member" }], no: [] },
      tag("end", "routed"),
    ];
    // Validation: the tag / field must be filled in.
    await expect(as(owner, (tx) => saveWorkflow(tx, subAccountId, wf, { name: "x", trigger: { type: "contact_created" }, steps: [{ ...(steps[0] as Extract<WorkflowStep, { type: "if_else" }>), tag: "" }] }))).rejects.toThrow("Choose the tag");
    await expect(as(owner, (tx) => saveWorkflow(tx, subAccountId, wf, { name: "x", trigger: { type: "contact_created" }, steps: [{ ...(steps[1] as Extract<WorkflowStep, { type: "if_else" }>), field: "" }] }))).rejects.toThrow("Choose the field");
    await as(owner, (tx) => saveWorkflow(tx, subAccountId, wf, { name: "Lead routing", trigger: { type: "contact_created" }, steps }));
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));

    // A custom field value (set directly; in the app it comes from forms or the contact page).
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, wf, "paused"));
    const vip = (await as(owner, (tx) => createContact(tx, scope, { firstName: "Vera", email: "vera@example.com", tags: ["vip"], source: "instagram" }))).id;
    await t.admin.update(contacts).set({ customFields: { plan: ["Gold", "Annual"] } }).where(eq(contacts.id, vip));
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
    await t.admin.execute(`select app.enroll_contact('${subAccountId}', '${vip}', 'contact_created', null, null)` as never);
    const regular = (await as(owner, (tx) => createContact(tx, scope, { firstName: "Raj", email: "raj@example.com", source: "google" }))).id;

    const posted: { url: string; body: Record<string, unknown> }[] = [];
    const f = (async (url: string, init?: RequestInit) => (posted.push({ url, body: JSON.parse(String(init?.body)) }), new Response("ok"))) as unknown as typeof fetch;
    expect(await runDueWorkflows(run, { fetch: f, lookup: publicLookup })).toMatchObject({ claimed: 2, completed: 2 });

    const tagsOf = async (id: string) => (await t.admin.select({ tags: contacts.tags }).from(contacts).where(eq(contacts.id, id)))[0]!.tags.sort();
    expect(await tagsOf(vip)).toEqual(["from-ig", "gold-member", "routed", "vip", "vip-path"]);
    expect(await tagsOf(regular)).toEqual(["regular-path", "routed"]);
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ url: "https://hooks.example.com/vip", body: { event: "workflow.webhook", workflow_id: wf, step_id: "hook", contact: { id: vip, first_name: "Vera", email: "vera@example.com", tags: ["vip"] }, location: { name: "Smile Dental" } } });

    const progress = await as(owner, (tx) => workflowProgress(tx, wf));
    const details = progress.recent.map((r) => r.detail);
    expect(details).toEqual(expect.arrayContaining(["If they have the tag “vip”: yes", "If they have the tag “vip”: no", "If source is “INSTAGRAM”: yes", expect.stringMatching(/^Webhook: hooks\.example\.com\/vip: delivered/)]));
  });

  it("a webhook that fails is logged and the workflow carries on; a blank address can't be turned on", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const wf = await as(owner, (tx) => createWorkflow(tx, scope, "Hook"));
    await as(owner, (tx) =>
      saveWorkflow(tx, subAccountId, wf, { name: "Hook", trigger: { type: "tag_added", tag: "hook-me" }, steps: [{ id: "h", type: "webhook", url: "", secret: "" }, tag("t", "after-hook")] }),
    );
    await expect(as(owner, (tx) => setWorkflowStatus(tx, subAccountId, wf, "active"))).rejects.toThrow("Finish the step");
    await as(owner, (tx) =>
      saveWorkflow(tx, subAccountId, wf, { name: "Hook", trigger: { type: "tag_added", tag: "hook-me" }, steps: [{ id: "h", type: "webhook", url: "https://internal.example.com/x", secret: "" }, tag("t", "after-hook")] }),
    );
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
    const c = (await as(owner, (tx) => createContact(tx, scope, { firstName: "Hooky", email: "hooky@example.com", tags: ["hook-me"] }))).id;
    const never = (async () => {
      throw new Error("must not be called");
    }) as unknown as typeof fetch;
    await runDueWorkflows(run, { fetch: never, lookup: async () => ["10.0.0.7"] }); // resolves to a private address: refused
    expect((await t.admin.select({ tags: contacts.tags }).from(contacts).where(eq(contacts.id, c)))[0]!.tags).toContain("after-hook");
    const progress = await as(owner, (tx) => workflowProgress(tx, wf));
    expect(progress.recent.find((r) => r.kind === "send_failed")?.detail).toBe("Webhook: internal.example.com/x: That address isn't public");
  });
});
