import { contacts, withService, withUser, workflowEvents, type UserTx } from "@asr/db";
import { asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createContact, createCustomField, createSubAccount, createWorkflow, runDueWorkflows, saveWorkflow, setWorkflowStatus, type WorkflowStep } from "../src";
import { renderTemplate } from "../src/merge-fields";
import { flattenResponse, sendCustomWebhook } from "../src/webhook-out";
import { stepSchema } from "../src/workflow-schema";

// "Custom webhook" automation step (0337).
let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const publicLookup = async () => ["93.184.216.34"];

type Call = { url: string; method: string; headers: Record<string, string>; body: string | undefined };
function fakeFetch(respond: (c: Call) => Response) {
  const calls: Call[] = [];
  const fn = (async (url: string | URL, init?: RequestInit) => {
    const c: Call = { url: String(url), method: String(init?.method), headers: { ...(init?.headers as Record<string, string>) }, body: init?.body as string | undefined };
    calls.push(c);
    return respond(c);
  }) as typeof fetch;
  return { fn, calls };
}
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
});

afterAll(async () => {
  await t?.cleanup();
});

async function runSteps(name: string, steps: WorkflowStep[], contactId: string, f: typeof fetch) {
  const wf = await as((tx) => createWorkflow(tx, scope(), name));
  await as((tx) => saveWorkflow(tx, subAccountId, wf, { name, trigger: { type: "tag_added", tag: "never" }, steps }));
  await as((tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
  await t.admin.execute(sql`insert into workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id) values (${agencyId}, ${subAccountId}, ${wf}, ${contactId})`);
  await runDueWorkflows(run, { fetch: f, lookup: publicLookup });
  return wf;
}
const details = async (wf: string) =>
  (await t.admin.select().from(workflowEvents).where(eq(workflowEvents.workflowId, wf)).orderBy(asc(workflowEvents.createdAt)))
    .filter((e) => e.kind !== "enrolled" && e.kind !== "completed")
    .map((e) => [e.kind, e.detail]);
const step = (s: Record<string, unknown>) => stepSchema.parse({ id: "h", type: "custom_webhook", ...s }) as WorkflowStep;

describe("flattenResponse", () => {
  it("flattens JSON into lower-case dotted keys, with JSON text for objects and lists", () => {
    expect(flattenResponse(JSON.stringify({ Data: { ID: 7, "first-name": "Asha", ok: true, none: null }, items: [{ name: "A" }, "b"] }))).toEqual({
      data: '{"ID":7,"first-name":"Asha","ok":true,"none":null}',
      "data.id": "7",
      "data.first_name": "Asha",
      "data.ok": "true",
      "data.none": "",
      items: '[{"name":"A"},"b"]',
      "items.0": '{"name":"A"}',
      "items.0.name": "A",
      "items.1": "b",
    });
  });
  it("puts plain text and bare values in body, and caps depth, count and length", () => {
    expect(flattenResponse("thanks!")).toEqual({ body: "thanks!" });
    expect(flattenResponse("42")).toEqual({ body: "42" });
    expect(flattenResponse("")).toEqual({ body: "" });
    const deep = flattenResponse(JSON.stringify({ a: { b: { c: { d: { e: { f: 1 } } } } } }));
    expect(deep["a.b.c.d.e"]).toBe('{"f":1}');
    expect(deep["a.b.c.d.e.f"]).toBeUndefined();
    expect(Object.keys(flattenResponse(JSON.stringify(Array.from({ length: 500 }, (_, i) => i))))).toHaveLength(200);
    expect(flattenResponse(JSON.stringify({ long: "x".repeat(5000) })).long).toHaveLength(1000);
  });
});

describe("sendCustomWebhook", () => {
  it("sends the method, headers and body, and refuses private addresses", async () => {
    const f = fakeFetch(() => json({ id: "abc" }, 201));
    const res = await sendCustomWebhook(
      { method: "PUT", url: "https://api.example.com/x", headers: [{ key: "Authorization", value: "Bearer k\r\nX-Evil: 1" }, { key: "content-type", value: "application/vnd.api+json" }, { key: "Host", value: "evil" }], body: '{"a":1}', contentType: "json" },
      { fetch: f.fn, lookup: publicLookup },
    );
    expect(res).toEqual({ ok: true, status: 201, response: { id: "abc", http_status: "201" } });
    expect(f.calls[0]).toMatchObject({ method: "PUT", body: '{"a":1}' });
    expect(f.calls[0]!.headers).toMatchObject({ Authorization: "Bearer k X-Evil: 1", "content-type": "application/vnd.api+json" });
    expect(f.calls[0]!.headers["Content-Type"]).toBeUndefined();
    expect(f.calls[0]!.headers.Host).toBeUndefined();

    const get = await sendCustomWebhook({ method: "GET", url: "https://api.example.com/x", headers: [], body: "ignored", contentType: "json" }, { fetch: f.fn, lookup: publicLookup });
    expect(get.ok).toBe(true);
    expect(f.calls[1]).toMatchObject({ method: "GET", body: undefined });

    const bad = await sendCustomWebhook({ method: "POST", url: "https://internal.example.com/x", headers: [], body: "", contentType: "json" }, { fetch: f.fn, lookup: async () => ["10.0.0.5"] });
    expect(bad).toEqual({ ok: false, error: "That address isn't public", status: 0, response: { http_status: "0" } });
    expect(f.calls).toHaveLength(2);

    const failed = await sendCustomWebhook({ method: "POST", url: "https://api.example.com/x", headers: [], body: "", contentType: "json" }, { fetch: fakeFetch(() => json({ error: "nope" }, 422)).fn, lookup: publicLookup });
    expect(failed).toEqual({ ok: false, error: "HTTP 422", status: 422, response: { error: "nope", http_status: "422" } });
  });

  it("reads at most 64 KB of the answer", async () => {
    const big = "y".repeat(200_000);
    const res = await sendCustomWebhook({ method: "GET", url: "https://api.example.com/x", headers: [], body: "", contentType: "json" }, { fetch: fakeFetch(() => new Response(big)).fn, lookup: publicLookup });
    expect(res.response.body).toHaveLength(1000);
  });
});

describe("escaping merge values", () => {
  it("escapes values and fallbacks, not the template", () => {
    const ctx = { contact: { name: 'Asha "A" \\ K\nline', city: "" } };
    const j = (v: string) => JSON.stringify(v).slice(1, -1);
    expect(JSON.parse(renderTemplate('{"n": "{{contact.name}}", "c": "{{contact.city | "Pune & co"}}"}', ctx, j))).toEqual({ n: 'Asha "A" \\ K\nline', c: "Pune & co" });
    expect(renderTemplate("https://x.io/?q={{contact.name}}&c={{contact.city | a b}}", ctx, encodeURIComponent)).toBe(`https://x.io/?q=${encodeURIComponent(ctx.contact.name)}&c=a%20b`);
  });
});

describe("Custom webhook step", () => {
  it("validates the settings", () => {
    expect(() => step({ url: "http://x.io" })).toThrow();
    expect(() => step({ url: "{{custom_values.api}}/x" })).toThrow(); // values are URL-encoded: the host must be written out
    expect(() => step({ url: "https://x.io", headers: [{ key: "Content-Length", value: "1" }] })).toThrow();
    expect(() => step({ url: "https://x.io", headers: [{ key: "bad header", value: "1" }] })).toThrow();
    expect(() => step({ url: "https://x.io", saveTo: [{ path: "data id", field: "city" }] })).toThrow();
    expect(step({ url: "https://x.io", saveTo: [{ path: "Data.ID", field: "city" }] })).toMatchObject({ method: "POST", contentType: "json", body: "", headers: [], saveTo: [{ path: "data.id", field: "city" }] });
  });

  it("calls the API with merge fields escaped, keeps the answer for later steps across waits and saves fields", async () => {
    await as((tx) => createCustomField(tx, scope(), { label: "CRM id", type: "text" }));
    const c = (await as((tx) => createContact(tx, scope(), { firstName: 'Asha "AK"', email: "asha+crm@example.com" }))).id;
    const f = fakeFetch(() => json({ data: { id: "CRM-991", owner: { name: "Ravi" } }, status: "created" }, 201));
    const wf = await runSteps(
      "Push to CRM",
      [
        step({
          url: "https://api.example.com/leads?email={{contact.email}}",
          headers: [{ key: "Authorization", value: "Bearer {{contact.first_name}}" }],
          body: '{"name": "{{contact.first_name}}", "email": "{{contact.email}}"}',
          saveTo: [
            { path: "data.id", field: "crm_id" },
            { path: "missing.path", field: "city" },
          ],
        }),
        { id: "w", type: "wait", amount: 1, unit: "minutes" },
        { id: "n", type: "add_note", body: "{{webhook_response.http_status}} {{webhook_response.status}} owner {{webhook_response.data.owner.name}} id {{contact.crm_id}}" },
      ],
      c,
      f.fn,
    );
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]!.url).toBe("https://api.example.com/leads?email=asha%2Bcrm%40example.com");
    expect(f.calls[0]!.method).toBe("POST");
    expect(f.calls[0]!.headers).toMatchObject({ Authorization: 'Bearer Asha "AK"', "Content-Type": "application/json" });
    expect(JSON.parse(f.calls[0]!.body!)).toEqual({ name: 'Asha "AK"', email: "asha+crm@example.com" });
    const [row] = await t.admin.select({ custom: contacts.customFields }).from(contacts).where(eq(contacts.id, c));
    expect(row!.custom).toMatchObject({ crm_id: "CRM-991" });
    expect((await details(wf))[0]).toEqual(["step", "Custom webhook: POST api.example.com/leads?email={{contact.email}}: answered 201, saved 1 of 2 fields (missing.path: not in the response)"]);

    await t.admin.execute(sql`update workflow_enrollments set next_run_at = now() where workflow_id = ${wf}`);
    await runDueWorkflows(run, { fetch: f.fn, lookup: publicLookup });
    const [note] = await t.admin.execute<{ body: string }>(sql`select body from contact_notes where contact_id = ${c}`);
    expect(note!.body).toBe("201 created owner Ravi id CRM-991");
  });

  it("logs a failure and carries on; a body that isn't JSON once filled in isn't sent", async () => {
    const c = (await as((tx) => createContact(tx, scope(), { firstName: "Neha", email: "neha-crm@example.com" }))).id;
    const f = fakeFetch(() => json({ error: "bad key" }, 401));
    const wf = await runSteps(
      "Failing",
      [
        step({ url: "https://api.example.com/x", body: "{{contact.first_name}}" }),
        step({ id: "h2", url: "https://api.example.com/y", contentType: "form", body: "name={{contact.first_name}}&x=1" }),
        { id: "n", type: "add_note", body: "got {{webhook_response.http_status}}: {{webhook_response.error}}" },
      ],
      c,
      f.fn,
    );
    expect(await details(wf)).toEqual([
      ["send_failed", "Custom webhook: POST api.example.com/x: the body isn't valid JSON once merge fields are filled in"],
      ["send_failed", "Custom webhook: POST api.example.com/y: HTTP 401"],
      ["step", expect.stringMatching(/^Add note/)],
    ]);
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]).toMatchObject({ body: "name=Neha&x=1" });
    expect(f.calls[0]!.headers["Content-Type"]).toBe("application/x-www-form-urlencoded");
    const [note] = await t.admin.execute<{ body: string }>(sql`select body from contact_notes where contact_id = ${c}`);
    expect(note!.body).toBe("got 401: bad key");
  });

  it("can't be turned on without an address; the function is only for the runner", async () => {
    const wf = await as((tx) => createWorkflow(tx, scope(), "No address"));
    await as((tx) => saveWorkflow(tx, subAccountId, wf, { name: "No address", trigger: { type: "tag_added", tag: "x" }, steps: [step({ url: "" })] }));
    await expect(as((tx) => setWorkflowStatus(tx, subAccountId, wf, "active"))).rejects.toThrow(/Finish the step/);
    const [g] = await t.admin.execute<{ a: boolean; n: boolean; s: boolean }>(
      sql`select has_function_privilege('authenticated', 'app.workflow_webhook_response(uuid, jsonb)', 'execute') as a,
                 has_function_privilege('anon', 'app.workflow_webhook_response(uuid, jsonb)', 'execute') as n,
                 has_function_privilege('app_service', 'app.workflow_webhook_response(uuid, jsonb)', 'execute') as s`,
    );
    expect(g).toEqual({ a: false, n: false, s: true });
  });
});
