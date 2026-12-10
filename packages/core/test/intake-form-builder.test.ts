import { agencyMembers, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  accountIntakeForm,
  cleanIntakeForm,
  createAgency,
  createSubAccount,
  formForSteps,
  getAgencyIntakeForm,
  getClientIntake,
  getClientWorkspace,
  getIntakeOverview,
  INTAKE_SECTIONS,
  intakeProgress,
  intakeStepsDone,
  parseIntakeSection,
  resolveIntakeForm,
  saveIntakeForm,
  saveIntakeSection,
  saveOnboardingSteps,
  startAgencyDelivery,
  submitIntake,
  toStoredIntakeForm,
} from "../src";

// The intake form builder: each agency's own onboarding form (docs/ONBOARDING-REVAMP.md §9).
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
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "Form Co", slug: "form-co" }));
  await t.admin.insert(agencyMembers).values({ agencyId, userId: staff, role: "staff" });
  await t.admin.execute(sql`update memberships set role_id = (select id from roles where key = 'agency_staff' and agency_id is null) where user_id = ${staff} and agency_id = ${agencyId}`);
  sub = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId: sub, agencyId, userId: client, role: "user", modules: ["onboarding"] });
});

afterAll(async () => {
  await t?.cleanup();
});

describe("intake form builder (pure)", () => {
  it("built-in sections and questions keep their keys and what they do; own ones get sec_ / f_ keys and choices get values", () => {
    const form = cleanIntakeForm([
      { key: "contact", title: "About you", fields: [{ key: "firstName", label: "First name, please", kind: "textarea", required: true, placeholder: "e.g. Asha" }, { key: "nickname", label: "Nickname", kind: "text" }] },
      { key: "domain", title: "Domain", fields: [{ key: "domainName", label: "Your web address", required: true }] },
      { title: "Your goals", fields: [{ label: "Where you sell", kind: "multiselect", options: ["Instagram", "YouTube", " "] }, { label: "Your team", kind: "table", columns: ["Name", "Role"] }] },
    ]);
    expect(form[0]).toEqual({
      key: "contact",
      title: "About you",
      // The built-in question keeps its kind (the agency changes the wording); a new one gets an f_ key.
      fields: [
        { key: "firstName", label: "First name, please", kind: "text", counted: true, placeholder: "e.g. Asha" },
        { key: "f_nickname", label: "Nickname", kind: "text", counted: false },
      ],
    });
    // The domain section's login questions are put back (the form's logic needs them).
    expect(form[1]!.fields.map((f) => f.key)).toEqual(["domainName", "access", "loginId", "password"]);
    expect(form[2]).toMatchObject({
      key: "sec_your_goals",
      fields: [
        { key: "f_where_you_sell", kind: "multiselect", options: [{ value: "instagram", label: "Instagram" }, { value: "youtube", label: "YouTube" }] },
        { key: "f_your_team", kind: "table", columns: [{ key: "name", label: "Name" }, { key: "role", label: "Role" }], maxRows: 10 },
      ],
    });
    expect(() => cleanIntakeForm([{ key: "contact", title: "A" }, { key: "contact", title: "B" }])).toThrow('"Your details" can be in the form once.');
    expect(() => cleanIntakeForm([{ title: "X", fields: [{ label: "Pick", kind: "select", options: [] }] }])).toThrow('"Pick" needs at least one choice.');
    expect(() => cleanIntakeForm([{ title: "X", fields: [{ label: "Password", kind: "secret" }] }])).toThrow('"Password": choose what kind of answer it takes.');
    expect(() => cleanIntakeForm([{ title: " " }])).toThrow("Every section needs a title");
  });

  it("resolves the stored form for the client: built-in behaviour from the code, the agency's wording; junk is skipped", () => {
    expect(resolveIntakeForm(null)).toBe(INTAKE_SECTIONS);
    expect(toStoredIntakeForm(resolveIntakeForm(toStoredIntakeForm(INTAKE_SECTIONS)))).toEqual(toStoredIntakeForm(INTAKE_SECTIONS));
    const stored = cleanIntakeForm([
      { key: "offer", title: "Your offer", fields: [{ key: "programmePrice", label: "Price", kind: "text", required: true }] },
      { key: "starting", title: "Getting started", fields: [{ key: "passion", label: "Passion", required: true }] },
      { title: "Goals", fields: [{ label: "Where you sell", kind: "multiselect", options: ["Instagram", "YouTube"] }] },
    ]);
    const form = resolveIntakeForm([...stored, { key: "nope", title: "X", fields: [] }, { key: "sec_bad", title: "Bad", fields: [{ key: "f_x", label: "X", kind: "secret" }] }]);
    expect(form.map((s) => s.key)).toEqual(["offer", "starting", "sec_goals", "sec_bad"]);
    expect(form[3]!.fields).toEqual([]);
    const offer = form[0]!;
    // hasPaidProgramme is locked, so it's back; the price keeps its condition from the code.
    expect(offer.fields.map((f) => f.key)).toEqual(["programmePrice", "hasPaidProgramme"]);
    expect(offer.fields[0]).toMatchObject({ label: "Price", showIf: { field: "hasPaidProgramme", equals: ["yes"] }, counted: true });
    expect(offer.fields[0]!.placeholder).toBeUndefined();
    expect(form[1]!.showIf).toEqual({ section: "offer", field: "hasPaidProgramme", equals: ["no"] });
    // Several choices: stored as values, shown as labels, counted as filled when any is picked.
    expect(parseIntakeSection("sec_goals", { f_where_you_sell: ["youtube", "youtube"] }, form)).toEqual({ f_where_you_sell: ["youtube"] });
    expect(() => parseIntakeSection("sec_goals", { f_where_you_sell: ["tiktok"] }, form)).toThrow();
    // Without the offer section, Section E still follows the built-in default ("yes": hidden).
    const noOffer = resolveIntakeForm(stored.slice(1));
    expect(intakeProgress({}, [], noOffer).sections.map((s) => s.key)).toEqual(["sec_goals"]);
  });

  it("the domain, payment and Meta sections and the uploads follow the onboarding steps", () => {
    const { sections, uploads } = formForSteps(INTAKE_SECTIONS, [{ kind: "form" }, { kind: "meta" }, { kind: "logo" }, { kind: "custom" }]);
    expect(sections.map((s) => s.key)).not.toContain("domain");
    expect(sections.map((s) => s.key)).not.toContain("payment");
    expect(sections.map((s) => s.key)).toContain("meta");
    expect(uploads).toEqual(["logo"]);
    // "Fill in the form" is every section that isn't an access section.
    const form = resolveIntakeForm(cleanIntakeForm([{ title: "Goals", fields: [{ label: "Goal", kind: "text", required: true }] }, { key: "meta", title: "Meta", fields: [] }]));
    expect(intakeStepsDone({}, [], false, [], form)).toEqual([]);
    expect(intakeStepsDone({ sec_goals: { f_goal: "More calls" } }, [], false, [], form)).toEqual(["fill_worksheet"]);
  });
});

describe("intake form per agency", () => {
  it("uses the built-in form until changed; only owners and admins change it, after Client delivery is set up", async () => {
    expect(await as(staff, (tx) => getAgencyIntakeForm(tx, agencyId))).toEqual({ customised: false, sections: toStoredIntakeForm(INTAKE_SECTIONS) });
    await expect(as(owner, (tx) => saveIntakeForm(tx, agencyId, []))).rejects.toThrow("Set up client delivery first");
    await as(owner, (tx) => startAgencyDelivery(tx, agencyId, null));
    await expect(as(staff, (tx) => saveIntakeForm(tx, agencyId, []))).rejects.toThrow("You don't have permission to change client delivery.");
    await expect(as(owner, (tx) => saveIntakeForm(tx, agencyId, [{ title: "X", fields: [{ label: "Pick", kind: "select" }] }]))).rejects.toThrow('"Pick" needs at least one choice.');
    const saved = await as(owner, (tx) =>
      saveIntakeForm(tx, agencyId, [
        { key: "contact", title: "About you", fields: [{ key: "firstName", label: "First name", kind: "text", counted: true }, { key: "email", label: "Email", kind: "email", counted: true }] },
        { key: "domain", title: "Your domain", fields: [{ key: "domainName", label: "Domain", kind: "text", counted: true }] },
        { title: "Your goals", fields: [{ label: "Main goal", kind: "textarea", counted: true }, { label: "Where you sell", kind: "multiselect", options: ["Instagram", "YouTube"] }] },
      ]),
    );
    expect(saved.customised).toBe(true);
    expect(saved.sections.map((s) => s.key)).toEqual(["contact", "domain", "sec_your_goals"]);
    expect((await as(staff, (tx) => getAgencyIntakeForm(tx, agencyId))).sections).toEqual(saved.sections);
  });

  it("the client answers the agency's questions; the completion, the steps and the team's view follow the form", async () => {
    const scope = { agencyId, subAccountId: sub, userId: client };
    const form = await as(client, (tx) => accountIntakeForm(tx, sub));
    expect(form.sections.map((s) => s.key)).toEqual(["contact", "domain", "sec_your_goals"]);
    expect(form.uploads).toEqual(["logo", "photo", "testimonial"]);
    // A section the form doesn't have, or a choice it doesn't offer, is refused with the question's label.
    await expect(as(client, (tx) => saveIntakeSection(tx, scope, "audience", { whoYouHelp: "x" }))).rejects.toThrow("Unknown section.");
    await expect(as(client, (tx) => saveIntakeSection(tx, scope, "sec_your_goals", { f_where_you_sell: ["tiktok"] }))).rejects.toThrow(/^Where you sell:/);
    await as(client, (tx) => saveIntakeSection(tx, scope, "contact", { firstName: "Asha", email: "asha@example.com" }));
    const r = await as(client, (tx) => saveIntakeSection(tx, scope, "sec_your_goals", { f_main_goal: "50 calls a month", f_where_you_sell: ["instagram"] }));
    // contact (2) + goals (1 counted) + how to connect the domain (DNS by default) are done; the domain's name isn't.
    expect(r.completion).toBe(80);
    let ws = await as(client, (tx) => getClientWorkspace(tx, sub));
    expect(ws.checklist.find((c) => c.key === "fill_worksheet")!.done).toBe(true);
    expect(ws.checklist.find((c) => c.key === "domain_access")!.done).toBe(false);

    const overview = await as(owner, (tx) => getIntakeOverview(tx, sub));
    expect(overview.sections.find((s) => s.key === "sec_your_goals")!.items).toEqual([
      { key: "f_main_goal", label: "Main goal", value: "50 calls a month" },
      { key: "f_where_you_sell", label: "Where you sell", value: "Instagram" },
    ]);

    // Removing the domain step removes its section: the completion no longer counts it.
    await as(owner, (tx) =>
      saveOnboardingSteps(tx, agencyId, [
        { kind: "form", name: "Fill in the form" },
        { kind: "logo", name: "Upload your logo" },
      ]),
    );
    const after = await as(client, (tx) => accountIntakeForm(tx, sub));
    expect(after.sections.map((s) => s.key)).toEqual(["contact", "sec_your_goals"]);
    expect(after.uploads).toEqual(["logo"]);
    await as(client, (tx) => submitIntake(tx, scope));
    expect((await as(client, (tx) => getClientIntake(tx, sub))).completion).toBe(100);
    ws = await as(client, (tx) => getClientWorkspace(tx, sub));
    expect(ws.checklist.map((c) => c.key)).toEqual(["fill_worksheet", "upload_logo"]);

    // Back to the built-in form: the answers are still there.
    expect((await as(owner, (tx) => saveIntakeForm(tx, agencyId, null))).customised).toBe(false);
    expect((await as(client, (tx) => getClientIntake(tx, sub))).answers.sec_your_goals).toEqual({ f_main_goal: "50 calls a month", f_where_you_sell: ["instagram"] });
  });
});
