import { beforeEach, describe, expect, it, vi } from "vitest";

// The Project Studio generator tools, with the core functions replaced: module access, the job belonging to the
// account, which core calls run, and the shape of the replies.
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const JOB = "33333333-2222-4333-8444-555555555555";
const FUNNEL = "22222222-2222-4333-8444-555555555555";
const DOC_REVIEW = "77777777-2222-4333-8444-555555555555";
const DOC_DRAFT = "88888888-2222-4333-8444-555555555555";
const calls: unknown[][] = [];
const saved = { courseName: "Glow Up", umName: "", price: "₹699", modules: [] as string[], logoUrl: "" };
const job = {
  id: JOB,
  kind: "mockups",
  status: "needs_review",
  costUsd: "1.250000",
  funnelId: FUNNEL,
  error: null,
  createdAt: new Date("2026-12-01T10:00:00Z"),
  feedback: null,
  state: { step: "done", items: [{ key: "module_box:1", label: "Module 1 box", title: "Foundations", w: 1024, h: 1024, status: "done", issues: [], path: "acc/mockups/m1.png", hq: false }] },
  output: {},
};
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    getCamInputs: async () => ({ itemId: null, inputs: real.camInputsSchema.parse(saved) }),
    patchCamInputs: async (_tx: unknown, _s: unknown, funnelId: string | null, patch: object) => (calls.push(["patch", funnelId, patch]), real.camInputsSchema.parse({ ...saved, ...patch })),
    enqueueJob: async (_tx: unknown, sub: string, input: { kind: string; funnelId: string | null; inputs: { courseName: string }; batch: boolean }) => (calls.push(["enqueue", sub, input.kind, input.funnelId, input.inputs.courseName, input.batch]), JOB),
    getJob: async (_tx: unknown, _sub: string, id: string) => (id === JOB ? job : null),
    listJobs: async () => [job],
    getStudioItem: async (_tx: unknown, _sub: string, id: string) =>
      id === DOC_REVIEW ? { id, current: { id: "v-review", status: "in_review" } } : id === DOC_DRAFT ? { id, current: { id: "v-draft", status: "draft" } } : null,
    retryJob: async (_tx: unknown, id: string) => void calls.push(["retry", id]),
    sendForReview: async (_tx: unknown, id: string, message?: string) => (calls.push(["send", id, message]), "r1"),
    reviewDecide: async (_tx: unknown, versionId: string, decision: string, note?: string) => void calls.push(["decide", versionId, decision, note]),
    reviseJob: async (_tx: unknown, id: string, feedback: string) => void calls.push(["revise", id, feedback]),
    redoImages: async (_tx: unknown, id: string, keys: string[], feedback: string) => void calls.push(["redo", id, keys, feedback]),
    approveImages: async (_tx: unknown, id: string, keys: string[]) => void calls.push(["approve", id, keys]),
    cancelJob: async (_tx: unknown, id: string) => void calls.push(["cancel", id]),
    createNurtureAutomations: async (_tx: unknown, scope: { subAccountId: string }, itemId: string, opts: object) => (
      calls.push(["nurture", scope.subAccountId, itemId, opts]), { workflows: [{ id: "w1", name: "Glow Up: Buyer emails", flow: "buyer" }], createdValues: ["landing_page"] }
    ),
  };
});

const { studioTools } = await import("../src/lib/mcp/tools-studio");

function setup(modules: string[] = ["project_studio"]) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level: "admin", modules, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  studioTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}

describe("MCP Project Studio generator tools", () => {
  beforeEach(() => void (calls.length = 0));

  it("registers every step, and refuses people without Project Studio", async () => {
    const t = setup([]);
    for (const n of ["get_cam_inputs", "save_cam_inputs", "start_generator", "list_generator_jobs", "get_generator_job", "revise_generator_job", "redo_generator_images", "approve_generator_images", "cancel_generator_job", "retry_generator_job", "send_document_for_review", "review_document"]) expect(t(n)).toBeTypeOf("function");
    await expect(t("start_generator")({ sub_account_id: SUB, kind: "sales_copy", batch: false })).rejects.toThrow(/Project Studio isn't turned on/);
    expect(calls).toEqual([]);
  });

  it("shows what each generator still needs, and saves only the fields given", async () => {
    const t = setup();
    const got = (await t("get_cam_inputs")({ sub_account_id: SUB, funnel_id: FUNNEL })) as { missing: Record<string, string[]> };
    expect(got.missing.ad_copy).toEqual(["Unique mechanism (UM) name"]);
    expect(got.missing.mockups).toContain("Logo (a transparent PNG link)");
    const out = (await t("save_cam_inputs")({ sub_account_id: SUB, funnel_id: FUNNEL, inputs: { umName: "The Glow Loop" } })) as { missing: Record<string, string[]> };
    expect(calls).toEqual([["patch", FUNNEL, { umName: "The Glow Loop" }]]);
    expect(out.missing.ad_copy).toEqual([]);
  });

  it("starts a generator from the saved inputs and reports its outputs", async () => {
    const t = setup();
    const started = (await t("start_generator")({ sub_account_id: SUB, funnel_id: FUNNEL, kind: "mockups", batch: true })) as { jobId: string; url: string };
    expect(calls).toEqual([["enqueue", SUB, "mockups", FUNNEL, "Glow Up", true]]);
    expect(started).toMatchObject({ jobId: JOB, url: `https://crm.example.test/s/${SUB}/project-studio/jobs/${JOB}` });
    const got = (await t("get_generator_job")({ sub_account_id: SUB, job_id: JOB })) as Record<string, unknown>;
    expect(got).toMatchObject({ status: "needs_review", done: true, costUsd: 1.25, step: null, document: null, pages: null });
    expect(got.images).toEqual([{ key: "module_box:1", label: "Module 1 box", title: "Foundations", status: "done", highQuality: false, issues: [], size: "1024x1024", url: expect.stringMatching(/\/storage\/v1\/object\/public\/media\/acc\/mockups\/m1\.png$/) }]);
    const list = (await t("list_generator_jobs")({ sub_account_id: SUB })) as { id: string }[];
    expect(list.map((j) => j.id)).toEqual([JOB]);
    expect(await t("list_generator_jobs")({ sub_account_id: SUB, funnel_id: "44444444-2222-4333-8444-555555555555" })).toEqual([]);
  });

  it("revises, redoes, approves and cancels only jobs in this account", async () => {
    const t = setup();
    await t("revise_generator_job")({ sub_account_id: SUB, job_id: JOB, feedback: "Shorter hero" });
    await t("redo_generator_images")({ sub_account_id: SUB, job_id: JOB, keys: ["module_box:1"], feedback: "Brighter" });
    await t("approve_generator_images")({ sub_account_id: SUB, job_id: JOB, keys: ["module_box:1"] });
    await t("cancel_generator_job")({ sub_account_id: SUB, job_id: JOB });
    expect(calls).toEqual([["revise", JOB, "Shorter hero"], ["redo", JOB, ["module_box:1"], "Brighter"], ["approve", JOB, ["module_box:1"]], ["cancel", JOB]]);
    await expect(t("cancel_generator_job")({ sub_account_id: SUB, job_id: "99999999-2222-4333-8444-555555555555" })).rejects.toThrow(/No generator job/);
    expect(calls).toHaveLength(4);
  });

  it("retries a stuck job in this account only", async () => {
    const t = setup();
    expect(await t("retry_generator_job")({ sub_account_id: SUB, job_id: JOB })).toMatchObject({ ok: true });
    await expect(t("retry_generator_job")({ sub_account_id: SUB, job_id: "99999999-2222-4333-8444-555555555555" })).rejects.toThrow(/No generator job/);
    expect(calls).toEqual([["retry", JOB]]);
  });

  it("sends a document for review, then approves it only while it's in review", async () => {
    const t = setup();
    expect(await t("send_document_for_review")({ sub_account_id: SUB, item_id: DOC_DRAFT, message: "Ad copy ready" })).toMatchObject({ ok: true, review_id: "r1" });
    await expect(t("send_document_for_review")({ sub_account_id: SUB, item_id: "99999999-2222-4333-8444-555555555555" })).rejects.toThrow(/No Project Studio document/);
    await expect(t("review_document")({ sub_account_id: SUB, item_id: DOC_DRAFT, decision: "approved" })).rejects.toThrow(/isn't in review/);
    expect(await t("review_document")({ sub_account_id: SUB, item_id: DOC_REVIEW, decision: "approved" })).toMatchObject({ ok: true, decision: "approved" });
    await t("review_document")({ sub_account_id: SUB, item_id: DOC_REVIEW, decision: "changes_requested", note: "Shorter headlines" });
    expect(calls).toEqual([["send", DOC_DRAFT, "Ad copy ready"], ["decide", "v-review", "approved", undefined], ["decide", "v-review", "changes_requested", "Shorter headlines"]]);
    await expect(setup([])("review_document")({ sub_account_id: SUB, item_id: DOC_REVIEW, decision: "approved" })).rejects.toThrow(/Project Studio isn't turned on/);
  });

  it("marks a job that used all its tries as stuck and done", async () => {
    const t = setup();
    Object.assign(job, { status: "queued", attempts: 8, updatedAt: new Date() });
    try {
      expect(await t("get_generator_job")({ sub_account_id: SUB, job_id: JOB })).toMatchObject({ stuck: true, done: true });
    } finally {
      Object.assign(job, { status: "needs_review", attempts: 0 });
    }
  });

  it("creates draft automations from a nurture document only for admins with Automations", async () => {
    const ITEM = "66666666-2222-4333-8444-555555555555";
    await expect(setup()("create_nurture_automations")({ sub_account_id: SUB, item_id: ITEM })).rejects.toThrow(/Only admins with Automations/);
    const out = (await setup(["project_studio", "automations"])("create_nurture_automations")({ sub_account_id: SUB, item_id: ITEM, flows: ["buyer"], unlock_module: 2 })) as { workflows: { url: string; status: string }[]; createdCustomValues: string[] };
    expect(calls).toEqual([["nurture", SUB, ITEM, { flows: ["buyer"], formIds: undefined, productId: undefined, courseId: undefined, unlockModule: 2, calendarId: undefined, whatsapp: undefined }]]);
    expect(out.workflows[0]).toMatchObject({ status: "draft", url: `https://crm.example.test/s/${SUB}/automations/w1` });
    expect(out.createdCustomValues).toEqual(["landing_page"]);
  });
});
