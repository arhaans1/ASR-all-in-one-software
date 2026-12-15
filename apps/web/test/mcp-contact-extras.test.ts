import { beforeEach, describe, expect, it, vi } from "vitest";

// Pinning notes, deleting calls, editing and deleting custom fields, adding contacts to an automation and assigning
// manual actions, with the core functions replaced: what each tool passes on and refuses.
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const WF = "22222222-2222-4333-8444-555555555555";
const C1 = "33333333-2222-4333-8444-555555555551";
const C2 = "33333333-2222-4333-8444-555555555552";
const ACT = "44444444-2222-4333-8444-555555555555";
const FIELD = "55555555-2222-4333-8444-555555555555";
const calls: { name: string; args: unknown[] }[] = [];
const rec =
  (name: string, out?: unknown) =>
  async (...args: unknown[]) => {
    calls.push({ name, args });
    return out;
  };
let field = { id: FIELD, key: "budget", label: "Budget", type: "select", options: ["Low", "High"], placeholder: "Pick one", isSystem: false, readOnly: false };
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    pinNote: rec("pinNote"),
    deleteCall: rec("deleteCall"),
    listCustomFields: async () => [field],
    updateCustomField: async (...args: unknown[]) => {
      calls.push({ name: "updateCustomField", args });
      const input = args[3] as { label: string; options: string[]; placeholder: string | null };
      field = { ...field, ...input };
    },
    deleteCustomField: rec("deleteCustomField"),
    getWorkflow: async (_tx: unknown, _s: string, id: string) => (id === WF ? { id: WF, name: "Welcome" } : null),
    bulkEnroll: rec("bulkEnroll", 1),
    contactAutomations: async (_tx: unknown, _s: string, id: string) => {
      calls.push({ name: "contactAutomations", args: [_s, id] });
      return {
        runs: [
          { id: ACT, workflowId: WF, name: "Welcome", workflowStatus: "active", status: "active", enrolledAt: new Date("2026-12-01T10:00:00Z"), endedAt: null, next: { label: "Wait 1 day", at: new Date("2026-12-16T10:00:00Z") }, stepOf: { step: 2, total: 3 }, error: null },
        ],
        choices: [{ id: FIELD, name: "Nurture" }],
      };
    },
    assignManualAction: rec("assignManualAction"),
    getContact: async (_tx: unknown, _s: string, id: string) => (id === C1 ? { id: C1, firstName: "Asha", lastName: null, email: null, phone: null, companyName: null, source: null, tags: [] } : null),
    updateContact: rec("updateContact"),
    setContactOwner: rec("setContactOwner"),
  };
});

const { contactExtraTools } = await import("../src/lib/mcp/tools-contact-extras");
const { crmTools } = await import("../src/lib/mcp/tools-crm");

function setup(modules = ["contacts", "automations"]) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level: "admin", modules, features: {}, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  contactExtraTools(tool, ctx as never);
  crmTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}
const called = (name: string) => calls.filter((c) => c.name === name);

beforeEach(() => {
  calls.length = 0;
  field = { id: FIELD, key: "budget", label: "Budget", type: "select", options: ["Low", "High"], placeholder: "Pick one", isSystem: false, readOnly: false };
});

describe("MCP contact extras", () => {
  it("pins and unpins notes, deletes calls", async () => {
    await setup()("pin_contact_note")({ note_id: ACT, pinned: false });
    expect(called("pinNote")[0]!.args.slice(1)).toEqual([SUB, ACT, false]);
    await setup()("delete_contact_call")({ call_id: ACT });
    expect(called("deleteCall")[0]!.args.slice(1)).toEqual([SUB, ACT]);
  });

  it("edits a field by key and keeps what isn't passed", async () => {
    const out = await setup()("update_custom_field")({ object: "contact", field_key: "budget", label: "Monthly budget" });
    expect(called("updateCustomField")[0]!.args.slice(1)).toEqual([SUB, FIELD, { label: "Monthly budget", options: ["Low", "High"], placeholder: "Pick one" }]);
    expect(out).toMatchObject({ key: "budget", label: "Monthly budget" });
    await setup()("update_custom_field")({ object: "contact", field_key: "budget", placeholder: "" });
    expect((called("updateCustomField")[1]!.args[3] as { placeholder: unknown }).placeholder).toBeNull();
    await expect(setup()("update_custom_field")({ object: "contact", field_key: "nope", label: "X" })).rejects.toThrow(/No contact field/);
    field = { ...field, isSystem: true };
    await expect(setup()("update_custom_field")({ object: "contact", field_key: "budget", label: "X" })).rejects.toThrow(/filled by the app/);
  });

  it("deletes a field by key", async () => {
    expect(await setup()("delete_custom_field")({ object: "contact", field_key: "budget" })).toEqual({ ok: true, key: "budget" });
    expect(called("deleteCustomField")[0]!.args.slice(1)).toEqual([SUB, FIELD]);
  });

  it("lists a contact's automation runs with their next step, and the ones they can be added to", async () => {
    const out = (await setup()("list_contact_automations")({ contact_id: C1 })) as { runs: Record<string, unknown>[]; choices: unknown[] };
    expect(called("contactAutomations")[0]!.args).toEqual([SUB, C1]);
    expect(out.runs[0]).toMatchObject({ id: ACT, workflow_id: WF, name: "Welcome", status: "active", step: 2, total: 3, next: { label: "Wait 1 day" }, url: `https://crm.example.test/s/${SUB}/automations/${WF}` });
    expect(out.choices).toEqual([{ id: FIELD, name: "Nurture" }]);
    await expect(setup()("list_contact_automations")({ contact_id: C2 })).rejects.toThrow(/No contact/);
    await expect(setup(["contacts"])("list_contact_automations")({ contact_id: C1 })).rejects.toThrow();
  });

  it("adds contacts to an automation of this account once each", async () => {
    expect(await setup()("add_contacts_to_automation")({ workflow_id: WF, contact_ids: [C1, C2, C1] })).toEqual({ added: 1, skipped: 1, automation: "Welcome" });
    expect(called("bulkEnroll")[0]!.args.slice(1)).toEqual([WF, [C1, C2]]);
    await expect(setup()("add_contacts_to_automation")({ workflow_id: ACT, contact_ids: [C1] })).rejects.toThrow(/No automation/);
    await expect(setup(["contacts"])("add_contacts_to_automation")({ workflow_id: WF, contact_ids: [C1] })).rejects.toThrow();
  });

  it("assigns a manual action to me, someone or anyone", async () => {
    await setup()("assign_manual_action")({ action_id: ACT, user_id: "me" });
    await setup()("assign_manual_action")({ action_id: ACT, user_id: null });
    expect(called("assignManualAction").map((c) => c.args.slice(1))).toEqual([
      [SUB, ACT, "u"],
      [SUB, ACT, null],
    ]);
  });

  it("sets or clears a contact's owner with update_contact", async () => {
    await setup()("update_contact")({ contact_id: C1, owner_user_id: "me" });
    await setup()("update_contact")({ contact_id: C1, owner_user_id: null });
    await setup()("update_contact")({ contact_id: C1, first_name: "Asha" });
    expect(called("setContactOwner").map((c) => c.args.slice(1))).toEqual([
      [SUB, C1, "u"],
      [SUB, C1, null],
    ]);
  });
});
