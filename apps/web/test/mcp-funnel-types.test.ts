import { beforeEach, describe, expect, it, vi } from "vitest";

// Funnel types per agency over MCP (docs/ONBOARDING-REVAMP.md §9), with the core functions replaced (the permission
// checks run in the database and are covered in packages/db/test/rls.test.ts and the core tests).
vi.mock("server-only", () => ({}));
const AGENCY = "aaaaaaaa-2222-4333-8444-555555555555";
const OTHER = "99999999-2222-4333-8444-555555555555";
const calls: unknown[][] = [];
const workshop = { key: "agency_workshop", name: "Workshop", projectName: "Workshop Funnel", builderType: null, archived: false, template: [{ name: "Build", dueAfter: "approval", dueDays: 5, tasks: [{ name: "Slides", owner: "team" }, { name: "Approve", owner: "client", isApproval: true, taskKey: "approve_copy" }] }] };

vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    getAgencyAccess: async (_tx: unknown, _u: string, agencyId: string) => (agencyId === AGENCY ? { agency: { id: AGENCY, name: "Agency" }, role: "owner", permissions: [] } : null),
    listAgencyFunnelTypes: async (_tx: unknown, agencyId: string, opts: unknown) => (calls.push(["list", agencyId, opts]), { customised: true, types: [workshop] }),
    getAgencyFunnelType: async (_tx: unknown, _a: string, key: string) => (key === workshop.key ? workshop : null),
    createAgencyFunnelType: async (_tx: unknown, agencyId: string, input: unknown) => (calls.push(["create", agencyId, input]), workshop),
    updateAgencyFunnelType: async (_tx: unknown, agencyId: string, key: string, input: unknown) => (calls.push(["update", agencyId, key, input]), workshop),
    archiveAgencyFunnelType: async (_tx: unknown, agencyId: string, key: string, archived: boolean) => void calls.push(["archive", agencyId, key, archived]),
    addBuiltinFunnelType: async (_tx: unknown, agencyId: string, key: string) => (calls.push(["addBuiltin", agencyId, key]), real.BUILTIN_FUNNEL_TYPES.find((x) => x.key === key)!),
    reorderAgencyFunnelTypes: async (_tx: unknown, agencyId: string, keys: string[]) => void calls.push(["reorder", agencyId, keys]),
    getAgencyOnboardingSteps: async () => ({ customised: false, steps: real.BUILTIN_ONBOARDING_STEPS }),
    getAgencyIntakeForm: async () => ({ customised: false, sections: real.toStoredIntakeForm(real.INTAKE_SECTIONS) }),
    saveIntakeForm: async (_tx: unknown, agencyId: string, form: unknown) => (calls.push(["form", agencyId, form]), form === null ? { customised: false, sections: real.toStoredIntakeForm(real.INTAKE_SECTIONS) } : { customised: true, sections: real.cleanIntakeForm(form) }),
    saveOnboardingSteps: async (_tx: unknown, agencyId: string, steps: unknown) => (calls.push(["steps", agencyId, steps]), steps === null ? { customised: false, steps: real.BUILTIN_ONBOARDING_STEPS } : { customised: true, steps: real.cleanOnboardingSteps(steps) }),
  };
});

const { funnelTypeTools } = await import("../src/lib/mcp/tools-funnel-types");

function setup(fixedSubAccountId?: string) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = { userId: "u", origin: "https://crm.example.test", fixedSubAccountId, as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}) };
  funnelTypeTools(tool, ctx as never);
  return { names: [...tools.keys()], run: (n: string, a: Record<string, unknown>) => tools.get(n)!(a) };
}

describe("MCP funnel type tools", () => {
  beforeEach(() => void (calls.length = 0));

  it("are agency scope only", () => {
    expect(setup("11111111-2222-4333-8444-555555555555").names).toEqual([]);
    expect(setup().names.sort()).toEqual(["add_builtin_agency_funnel_type", "archive_agency_funnel_type", "create_agency_funnel_type", "get_agency_funnel_type", "get_intake_form", "get_onboarding_steps", "list_agency_funnel_types", "reorder_agency_funnel_types", "update_agency_funnel_type", "update_intake_form", "update_onboarding_steps"]);
  });

  it("lists and reads types with their template (snake_case for MCP)", async () => {
    const t = setup();
    expect(await t.run("list_agency_funnel_types", { agency_id: AGENCY, include_archived: true })).toEqual({
      customised: true,
      types: [{ key: "agency_workshop", name: "Workshop", projectName: "Workshop Funnel", builderType: null, taskCount: 2, archived: false }],
      missingBuiltin: expect.arrayContaining([
        { key: "lead_gen", name: "Lead generation", builderType: "lead_gen" },
        { key: "blank", name: "Start from scratch", builderType: "blank" },
      ]),
      settingsUrl: `https://crm.example.test/agency/${AGENCY}/client-delivery`,
    });
    expect(calls).toEqual([["list", AGENCY, { includeArchived: true }]]);
    expect(await t.run("get_agency_funnel_type", { agency_id: AGENCY, key: "agency_workshop" })).toMatchObject({
      phases: [{ name: "Build", due_after: "approval", due_days: 5, tasks: [{ name: "Slides", owner: "team", is_approval: false, task_key: null }, { name: "Approve", owner: "client", is_approval: true, task_key: "approve_copy" }] }],
    });
    await expect(t.run("get_agency_funnel_type", { agency_id: AGENCY, key: "agency_nope" })).rejects.toThrow("Funnel type not found.");
    await expect(t.run("list_agency_funnel_types", { agency_id: OTHER })).rejects.toThrow("You aren't in that agency.");
  });

  it("adds a built-in type the agency's own list doesn't have", async () => {
    const t = setup();
    expect(await t.run("add_builtin_agency_funnel_type", { agency_id: AGENCY, key: "lead_gen" })).toEqual({
      type: { key: "lead_gen", name: "Lead generation", projectName: "Lead Generation Funnel", builderType: "lead_gen", taskCount: expect.any(Number), archived: false },
      settingsUrl: `https://crm.example.test/agency/${AGENCY}/client-delivery`,
    });
    expect(calls).toEqual([["addBuiltin", AGENCY, "lead_gen"]]);
    await expect(t.run("add_builtin_agency_funnel_type", { agency_id: OTHER, key: "blank" })).rejects.toThrow("You aren't in that agency.");
  });

  it("creates, updates (phases mapped to the stored shape), archives and reorders", async () => {
    const t = setup();
    await t.run("create_agency_funnel_type", { agency_id: AGENCY, name: "Workshop", copy_from: "cam" });
    await t.run("update_agency_funnel_type", {
      agency_id: AGENCY,
      key: "agency_workshop",
      name: "Workshop 2",
      builder_type: null,
      phases: [{ name: "Build", due_after: "approval", due_days: 5, tasks: [{ name: "Slides", owner: "team" }, { name: "Approve", owner: "client", is_approval: true, task_key: "approve_copy" }] }, { name: "Launch", due_after: null, due_days: null, tasks: [] }],
    });
    expect(await t.run("archive_agency_funnel_type", { agency_id: AGENCY, key: "agency_workshop", archived: false })).toEqual({ key: "agency_workshop", archived: false });
    await t.run("reorder_agency_funnel_types", { agency_id: AGENCY, keys: ["agency_workshop", "cam"] });
    expect(calls.filter((c) => c[0] !== "list")).toEqual([
      ["create", AGENCY, { name: "Workshop", projectName: undefined, builderType: undefined, copyFrom: "cam" }],
      [
        "update",
        AGENCY,
        "agency_workshop",
        {
          name: "Workshop 2",
          projectName: undefined,
          builderType: null,
          template: [
            { name: "Build", dueAfter: "approval", dueDays: 5, tasks: [{ name: "Slides", owner: "team" }, { name: "Approve", owner: "client", isApproval: true, taskKey: "approve_copy" }] },
            { name: "Launch", tasks: [] },
          ],
        },
      ],
      ["archive", AGENCY, "agency_workshop", false],
      ["reorder", AGENCY, ["agency_workshop", "cam"]],
    ]);
  });

  it("reads and replaces the onboarding steps, or resets them", async () => {
    const t = setup();
    const got = (await t.run("get_onboarding_steps", { agency_id: AGENCY })) as { customised: boolean; steps: { key: string; url: string | null }[] };
    expect(got.customised).toBe(false);
    expect(got.steps[0]).toEqual({ key: "fill_worksheet", kind: "form", name: "Fill in the onboarding form", required: true, url: null, help: null });
    const saved = await t.run("update_onboarding_steps", {
      agency_id: AGENCY,
      reset: false,
      steps: [
        { kind: "meta", name: "Meta access", required: true },
        { kind: "link", name: "Kickoff call", required: false, url: "https://cal.test/k", help: "Pick a time" },
      ],
    });
    expect(saved).toEqual({
      customised: true,
      steps: [
        { key: "meta_access", kind: "meta", name: "Meta access", required: true, url: null, help: null },
        { key: "step_kickoff_call", kind: "link", name: "Kickoff call", required: false, url: "https://cal.test/k", help: "Pick a time" },
      ],
    });
    expect(await t.run("update_onboarding_steps", { agency_id: AGENCY, reset: true })).toMatchObject({ customised: false });
    expect(calls.filter((c) => c[0] === "steps").map((c) => c[2] === null)).toEqual([false, true]);
    await expect(t.run("update_onboarding_steps", { agency_id: AGENCY, reset: false })).rejects.toThrow("Pass steps, or reset true.");
    await expect(t.run("get_onboarding_steps", { agency_id: OTHER })).rejects.toThrow("You aren't in that agency.");
  });

  it("reads and replaces the onboarding form, or resets it", async () => {
    const t = setup();
    type Out = { customised: boolean; sections: { key: string; builtIn: boolean; questions: { key: string; kind: string; required: boolean; builtIn: boolean; locked: boolean; choices?: unknown }[] }[] };
    const got = (await t.run("get_intake_form", { agency_id: AGENCY })) as Out;
    expect(got.customised).toBe(false);
    expect(got.sections.map((s) => s.key)).toEqual(["contact", "business", "domain", "payment", "meta", "audience", "method", "positioning", "offer", "starting"]);
    expect(got.sections[2]!.questions.find((q) => q.key === "loginId")).toMatchObject({ kind: "secret", builtIn: true, locked: true });
    const saved = (await t.run("update_intake_form", {
      agency_id: AGENCY,
      reset: false,
      sections: [
        { key: "contact", title: "About you", questions: [{ key: "firstName", label: "First name", required: true }] },
        { title: "Goals", description: "What you want", questions: [{ label: "Where you sell", kind: "multiselect", required: false, choices: ["Instagram", { value: "yt", label: "YouTube" }] }] },
      ],
    })) as Out;
    expect(saved.customised).toBe(true);
    expect(saved.sections[0]!.questions).toEqual([{ key: "firstName", label: "First name", kind: "text", required: true, help: null, example: null, builtIn: true, locked: false }]);
    expect(saved.sections[1]).toMatchObject({ key: "sec_goals", builtIn: false, description: "What you want", questions: [{ key: "f_where_you_sell", kind: "multiselect", builtIn: false, choices: [{ value: "instagram", label: "Instagram" }, { value: "yt", label: "YouTube" }] }] });
    expect(await t.run("update_intake_form", { agency_id: AGENCY, reset: true })).toMatchObject({ customised: false });
    expect(calls.filter((c) => c[0] === "form").map((c) => c[2] === null)).toEqual([false, true]);
    await expect(t.run("update_intake_form", { agency_id: AGENCY, reset: false })).rejects.toThrow("Pass sections, or reset true.");
    await expect(t.run("get_intake_form", { agency_id: OTHER })).rejects.toThrow("You aren't in that agency.");
  });
});
