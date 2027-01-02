import { beforeEach, describe, expect, it, vi } from "vitest";

// create_workflow / update_workflow (and the older email-sequence names) and the WhatsApp template tools,
// with the core functions that touch the database or Meta replaced (no real accounts or network).
vi.mock("server-only", () => ({}));
const calls: unknown[] = [];
let submitFails = false;
const template = {
  id: "t1", name: "class_reminder", language: "en", category: "UTILITY", status: "approved", rejectionReason: null, submittedAt: new Date("2026-12-01T10:00:00Z"),
  headerText: "Hi {{1}}", headerExample: "Asha", body: "Your class starts at {{1}} on {{2}}.", bodyExamples: ["7 pm", "Friday"], footer: null,
  buttons: [{ type: "URL", text: "Join", url: "https://example.com/j/{{1}}", example: "https://example.com/j/abc" }],
  folderId: null as string | null,
};
// Folders: Offers > Diwali; one template in each, the first at the top level.
const F1 = "33333333-2222-4333-8444-555555555551";
const F2 = "33333333-2222-4333-8444-555555555552";
const templateFolders = [
  { id: F1, name: "Offers", parentId: null, count: 1, total: 2 },
  { id: F2, name: "Diwali", parentId: F1, count: 1, total: 1 },
];
const inOffers = { ...template, id: "t3", name: "offer_week", folderId: F1 };
const inDiwali = { ...template, id: "t4", name: "diwali_sale", folderId: F2 };
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    createWorkflow: async () => "wf1",
    saveWorkflow: async (_tx: unknown, _s: string, id: string, input: unknown) => void calls.push(["save", id, input]),
    getWorkflow: async () => ({ id: "wf1", name: "Old", status: "active", trigger: { type: "contact_created" }, steps: [], exitOn: [] }),
    getEmailTemplate: async () => ({ id: "e1", subject: "From template", design: { version: 1, kind: "html", html: "<p>Hi</p>", preheader: "" } }),
    listTemplates: async () => [template, inOffers, inDiwali],
    listTemplateFolders: async () => templateFolders,
    getTemplate: async () => template,
    saveTemplateDraft: async (_tx: unknown, _scope: unknown, _id: unknown, input: unknown) => (calls.push(["draft", input]), "t2"),
    submitTemplate: async () => {
      calls.push(["submit"]);
      if (submitFails) throw new real.UserFacingError("Meta said: Invalid parameter");
      return "pending";
    },
    refreshTemplates: async () => (calls.push(["refresh"]), 3),
  };
});

const { emailTools } = await import("../src/lib/mcp/tools-email");
const { whatsappTools } = await import("../src/lib/mcp/tools-whatsapp");
const SUB = "11111111-2222-4333-8444-555555555555";
const WF = "22222222-2222-4333-8444-555555555555";

function setup(level = "admin") {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level, modules: ["automations"], subAccount: { timezone: "America/New_York" }, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  emailTools(tool, ctx as never);
  whatsappTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}
const saved = () => (calls.find((c) => (c as unknown[])[0] === "save") as [string, string, { steps: Record<string, unknown>[]; trigger: unknown; exitOn: unknown[] }])[2];

describe("MCP create_workflow / update_workflow", () => {
  beforeEach(() => {
    calls.length = 0;
    submitFails = false;
  });

  it("\"on the day of\" a date waits on the account's clock unless the step names a time zone", async () => {
    const wait = { type: "wait_event", when: "day_of", source: "date", ref: "2027-03-15", time: "10:00" };
    await setup()("create_workflow")({ sub_account_id: SUB, name: "Launch", steps: [wait, { ...wait, timezone: "Asia/Kolkata" }, { type: "if_else", condition: "booked", yes: [wait], no: [] }] });
    const s = saved().steps as { timezone?: string; ref?: string; yes?: { timezone: string }[] }[];
    expect(s[0]).toMatchObject({ timezone: "America/New_York", ref: "2027-03-15" });
    expect(s[1]!.timezone).toBe("Asia/Kolkata");
    expect(s[2]!.yes![0]!.timezone).toBe("America/New_York");
  });

  it("builds every kind of step, with a preheader on a plain-text email and emails inside If / else", async () => {
    const out = (await setup()("create_workflow")({
      sub_account_id: SUB,
      name: "Masterclass",
      trigger: { type: "form_submitted", formIds: ["f1"] },
      steps: [
        { type: "send_email", subject: "Welcome", text: "Hi there.\n\nSee you soon.", preheader: "Your seat is saved" },
        { type: "wait", amount: 1, unit: "hours" },
        { type: "send_whatsapp", channel: "api", template: "class_reminder", language: "en", params: ["7 pm", "Friday"], header: "{{contact.first_name}}", urlButtons: [{ index: 0, param: "abc" }] },
        { type: "if_else", condition: "has_tag", tag: "vip", yes: [{ type: "send_email", template_id: "33333333-2222-4333-8444-555555555555", preheader: "VIP" }], no: [{ type: "add_tag", tag: "standard" }] },
        { type: "wait_event", amount: 1, unit: "days", when: "before", source: "funnel" },
      ],
      exit_on: [{ type: "order_paid" }],
    })) as { id: string; steps: number };
    expect(out).toMatchObject({ id: "wf1", steps: 5 });
    const { steps, trigger, exitOn } = saved();
    expect(trigger).toMatchObject({ type: "form_submitted", formId: null, formIds: ["f1"] });
    expect(exitOn).toEqual([{ type: "order_paid" }]);
    expect(steps[0]).toMatchObject({ type: "send_email", subject: "Welcome", design: { preheader: "Your seat is saved", blocks: [{ type: "text", text: "Hi there." }, { type: "text", text: "See you soon." }] } });
    expect(steps[2]).toMatchObject({ type: "send_whatsapp", channel: "api", template: "class_reminder", params: ["7 pm", "Friday"], urlButtons: [{ index: 0, param: "abc" }] });
    expect((steps[3] as { yes: Record<string, unknown>[] }).yes[0]).toMatchObject({ type: "send_email", subject: "From template", design: { kind: "html", preheader: "VIP" } });
    expect(steps[4]).toMatchObject({ type: "wait_event", source: "funnel", ifPassed: "skip_messages" });
    expect(new Set(steps.map((s) => s.id)).size).toBe(5);
  });

  it("explains bad steps, triggers and goals before saving anything", async () => {
    const run = setup()("create_workflow");
    await expect(run({ name: "x", steps: [{ type: "send_whatsapp", channel: "api", template: "Class Reminder" }] })).rejects.toThrow(/Step 1 \(send_whatsapp\) template: Template names are lowercase/);
    await expect(run({ name: "x", steps: [{ type: "send_email", subject: "Hi" }] })).rejects.toThrow(/Step 1 \(send_email\): pass template_id, html, blocks or text/);
    await expect(run({ name: "x", trigger: { type: "lead_in" } })).rejects.toThrow(/Unknown trigger type "lead_in"/);
    await expect(run({ name: "x", exit_on: [{ type: "bought" }] })).rejects.toThrow(/Exit goal 1/);
    expect(calls).toEqual([]);
  });

  it("update_workflow changes only what's passed; the older names do the same", async () => {
    await setup()("update_workflow")({ sub_account_id: SUB, workflow_id: WF, exit_on: [{ type: "replied" }] });
    expect(saved()).toMatchObject({ name: "Old", trigger: { type: "contact_created" }, steps: [], exitOn: [{ type: "replied" }] });
    calls.length = 0;
    await setup()("create_email_sequence")({ sub_account_id: SUB, name: "Seq", steps: [{ type: "wait", amount: 2, unit: "days" }] });
    expect(saved().steps).toMatchObject([{ type: "wait", amount: 2, unit: "days" }]);
  });
});

describe("MCP WhatsApp templates", () => {
  beforeEach(() => {
    calls.length = 0;
    submitFails = false;
  });

  it("lists templates with status and the step that sends them; refresh is for admins", async () => {
    const out = (await setup("user")("list_whatsapp_templates")({ sub_account_id: SUB, approved_only: false, refresh: false })) as { templates: Record<string, unknown>[] };
    expect(out.templates[0]).toMatchObject({
      name: "class_reminder",
      status: "approved",
      status_label: "Approved",
      variables: 2,
      header_variable: true,
      submitted_at: "2026-12-01T10:00:00.000Z",
      workflow_step: { type: "send_whatsapp", channel: "api", template: "class_reminder", language: "en", params: ["{{contact.first_name}}", "<value for {{2}}>"], header: expect.any(String), urlButtons: [{ index: 0, param: "<end of the link>" }] },
    });
    await expect(setup("user")("list_whatsapp_templates")({ refresh: true, approved_only: false })).rejects.toThrow(/Only admins/);
    expect(await setup()("list_whatsapp_templates")({ refresh: true, approved_only: false })).toMatchObject({ refreshed: 3 });
  });

  it("shows each template's folder and narrows to a folder with its subfolders, or to no folder", async () => {
    type Out = { templates: { name: string; folder: string | null; folder_id: string | null }[]; folders: { path: string; templates: number }[] };
    const all = (await setup("user")("list_whatsapp_templates")({ sub_account_id: SUB, approved_only: false, refresh: false })) as Out;
    expect(all.templates.map((t) => [t.name, t.folder])).toEqual([
      ["class_reminder", null],
      ["offer_week", "Offers"],
      ["diwali_sale", "Offers / Diwali"],
    ]);
    expect(all.folders).toEqual([
      { id: F1, path: "Offers", templates: 1, templates_with_subfolders: 2 },
      { id: F2, path: "Offers / Diwali", templates: 1, templates_with_subfolders: 1 },
    ]);
    const list = async (folder: string) => ((await setup("user")("list_whatsapp_templates")({ sub_account_id: SUB, approved_only: false, refresh: false, folder })) as Out).templates.map((t) => t.name);
    expect(await list("offers")).toEqual(["offer_week", "diwali_sale"]);
    expect(await list("Offers/Diwali")).toEqual(["diwali_sale"]);
    expect(await list("")).toEqual(["class_reminder"]);
    await expect(list("Nope")).rejects.toThrow(/no template folder "Nope"/);
  });

  it("saves the draft and submits it; a refusal from Meta is reported and the draft kept", async () => {
    const args = { sub_account_id: SUB, name: "class_reminder_2", language: "en", category: "UTILITY", body: "See you at {{1}}.", body_examples: ["7 pm"], header: "", header_example: "", footer: "", buttons: [{ type: "URL", text: "Join", url: "https://example.com/j/{{1}}", example: "https://example.com/j/abc" }], submit: true };
    expect(await setup()("create_whatsapp_template")(args)).toMatchObject({ id: "t2", status: "pending", status_label: "In review" });
    expect(calls).toEqual([["draft", expect.objectContaining({ name: "class_reminder_2", bodyExamples: ["7 pm"], buttons: [{ type: "URL", text: "Join", url: "https://example.com/j/{{1}}", example: "https://example.com/j/abc" }] })], ["submit"]]);
    submitFails = true;
    expect(await setup()("create_whatsapp_template")(args)).toMatchObject({ status: "draft", submit_error: "Meta said: Invalid parameter" });
    calls.length = 0;
    expect(await setup()("create_whatsapp_template")({ ...args, submit: false })).toMatchObject({ status: "draft" });
    expect(calls.map((c) => (c as unknown[])[0])).toEqual(["draft"]);
    await expect(setup("user")("create_whatsapp_template")(args)).rejects.toThrow(/Only admins/);
  });
});
