import { agencyMembers, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  BUILTIN_ONBOARDING_STEPS,
  cleanOnboardingSteps,
  createAgency,
  createSubAccount,
  getAgencyOnboardingSteps,
  getClientWorkspace,
  getProject,
  guideFor,
  launchProject,
  onboardingPhase,
  onboardingSettings,
  saveOnboardingSteps,
  setClientTaskDone,
  startAgencyDelivery,
  updateOnboardingSettings,
} from "../src";

// Onboarding steps per agency and its Meta access instructions (docs/ONBOARDING-REVAMP.md §9).
let t: TestDb;
let owner: string;
let staff: string;
let client: string;
let agencyId: string;
let sub: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  staff = await t.createUser("staff@example.com");
  client = await t.createUser("client@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "Steps Co", slug: "steps-co" }));
  await t.admin.insert(agencyMembers).values({ agencyId, userId: staff, role: "staff" });
  await t.admin.execute(sql`update memberships set role_id = (select id from roles where key = 'agency_staff' and agency_id is null) where user_id = ${staff} and agency_id = ${agencyId}`);
  sub = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId: sub, agencyId, userId: client, role: "user", modules: ["onboarding"] });
});

afterAll(async () => {
  await t?.cleanup();
});

describe("onboarding steps (pure)", () => {
  it("built-in kinds get their fixed keys once; own steps get step_ keys; links need https", () => {
    const steps = cleanOnboardingSteps([
      { kind: "meta", name: "Meta partner access", required: false, key: "anything" },
      { kind: "link", name: "Book the kickoff call", url: "https://cal.example.com/kickoff" },
      { kind: "custom", name: "Book the kickoff call", help: "  " },
      { kind: "custom", name: "Sign", key: "step_sign" },
    ]);
    expect(steps).toEqual([
      { key: "meta_access", kind: "meta", name: "Meta partner access", required: false },
      { key: "step_book_the_kickoff_call", kind: "link", name: "Book the kickoff call", required: true, url: "https://cal.example.com/kickoff" },
      { key: "step_book_the_kickoff_call_2", kind: "custom", name: "Book the kickoff call", required: true },
      { key: "step_sign", kind: "custom", name: "Sign", required: true },
    ]);
    expect(() => cleanOnboardingSteps([{ kind: "form", name: "A" }, { kind: "form", name: "B" }])).toThrow('"Onboarding form" can be listed once.');
    expect(() => cleanOnboardingSteps([{ kind: "link", name: "Go", url: "http://x.example.com" }])).toThrow('"Go" needs an https:// link');
    expect(() => cleanOnboardingSteps([{ kind: "custom", name: " " }])).toThrow("Name every onboarding step");
    // Required steps lock the overview (onboarding tasks); optional ones are ordinary client tasks.
    expect(onboardingPhase(steps)!.tasks.map((x) => [x.taskKey, Boolean(x.isOnboarding)])).toEqual([
      ["meta_access", false],
      ["step_book_the_kickoff_call", true],
      ["step_book_the_kickoff_call_2", true],
      ["step_sign", true],
    ]);
    expect(onboardingPhase([])).toBeNull();
    expect(BUILTIN_ONBOARDING_STEPS.map((x) => x.key)).toEqual(["fill_worksheet", "upload_logo", "upload_images", "upload_testimonials", "meta_access", "payment_gateway", "domain_access"]);
  });
});

describe("onboarding steps per agency", () => {
  it("uses the built-in steps until changed; only owners and admins change them, after Client delivery is set up", async () => {
    expect(await as(staff, (tx) => getAgencyOnboardingSteps(tx, agencyId))).toEqual({ customised: false, steps: BUILTIN_ONBOARDING_STEPS });
    await expect(as(owner, (tx) => saveOnboardingSteps(tx, agencyId, []))).rejects.toThrow("Set up client delivery first");
    await as(owner, (tx) => startAgencyDelivery(tx, agencyId, null));
    await expect(as(staff, (tx) => saveOnboardingSteps(tx, agencyId, []))).rejects.toThrow("You don't have permission to change client delivery.");
    await expect(as(owner, (tx) => saveOnboardingSteps(tx, agencyId, [{ kind: "link", name: "Go" }]))).rejects.toThrow('"Go" needs an https:// link');
    const saved = await as(owner, (tx) =>
      saveOnboardingSteps(tx, agencyId, [
        { kind: "form", name: "Tell us about you", required: true },
        { kind: "custom", name: "Sign the contract", required: true, help: "We email it to you." },
        { kind: "link", name: "Join our Slack", required: false, url: "https://slack.example.com/join" },
      ]),
    );
    expect(saved.customised).toBe(true);
    expect(saved.steps.map((x) => x.key)).toEqual(["fill_worksheet", "step_sign_the_contract", "step_join_our_slack"]);
    expect((await as(staff, (tx) => getAgencyOnboardingSteps(tx, agencyId))).steps).toEqual(saved.steps);
  });

  it("the client's checklist follows the steps; a launched project gets them; the client ticks own steps, which completes onboarding", async () => {
    const before = await as(client, (tx) => getClientWorkspace(tx, sub));
    expect(before.checklist.map((c) => [c.key, c.step, c.required, c.taskId])).toEqual([
      ["fill_worksheet", "contact", true, null],
      ["step_sign_the_contract", null, true, null],
      ["step_join_our_slack", null, false, null],
    ]);
    expect(before.checklist[1]!.help).toBe("We email it to you.");
    expect(before.checklist[2]!.url).toBe("https://slack.example.com/join");

    const scope = { agencyId, subAccountId: sub, userId: owner };
    const id = await as(owner, (tx) => launchProject(tx, scope, { funnelType: "lead_magnet", operatorId: owner }));
    const p = (await as(owner, (tx) => getProject(tx, sub, id)))!;
    expect(p.phases[0]!.name).toBe("Client Onboarding");
    expect(p.phases[0]!.tasks.map((x) => [x.taskKey, x.owner, x.isOnboarding])).toEqual([
      ["fill_worksheet", "client", true],
      ["step_sign_the_contract", "client", true],
      ["step_join_our_slack", "client", false],
    ]);

    let ws = await as(client, (tx) => getClientWorkspace(tx, sub, id));
    expect(ws.onboardingMissing).toBe(true);
    const sign = ws.checklist.find((c) => c.key === "step_sign_the_contract")!;
    expect(sign.taskId).toBeTruthy();
    await as(client, (tx) => setClientTaskDone(tx, sign.taskId!, true));
    await t.admin.execute(sql`update project_tasks set done = true where project_id = ${id} and task_key = 'fill_worksheet'`);
    ws = await as(client, (tx) => getClientWorkspace(tx, sub, id));
    // The optional Slack step isn't done, but it doesn't hold the project back.
    expect(ws.checklist.find((c) => c.key === "step_join_our_slack")!.done).toBe(false);
    expect(ws.onboardingDone).toBe(true);
    expect(ws.onboardingMissing).toBe(false);
  });

  it("no steps: the project starts without a Client Onboarding phase and waits for nothing; reset brings the built-in steps back", async () => {
    await as(owner, (tx) => saveOnboardingSteps(tx, agencyId, []));
    const other = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "No onboarding" }));
    const id = await as(owner, (tx) => launchProject(tx, { agencyId, subAccountId: other, userId: owner }, { funnelType: "lead_magnet" }));
    const p = (await as(owner, (tx) => getProject(tx, other, id)))!;
    expect(p.phases.some((x) => x.name === "Client Onboarding")).toBe(false);
    expect((await as(owner, (tx) => getClientWorkspace(tx, other, id))).onboardingMissing).toBe(false);
    expect(await as(owner, (tx) => saveOnboardingSteps(tx, agencyId, null))).toEqual({ customised: false, steps: BUILTIN_ONBOARDING_STEPS });
  });
});

describe("Meta access instructions", () => {
  it("are saved with the agency's onboarding settings and shown in the client's Meta step", async () => {
    await as(owner, (tx) => updateOnboardingSettings(tx, agencyId, { metaBusinessId: "510878439923195", welcomeVideoUrl: "", metaInstructions: "Add both pages.", metaVideoUrl: "https://loom.example.com/meta" }));
    await expect(as(owner, (tx) => updateOnboardingSettings(tx, agencyId, { metaBusinessId: "", welcomeVideoUrl: "", metaVideoUrl: "http://x" }))).rejects.toThrow("Use a full https:// link for the Meta video");
    const [row] = await t.admin.execute<{ branding: Record<string, unknown> }>(sql`select branding from agencies where id = ${agencyId}`);
    const settings = onboardingSettings(row!.branding);
    expect(settings).toMatchObject({ metaBusinessId: "510878439923195", metaInstructions: "Add both pages.", metaVideoUrl: "https://loom.example.com/meta" });
    const guide = guideFor("meta_access", { agencyName: "Steps Co", ...settings });
    expect(guide.note).toBe("Add both pages.");
    expect(guide.actions?.map((a) => a.label)).toEqual(["Open Meta partner settings", "Watch how to do it"]);
    // Leaving the Meta fields out keeps them; "" removes one.
    await as(owner, (tx) => updateOnboardingSettings(tx, agencyId, { metaBusinessId: "510878439923195", welcomeVideoUrl: "" }));
    await as(owner, (tx) => updateOnboardingSettings(tx, agencyId, { metaBusinessId: "510878439923195", welcomeVideoUrl: "", metaInstructions: "" }));
    const [after] = await t.admin.execute<{ branding: Record<string, unknown> }>(sql`select branding from agencies where id = ${agencyId}`);
    expect(onboardingSettings(after!.branding)).toMatchObject({ metaInstructions: null, metaVideoUrl: "https://loom.example.com/meta" });
    // The agency's own steps get a guide from their help line and link.
    expect(guideFor("step_x", { agencyName: "A", metaBusinessId: null, steps: [{ key: "step_x", help: "Do it", url: "https://x.example.com" }] })).toMatchObject({ summary: "Do it", actions: [{ label: "Open the link", url: "https://x.example.com" }] });
  });
});
