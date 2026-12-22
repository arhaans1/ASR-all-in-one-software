import { beforeEach, describe, expect, it, vi } from "vitest";

// The email template and email sequence tools, with the core database functions replaced: permission checks,
// how simple steps (template / html / text / wait) become stored workflow steps, and what gets saved.
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const TPL = "33333333-2222-4333-8444-555555555555";
const WF = "44444444-2222-4333-8444-555555555555";
const calls: unknown[][] = [];
const template = {
  id: TPL,
  name: "Welcome",
  subject: "Welcome, {{contact.first_name | there}}",
  design: { version: 1, kind: "html", html: "<p>Hi {{contact.first_name}}</p>", preheader: "Start here" },
  updatedAt: new Date("2026-12-01T10:00:00Z"),
};
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    listEmailTemplates: async () => [template],
    getEmailTemplate: async (_tx: unknown, _sub: string, id: string) => (id === TPL ? template : null),
    saveEmailTemplate: async (_tx: unknown, _scope: unknown, input: { id?: string }) => (calls.push(["saveTemplate", input]), input.id ?? TPL),
    createWorkflow: async (_tx: unknown, scope: { subAccountId: string }, name: string) => (calls.push(["create", scope.subAccountId, name]), WF),
    saveWorkflow: async (_tx: unknown, sub: string, id: string, input: unknown) => void calls.push(["save", sub, id, real.workflowInput.parse(input)]),
    // The real step merge (its reading, locking and saving are tested against a database in packages/core).
    updateWorkflowStep: async (_tx: unknown, sub: string, id: string, stepId: string, change: (s: unknown) => Promise<Record<string, unknown>>) => {
      if (id !== WF) return null;
      const found = real.findStep(flow, stepId);
      const steps = real.replaceStep(flow, stepId, found ? await change(found.step) : {});
      calls.push(["saveStep", sub, id, steps]);
      return { workflow: { status: "active", steps }, step: real.findStep(steps, stepId)!.step, warning: null };
    },
    getWorkflow: async (_tx: unknown, _sub: string, id: string) =>
      id === WF ? { id: WF, name: "Old", status: "active", trigger: { type: "tag_added", tag: "lead" }, steps: [{ id: "a", type: "wait", amount: 1, unit: "days" }], exitOn: [] } : null,
  };
});

const { checkWorkflowSteps } = await import("@asr/core");
const flow = checkWorkflowSteps([
  { id: "tag", type: "add_tag", tag: "lead" },
  { id: "mail", type: "send_email", subject: "Hello", body: "Old body", design: { version: 1, kind: "html", html: "<p>Old body</p>", preheader: "Peek" }, templateId: TPL },
  { id: "plain", type: "send_email", subject: "Plain", body: "Just text" },
  { id: "split", type: "if_else", condition: "has_tag", tag: "vip", yes: [{ id: "yes1", type: "wait", amount: 1, unit: "days" }], no: [{ id: "no1", type: "add_tag", tag: "cold" }] },
]);
type Saved = { id: string; [k: string]: unknown }[];

const { emailTools } = await import("../src/lib/mcp/tools-email");

function setup(level = "admin", modules: string[] = ["automations", "broadcasts"]) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level, modules, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  emailTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}

describe("MCP email template tools", () => {
  beforeEach(() => void (calls.length = 0));

  it("lists templates with their kind and edit link", async () => {
    const out = (await setup()("list_email_templates")({})) as { kind: string; url: string }[];
    expect(out[0]).toMatchObject({ kind: "html", url: `https://crm.example.test/s/${SUB}/broadcasts/templates/${TPL}` });
  });

  it("creates an HTML template", async () => {
    await setup()("create_email_template")({ name: "Promo", subject: "Hi", html: "<h1>Sale</h1>", preheader: "50% off" });
    expect(calls[0]).toEqual(["saveTemplate", { name: "Promo", subject: "Hi", design: { version: 1, kind: "html", html: "<h1>Sale</h1>", preheader: "50% off" } }]);
  });

  it("refuses html and blocks together, and neither", async () => {
    const run = setup()("create_email_template");
    await expect(run({ name: "x", subject: "", html: "<p>a</p>", blocks: { blocks: [] } })).rejects.toThrow(/either html or blocks/);
    await expect(run({ name: "x", subject: "" })).rejects.toThrow(/html or blocks/);
  });

  it("updates only what was passed", async () => {
    await setup()("update_email_template")({ template_id: TPL, preheader: "New preview" });
    expect(calls[0]).toEqual(["saveTemplate", { id: TPL, name: "Welcome", subject: template.subject, design: { ...template.design, preheader: "New preview" } }]);
  });
});

describe("MCP email sequence tools", () => {
  beforeEach(() => void (calls.length = 0));

  it("builds a draft sequence from a template, inline HTML, plain text and waits", async () => {
    const out = (await setup()("create_email_sequence")({
      name: "Welcome series",
      trigger: { type: "tag_added", tag: "lead" },
      steps: [
        { type: "send_email", template_id: TPL },
        { type: "wait", amount: 2, unit: "days" },
        { type: "send_email", subject: "Day 3", html: "<p onclick='x()'>Tip <b>three</b></p><script>bad()</script>" },
        { type: "wait", amount: 3 },
        { type: "send_email", subject: "Last one", text: "Reply if you have questions." },
      ],
    })) as { id: string; status: string; steps: number };
    expect(out).toMatchObject({ id: WF, status: "draft", steps: 5 });
    expect(calls[0]).toEqual(["create", SUB, "Welcome series"]);
    const saved = calls[1]![3] as { trigger: unknown; steps: { type: string; subject?: string; body?: string; design?: { html?: string } | null; amount?: number; unit?: string }[] };
    expect(saved.trigger).toMatchObject({ type: "tag_added", tag: "lead" });
    expect(saved.steps.map((s) => s.type)).toEqual(["send_email", "wait", "send_email", "wait", "send_email"]);
    expect(saved.steps[0]).toMatchObject({ subject: template.subject, design: template.design, templateId: TPL });
    expect(saved.steps[2]).toMatchObject({ templateId: null });
    expect(saved.steps[1]).toMatchObject({ amount: 2, unit: "days" });
    expect(saved.steps[2]!.body).toContain("Tip three");
    expect(saved.steps[3]).toMatchObject({ amount: 3, unit: "days" });
    expect(saved.steps[4]).toMatchObject({ subject: "Last one", body: "Reply if you have questions.", design: null });
  });

  it("an email step needs a template, html or text", async () => {
    await expect(setup()("create_email_sequence")({ name: "x", steps: [{ type: "send_email", subject: "Hi" }] })).rejects.toThrow(/Step 1 \(send_email\): pass template_id, html, blocks or text/);
  });

  it("an unknown template is an error", async () => {
    await expect(setup()("create_email_sequence")({ name: "x", steps: [{ type: "send_email", template_id: "99999999-2222-4333-8444-555555555555" }] })).rejects.toThrow(/no email template with id/);
  });

  it("only admins with Automations can build sequences", async () => {
    await expect(setup("user")("create_email_sequence")({ name: "x" })).rejects.toThrow(/Only admins with Automations/);
    await expect(setup("admin", ["broadcasts"])("update_email_sequence")({ workflow_id: WF, name: "y" })).rejects.toThrow(/Only admins with Automations/);
    expect(calls).toEqual([]);
  });

  it("update keeps the trigger and steps it wasn't given", async () => {
    await setup()("update_email_sequence")({ workflow_id: WF, name: "Renamed" });
    expect(calls[0]).toMatchObject(["save", SUB, WF, { name: "Renamed", trigger: { type: "tag_added", tag: "lead" }, steps: [{ id: "a", type: "wait" }] }]);
  });

  it("email_event picks email N of a sequence, a step, a template or any broadcast; source is inferred", async () => {
    const steps = [
      { id: "e1", type: "send_email", subject: "One", text: "Hi" },
      { type: "wait", amount: 1 },
      { id: "e2", type: "send_email", subject: "Two", text: "Hi again" },
    ];
    await setup()("update_workflow")({ workflow_id: WF, steps, trigger: { type: "email_event", event: "opened", workflowId: WF, emailNumber: 2 } });
    expect((calls[0]![3] as { trigger: unknown }).trigger).toEqual({ type: "email_event", event: "opened", source: "workflow", broadcastId: null, workflowId: WF, stepId: "e2" });

    await setup()("create_workflow")({ name: "Clicked welcome", trigger: { type: "email_event", event: "clicked", templateId: TPL } });
    expect((calls[2]![3] as { trigger: unknown }).trigger).toEqual({ type: "email_event", event: "clicked", source: "template", broadcastId: null, templateId: TPL });

    await setup()("create_workflow")({ name: "Any broadcast", trigger: { type: "email_event", source: "broadcast" } });
    expect((calls[4]![3] as { trigger: unknown }).trigger).toEqual({ type: "email_event", event: "opened", source: "broadcast", broadcastId: null });
  });

  it("email_event errors name what's wrong", async () => {
    const run = setup()("create_workflow");
    await expect(run({ name: "x", trigger: { type: "email_event", workflowId: WF, emailNumber: 1 } })).rejects.toThrow(/emailNumber 1 doesn't exist; that automation has 0 "Send email" step\(s\)/);
    await expect(run({ name: "x", trigger: { type: "email_event", workflowId: WF, stepId: "nope" } })).rejects.toThrow(/no "Send email" step with id nope/);
    await expect(run({ name: "x", trigger: { type: "email_event", workflowId: "99999999-2222-4333-8444-555555555555" } })).rejects.toThrow(/no automation with id/);
    await expect(run({ name: "x", trigger: { type: "email_event", source: "workflow" } })).rejects.toThrow(/pass workflowId/);
    await expect(run({ name: "x", trigger: { type: "email_event", templateId: "99999999-2222-4333-8444-555555555555" } })).rejects.toThrow(/no email template with id/);
    expect(calls).toEqual([]);
  });
});

describe("MCP update_workflow_step", () => {
  beforeEach(() => void (calls.length = 0));
  const run = (args: Record<string, unknown>, tools = setup()) => tools("update_workflow_step")({ workflow_id: WF, ...args });
  const saved = () => calls.find((c) => c[0] === "saveStep")![3] as Saved;

  it("changes only the fields passed, in only that step", async () => {
    const out = await run({ step_id: "mail", changes: { subject: "Hello again" } });
    expect(out).toMatchObject({ ok: true, id: WF, status: "active", steps: 4, step: { id: "mail", type: "send_email" }, changed: ["subject"] });
    expect(calls[0]!.slice(0, 3)).toEqual(["saveStep", SUB, WF]);
    expect(saved()).toEqual(flow.map((s) => (s.id === "mail" ? { ...s, subject: "Hello again" } : s)));
  });

  it("changes a step inside an If / else and leaves its neighbours", async () => {
    await run({ step_id: "yes1", changes: { amount: 4 } });
    const split = saved().find((s) => s.id === "split") as unknown as { yes: unknown[]; no: unknown[] };
    expect(split.yes).toEqual([expect.objectContaining({ id: "yes1", amount: 4, unit: "days" })]);
    expect(split.no).toEqual((flow[3] as unknown as { no: unknown[] }).no);
    expect(saved().slice(0, 3)).toEqual(flow.slice(0, 3));
  });

  it("new content keeps the subject and preview text; preview text alone keeps the content", async () => {
    await run({ step_id: "mail", changes: { html: "<p>New</p>" } });
    expect(saved()[1]).toMatchObject({ subject: "Hello", design: { kind: "html", html: "<p>New</p>", preheader: "Peek" }, templateId: TPL });
    expect(saved()[1]!.body).toContain("New");
    calls.length = 0;
    await run({ step_id: "mail", changes: { preheader: "Look inside" } });
    expect(saved()[1]).toMatchObject({ design: { html: "<p>Old body</p>", preheader: "Look inside" } });
    calls.length = 0;
    await run({ step_id: "plain", changes: { text: "New words" } });
    expect(saved()[2]).toMatchObject({ subject: "Plain", body: "New words", design: null });
    calls.length = 0;
    await run({ step_id: "plain", changes: { template_id: TPL } });
    expect(saved()[2]).toMatchObject({ subject: "Plain", templateId: TPL, design: template.design });
  });

  it("refuses unknown steps and fields, a new type or id, nothing to change, and two contents at once", async () => {
    await expect(run({ step_id: "zzz", changes: { subject: "x" } })).rejects.toThrow(/No step with id "zzz".*mail \(send_email\)/);
    await expect(run({ step_id: "mail", changes: { subjct: "x" } })).rejects.toThrow(/no field "subjct"/);
    await expect(run({ step_id: "mail", changes: { type: "wait" } })).rejects.toThrow(/type can't change/);
    await expect(run({ step_id: "mail", changes: { id: "other", subject: "x" } })).rejects.toThrow(/id can't change/);
    await expect(run({ step_id: "mail", changes: {} })).rejects.toThrow(/fields to change/);
    await expect(run({ step_id: "mail", changes: { html: "<p>a</p>", text: "b" } })).rejects.toThrow(/one of template_id, html, blocks or text/);
    await expect(run({ step_id: "yes1", changes: { amount: -1 } })).rejects.toThrow(/wait/);
    expect(calls).toEqual([]);
  });

  it("only admins with Automations, and only a workflow of that account", async () => {
    await expect(run({ step_id: "mail", changes: { subject: "x" } }, setup("user"))).rejects.toThrow(/Only admins with Automations/);
    await expect(setup()("update_workflow_step")({ workflow_id: TPL, step_id: "mail", changes: { subject: "x" } })).rejects.toThrow(/No workflow with that id/);
  });
});
