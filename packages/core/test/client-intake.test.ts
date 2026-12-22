import { randomBytes } from "node:crypto";
import { clientIntakeSecrets, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  applyIntakeTaxProfile,
  applyIntakeToCamInputs,
  checkIntakeUpload,
  fileTypeOf,
  getCamInputs,
  getIntakeOverview,
  intakeLinkRecipients,
  intakeAnswersView,
  intakeCamPatch,
  intakeCamValues,
  readIntakeSecret,
  teamApplyIntakeTaxProfile,
  teamConnectIntakeGateway,
  connectIntakeGateway,
  listIntakeUploads,
  registerIntakeUpload,
  removeIntakeUpload,
  createAgency,
  createProject,
  createSubAccount,
  getProject,
  getTaxProfile,
  intakeStepsDone,
  listPaymentAccounts,
  syncIntakeSteps,
  UserFacingError,
  fieldShown,
  getClientIntake,
  INTAKE_SECTIONS,
  intakeProgress,
  parseIntakeSection,
  readIntakeSecrets,
  saveIntakeLogin,
  saveIntakeSection,
  saveIntakeSecret,
  sectionShown,
  submitIntake,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

describe("intake form (pure)", () => {
  it("runs in the wizard's order, with an example on every question from Section A on and four example pillar rows", () => {
    expect(INTAKE_SECTIONS.map((sec) => sec.key)).toEqual(["contact", "business", "domain", "payment", "meta", "audience", "method", "positioning", "offer", "starting"]);
    const fromA = INTAKE_SECTIONS.slice(INTAKE_SECTIONS.findIndex((sec) => sec.key === "audience"));
    for (const sec of fromA)
      for (const f of sec.fields) {
        if (f.kind === "text" || f.kind === "textarea") expect(f.placeholder, `${sec.key}.${f.key}`).toMatch(/^e\.g\. /);
      }
    const pillars = INTAKE_SECTIONS.find((sec) => sec.key === "method")!.fields.find((f) => f.key === "pillars")!;
    expect(pillars.kind === "table" && pillars.examples?.length).toBe(4);
    // Empty example rows aren't stored.
    expect(parseIntakeSection("method", { pillars: [{ pillar: "Clarity" }, {}, {}, {}] })).toEqual({ pillars: [{ pillar: "Clarity", outcome: "", time: "", alone: "", prereqs: "", tools: "" }] });
  });

  it("keeps known fields only, checks types, and never stores logins or the gateway secret with the answers", () => {
    expect(parseIntakeSection("contact", { firstName: " Asha ", nickname: "x", email: "asha@example.com" })).toEqual({ firstName: "Asha", email: "asha@example.com" });
    expect(() => parseIntakeSection("contact", { email: "not an email" })).toThrow();
    expect(() => parseIntakeSection("contact", { firstName: 5 })).toThrow();
    expect(parseIntakeSection("domain", { domainName: "asha.in", access: "login", loginId: "me@asha.in", password: "hunter2" })).toEqual({ domainName: "asha.in", access: "login" });
    expect(parseIntakeSection("payment", { provider: "razorpay", keyId: "rzp_live_x", keySecret: "s3cret" })).toEqual({ provider: "razorpay", keyId: "rzp_live_x" });
    expect(() => parseIntakeSection("payment", { provider: "paypal" })).toThrow();
    expect(() => parseIntakeSection("nope", {})).toThrow(/Unknown intake section/);
    // The pillar map drops empty rows and caps the number of rows.
    expect(parseIntakeSection("method", { pillars: [{ pillar: "Mindset", outcome: "Clarity" }, { pillar: "" }] })).toEqual({
      pillars: [{ pillar: "Mindset", outcome: "Clarity", time: "", alone: "", prereqs: "", tools: "" }],
    });
    expect(() => parseIntakeSection("method", { pillars: Array.from({ length: 13 }, () => ({ pillar: "x" })) })).toThrow();
  });

  it("Section E replaces the main programme questions for people without a paid programme", () => {
    const e = INTAKE_SECTIONS.find((s) => s.key === "starting")!;
    const offer = INTAKE_SECTIONS.find((s) => s.key === "offer")!;
    const price = offer.fields.find((f) => f.key === "programmePrice")!;
    expect(sectionShown(e, {})).toBe(false); // "yes" is the default
    expect(fieldShown(offer, price, {})).toBe(true);
    expect(sectionShown(e, { offer: { hasPaidProgramme: "no" } })).toBe(true);
    expect(fieldShown(offer, price, { offer: { hasPaidProgramme: "no" } })).toBe(false);
    const withProgramme = intakeProgress({}).sections.map((s) => s.key);
    const without = intakeProgress({ offer: { hasPaidProgramme: "no" } }).sections.map((s) => s.key);
    expect(withProgramme).not.toContain("starting");
    expect(without).toContain("starting");
  });

  it("counts answered questions; defaults count for choices; optional questions don't count", () => {
    const empty = intakeProgress({});
    expect(empty.percent).toBeGreaterThan(0); // the choices with defaults (domain access, paid programme)
    expect(empty.percent).toBeLessThan(10);
    const contact = { firstName: "A", lastName: "B", email: "a@b.co", whatsapp: "1", address: "x", city: "c", state: "s", pincode: "1" };
    const p = intakeProgress({ contact });
    expect(p.sections.find((s) => s.key === "contact")).toMatchObject({ answered: 8, total: 8, complete: true });
    expect(p.percent).toBeGreaterThan(empty.percent);
    // Optional links don't change the percent.
    expect(intakeProgress({ contact, business: { instagram: "https://instagram.com/a" } }).percent).toBe(p.percent);
    // Everything answered is 100.
    const all: Record<string, Record<string, unknown>> = {};
    for (const s of INTAKE_SECTIONS) all[s.key] = Object.fromEntries(s.fields.filter((f) => f.counted).map((f) => [f.key, f.kind === "checkbox" ? true : f.kind === "table" ? [{ pillar: "x" }] : f.kind === "select" ? f.options[0]!.value : "x"]));
    // The gateway counts once it's shared, not when it's chosen.
    expect(intakeProgress(all).percent).toBeLessThan(100);
    expect(intakeProgress(all).sections.find((s) => s.key === "payment")).toMatchObject({ answered: 1, total: 2, complete: false });
    all.payment = { ...all.payment, keyId: "rzp_live_abcdef" };
    expect(intakeProgress(all, ["gateway_key_secret"]).percent).toBe(100);
    expect(intakeProgress({ ...all, payment: { provider: "cashfree" } }, ["gateway_login", "gateway_password"]).percent).toBe(100);
    // Sharing the registrar login makes both parts required questions; they count once saved.
    const login = { ...all, domain: { domainName: "a.in", access: "login" } };
    expect(intakeProgress(login, ["gateway_key_secret"]).sections.find((s) => s.key === "domain")).toMatchObject({ answered: 2, total: 4 });
    expect(intakeProgress(login, ["gateway_key_secret", "domain_login", "domain_password"]).percent).toBe(100);
  });
});

describe("steps the intake ticks (pure)", () => {
  it("each step needs its own part filled in", () => {
    expect(intakeStepsDone({}, [], false)).toEqual([]);
    expect(intakeStepsDone({}, [], true)).toEqual(["fill_worksheet"]);
    expect(intakeStepsDone({ meta: { partnerAccess: true } }, [], false)).toEqual(["meta_access"]);
    expect(intakeStepsDone({ meta: { partnerAccess: false } }, [], false)).toEqual([]);
    // Domain: the DNS route needs only the name; the login route needs both parts saved.
    expect(intakeStepsDone({ domain: { domainName: "a.in" } }, [], false)).toEqual(["domain_access"]);
    expect(intakeStepsDone({ domain: { domainName: "a.in", access: "login" } }, ["domain_login"], false)).toEqual([]);
    expect(intakeStepsDone({ domain: { domainName: "a.in", access: "login" } }, ["domain_login", "domain_password"], false)).toEqual(["domain_access"]);
    // Gateway: connected, or the Key Secret sent with the Key ID, or the login and password.
    expect(intakeStepsDone({ payment: { gatewayStatus: "connected" } }, [], false)).toEqual(["payment_gateway"]);
    expect(intakeStepsDone({ payment: {} }, ["gateway_key_secret"], false)).toEqual([]);
    expect(intakeStepsDone({ payment: { keyId: "rzp_live_abcdef" } }, ["gateway_key_secret"], false)).toEqual(["payment_gateway"]);
    expect(intakeStepsDone({ payment: { provider: "cashfree" } }, ["gateway_login"], false)).toEqual([]);
    expect(intakeStepsDone({ payment: { provider: "cashfree" } }, ["gateway_login", "gateway_password"], false)).toEqual(["payment_gateway"]);
    // Uploads: one file of a kind ticks its step.
    expect(intakeStepsDone({}, [], false, ["logo", "testimonial", "testimonial"])).toEqual(["upload_logo", "upload_testimonials"]);
    expect(intakeStepsDone({}, [], false, ["photo"])).toEqual(["upload_images"]);
  });

  it("the team's view lists answered questions with labels, never logins", () => {
    const view = intakeAnswersView({
      contact: { firstName: "Asha", lastName: "" },
      domain: { domainName: "asha.in", access: "login" },
      method: { pillars: [{ pillar: "Mindset", outcome: "Calm" }, { pillar: "" }] },
      meta: { partnerAccess: true },
      offer: { hasPaidProgramme: "no" },
    });
    const items = (key: string) => view.find((s) => s.key === key)!.items;
    expect(items("contact")).toEqual([{ key: "firstName", label: "First name", value: "Asha" }]);
    expect(items("domain").map((i) => i.key)).toEqual(["domainName", "access"]); // the login fields aren't listed
    expect(items("method")[0]).toMatchObject({ key: "pillars", rows: [{ pillar: "Mindset", outcome: "Calm" }] });
    expect(items("meta")[0]).toMatchObject({ value: "Yes" });
    expect(items("offer")[0]).toMatchObject({ value: "Not yet" });
    expect(view.map((s) => s.key)).toContain("starting");
    // What a section counts as answered is what it lists: a choice's default, but not empty table rows.
    const fresh = intakeAnswersView({ method: { pillars: [{ pillar: "" }] } });
    const offer = fresh.find((s) => s.key === "offer")!;
    expect(offer.answered).toBe(offer.items.length);
    expect(offer.items[0]).toMatchObject({ key: "hasPaidProgramme", value: "Yes" });
    const method = fresh.find((s) => s.key === "method")!;
    expect([method.answered, method.items.length]).toEqual([0, 0]);
  });

  it("maps the intake to the CAM inputs and fills only empty ones", () => {
    const values = intakeCamValues(
      {
        contact: { firstName: "Asha", lastName: "Iyer" },
        audience: { whoYouHelp: "New mums", pointA: "Tired" },
        offer: { story: "I was a nurse.", credentials: "500 mums", programmeGuarantee: "7 days" },
      },
      [
        { kind: "logo", url: "https://x/logo.png", mime: "image/png" },
        { kind: "photo", url: "https://x/me.png", mime: "image/png" },
        { kind: "testimonial", url: "https://x/t.mp4", mime: "video/mp4" },
      ],
    );
    expect(values).toEqual({
      coachName: "Asha Iyer",
      originStory: "I was a nurse.",
      credentials: "500 mums",
      guarantee: "7 days",
      buyerNotes: "Who they help: New mums\n\nPoint A: Tired",
      logoUrl: "https://x/logo.png",
      coachPhotoUrls: ["https://x/me.png"],
    });
    // No paid programme: its guarantee isn't used.
    expect(intakeCamValues({ offer: { hasPaidProgramme: "no", programmeGuarantee: "old" } }, [])).toEqual({});
    const { patch, filled, kept } = intakeCamPatch(values, { coachName: "Dr. Asha", coachPhotoUrls: [], logoUrl: "" });
    expect(kept).toEqual(["coachName"]);
    expect(filled).toEqual(["originStory", "credentials", "guarantee", "buyerNotes", "logoUrl", "coachPhotoUrls"]);
    expect(patch.coachName).toBeUndefined();
  });

  it("checks an onboarding file's kind, type and size", () => {
    const file = (name: string, sizeBytes = 1000) => ({ name, mime: fileTypeOf(name).mime, sizeBytes });
    expect(checkIntakeUpload("logo", file("a.png"))).toEqual({ kind: "logo", folder: "brand", bucket: "media" });
    expect(checkIntakeUpload("logo", file("a.ai"))).toEqual({ kind: "logo", folder: "brand", bucket: "library" });
    expect(checkIntakeUpload("photo", file("a.jpg"))).toEqual({ kind: "photo", folder: "coach_images", bucket: "media" }); // filed into the Library's Coach Images
    expect(checkIntakeUpload("photo", file("a.heic")).bucket).toBe("library");
    expect(checkIntakeUpload("testimonial", file("a.mp4"))).toEqual({ kind: "testimonial", folder: "testimonials", bucket: "media" });
    expect(() => checkIntakeUpload("contract", file("a.png"))).toThrow(UserFacingError);
    expect(() => checkIntakeUpload("logo", file("a.mp4"))).toThrow(/image/);
    expect(() => checkIntakeUpload("photo", file("a.pdf"))).toThrow(UserFacingError);
    expect(() => checkIntakeUpload("testimonial", file("a.exe"))).toThrow(/Programs/);
    // 20 GB of any type in R2; 50 MB while the server has only Supabase Storage.
    expect(checkIntakeUpload("testimonial", file("a.mov", 20 * 1024 ** 3), "r2").kind).toBe("testimonial");
    expect(() => checkIntakeUpload("testimonial", file("a.mov", 20 * 1024 ** 3 + 1), "r2")).toThrow(/20 GB/);
    expect(() => checkIntakeUpload("testimonial", file("a.mov", 51 * 1024 * 1024))).toThrow(/50 MB/);
    expect(() => checkIntakeUpload("logo", file("a.png", 0))).toThrow(/empty/);
  });

  it("the worksheet step needs every question section that applies, not the access sections", () => {
    const all: Record<string, Record<string, unknown>> = {};
    for (const s of INTAKE_SECTIONS) {
      if (["domain", "payment", "meta", "starting"].includes(s.key)) continue;
      all[s.key] = Object.fromEntries(s.fields.filter((f) => f.counted).map((f) => [f.key, f.kind === "table" ? [{ pillar: "x" }] : f.kind === "select" ? f.options[0]!.value : "x"]));
    }
    expect(intakeStepsDone(all, [], false)).toContain("fill_worksheet");
    // Without a paid programme, Section E has to be filled in too.
    expect(intakeStepsDone({ ...all, offer: { ...all.offer, hasPaidProgramme: "no" } }, [], false)).not.toContain("fill_worksheet");
    const { contact: _, ...noContact } = all;
    expect(intakeStepsDone(noContact, [], false)).not.toContain("fill_worksheet");
  });
});

let t: TestDb;
let owner: string;
let client: string;
let outsider: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  client = await t.createUser("client@example.com");
  outsider = await t.createUser("outsider@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Quantseekho" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: client, role: "user", modules: ["onboarding"] });
});

afterAll(async () => {
  await t?.cleanup();
});

describe("intake (database)", () => {
  it("saves section by section, merging; tracks completion; stays submitted after a correction", async () => {
    const scope = { agencyId, subAccountId, userId: client };
    expect(await as(client, (tx) => getClientIntake(tx, subAccountId))).toMatchObject({ answers: {}, status: "not_started", completion: 0, secretsSaved: [] });
    const first = await as(client, (tx) => saveIntakeSection(tx, scope, "contact", { firstName: "Asha", email: "asha@example.com" }));
    expect(first.status).toBe("in_progress");
    await as(client, (tx) => saveIntakeSection(tx, scope, "contact", { lastName: "Iyer" }));
    const after = await as(client, (tx) => getClientIntake(tx, subAccountId));
    expect(after.answers.contact).toEqual({ firstName: "Asha", email: "asha@example.com", lastName: "Iyer" });
    expect(after.completion).toBe(intakeProgress(after.answers).percent);
    expect((await as(client, (tx) => submitIntake(tx, scope))).status).toBe("submitted");
    await as(client, (tx) => saveIntakeSection(tx, scope, "business", { brandName: "Quantseekho" }));
    const corrected = await as(client, (tx) => getClientIntake(tx, subAccountId));
    expect(corrected).toMatchObject({ status: "submitted" });
    expect(corrected.submittedAt).not.toBeNull();
    // The team sees the same answers; someone outside the agency sees nothing and can't write.
    expect((await as(owner, (tx) => getClientIntake(tx, subAccountId))).answers).toEqual(corrected.answers);
    expect(await as(outsider, (tx) => getClientIntake(tx, subAccountId))).toMatchObject({ answers: {}, status: "not_started" });
    await expect(as(outsider, (tx) => saveIntakeSection(tx, { agencyId, subAccountId, userId: outsider }, "contact", { firstName: "x" }))).rejects.toThrow("You can't change this onboarding form.");
  });

  it("logins are sealed before they reach the database; the client can't read them back, the agency owner can", async () => {
    await as(client, (tx) => saveIntakeSecret(tx, subAccountId, "domain_login", "me@quantseekho.in"));
    await as(client, (tx) => saveIntakeSecret(tx, subAccountId, "domain_password", "hunter2-secret"));
    const raw = await t.admin.select().from(clientIntakeSecrets);
    expect(raw).toHaveLength(2);
    expect(JSON.stringify(raw)).not.toMatch(/quantseekho\.in|hunter2/);
    expect(raw.every((r) => r.encryptedValue.startsWith("v1."))).toBe(true);
    expect(await as(client, (tx) => readIntakeSecrets(tx, subAccountId))).toEqual([]);
    expect((await as(client, (tx) => getClientIntake(tx, subAccountId))).secretsSaved.map((s) => s.kind)).toEqual(["domain_login", "domain_password"]);
    const read = await as(owner, (tx) => readIntakeSecrets(tx, subAccountId));
    expect(read.map((r) => [r.kind, r.value]).sort()).toEqual([["domain_login", "me@quantseekho.in"], ["domain_password", "hunter2-secret"]]);
    // Clearing removes it; outsiders can't save.
    await as(client, (tx) => saveIntakeSecret(tx, subAccountId, "domain_password", ""));
    expect((await as(owner, (tx) => readIntakeSecrets(tx, subAccountId))).map((r) => r.kind)).toEqual(["domain_login"]);
    // A Key Secret the client couldn't connect themselves waits here for the team.
    await as(client, (tx) => saveIntakeSecret(tx, subAccountId, "gateway_key_secret", "rzp-secret-value"));
    expect((await as(owner, (tx) => readIntakeSecrets(tx, subAccountId))).find((r) => r.kind === "gateway_key_secret")?.value).toBe("rzp-secret-value");
    await expect(as(outsider, (tx) => saveIntakeSecret(tx, subAccountId, "gateway_login", "x"))).rejects.toThrow("You can't change this onboarding form.");
    await expect(as(client, (tx) => saveIntakeSecret(tx, subAccountId, "bank_pin" as "domain_login", "x"))).rejects.toThrow("Unknown login.");
    // Audit rows never hold the value.
    expect(JSON.stringify(await t.admin.execute(sql`select metadata from audit_log where entity_type = 'client_intake_secrets'`))).not.toMatch(/quantseekho|hunter2|v1\./);
  });
});

describe("intake effects (database)", () => {
  const VALID_GSTIN = "29ABCDE1234F1ZW";
  let sub2: string;
  let scopeClient: { agencyId: string; subAccountId: string; userId: string };
  let scopeOwner: { agencyId: string; subAccountId: string; userId: string };
  beforeAll(async () => {
    sub2 = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
    await t.admin.insert(subAccountMembers).values({ subAccountId: sub2, agencyId, userId: client, role: "user", modules: ["onboarding"] });
    scopeClient = { agencyId, subAccountId: sub2, userId: client };
    scopeOwner = { agencyId, subAccountId: sub2, userId: owner };
  });

  it("rejects a GSTIN that isn't valid and stores a valid one normalised", async () => {
    await expect(as(client, (tx) => saveIntakeSection(tx, scopeClient, "business", { gstin: "29ABCDE1234F1Z6" }))).rejects.toThrow(UserFacingError);
    await as(client, (tx) => saveIntakeSection(tx, scopeClient, "business", { gstin: " 29abcde1234f1zw " }));
    expect((await as(client, (tx) => getClientIntake(tx, sub2))).answers.business).toMatchObject({ gstin: VALID_GSTIN });
  });

  it("GST details go into the business profile for people who can edit settings, and wait for the team otherwise", async () => {
    await as(client, (tx) => saveIntakeSection(tx, scopeClient, "contact", { address: "12 MG Road", city: "Bengaluru", state: "Karnataka", pincode: "560001" }));
    await as(client, (tx) => saveIntakeSection(tx, scopeClient, "business", { legalName: "Lets Conceive LLP" }));
    const answers = (await as(client, (tx) => getClientIntake(tx, sub2))).answers;
    expect(await as(client, (tx) => applyIntakeTaxProfile(tx, scopeClient, answers))).toBe("pending");
    expect((await as(owner, (tx) => getTaxProfile(tx, sub2))).gstin).toBeNull();
    expect((await as(client, (tx) => getClientIntake(tx, sub2))).answers.business).toMatchObject({ taxProfile: "pending" });
    // The client can't set the server's fields themselves.
    await as(client, (tx) => saveIntakeSection(tx, scopeClient, "business", { taxProfile: "saved" }));
    expect((await as(client, (tx) => getClientIntake(tx, sub2))).answers.business).toMatchObject({ taxProfile: "pending" });
    expect(await as(owner, (tx) => applyIntakeTaxProfile(tx, scopeOwner, answers))).toBe("saved");
    expect(await as(owner, (tx) => getTaxProfile(tx, sub2))).toMatchObject({ gstin: VALID_GSTIN, legalName: "Lets Conceive LLP", address: "12 MG Road, Bengaluru, Karnataka, 560001" });
    expect((await as(owner, (tx) => getClientIntake(tx, sub2))).answers.business).toMatchObject({ taxProfile: "saved" });
  });

  it("Razorpay keys connect for admins, are sent sealed to the team otherwise, and wrong keys come back as an error", async () => {
    const ok = async () => undefined;
    await expect(as(client, (tx) => connectIntakeGateway(tx, scopeClient, { keyId: "pk_live_x", keySecret: "s".repeat(20) }, ok))).rejects.toThrow(/rzp_live_/);
    // The client can't connect payment accounts: the Key Secret goes to the team, sealed.
    expect(await as(client, (tx) => connectIntakeGateway(tx, scopeClient, { keyId: "rzp_live_abcdef12", keySecret: "client-key-secret-1" }, ok))).toBe("sent");
    expect(await as(owner, (tx) => listPaymentAccounts(tx, sub2))).toHaveLength(0);
    expect((await as(owner, (tx) => readIntakeSecrets(tx, sub2))).find((r) => r.kind === "gateway_key_secret")?.value).toBe("client-key-secret-1");
    const after = (await as(client, (tx) => getClientIntake(tx, sub2))).answers.payment;
    expect(after).toMatchObject({ provider: "razorpay", keyId: "rzp_live_abcdef12", gatewayStatus: "sent" });
    expect(JSON.stringify(after)).not.toContain("client-key-secret-1");
    // Wrong keys: Razorpay's answer is shown, nothing is saved.
    const bad = async () => {
      const { ProviderError } = await import("../src/payment-providers");
      throw new ProviderError("Razorpay rejected those keys.");
    };
    await expect(as(owner, (tx) => connectIntakeGateway(tx, scopeOwner, { keyId: "rzp_live_abcdef12", keySecret: "wrong-secret-123" }, bad))).rejects.toThrow("Razorpay rejected those keys.");
    expect(await as(owner, (tx) => listPaymentAccounts(tx, sub2))).toHaveLength(0);
    // An owner connects it in Payments directly.
    expect(await as(owner, (tx) => connectIntakeGateway(tx, scopeOwner, { keyId: "rzp_live_abcdef12", keySecret: "owner-key-secret-1" }, ok))).toBe("connected");
    expect((await as(owner, (tx) => listPaymentAccounts(tx, sub2))).map((a) => a.provider)).toEqual(["razorpay"]);
    expect((await as(owner, (tx) => getClientIntake(tx, sub2))).answers.payment).toMatchObject({ gatewayStatus: "connected" });
  });

  it("ticks the client's onboarding steps on open projects once their parts are filled in, never unticking", async () => {
    const projectId = await as(owner, (tx) => createProject(tx, scopeOwner, { name: "CAM launch", status: "onboarding", operatorId: owner, funnelType: "CAM", driveFolderUrl: "", assetsFolderUrl: "", startVideoUrl: "", worksheetUrl: "" }));
    const keys = async () => (await as(owner, (tx) => getProject(tx, sub2, projectId)))!.phases.flatMap((p) => p.tasks).filter((x) => x.done).map((x) => x.taskKey);
    // Gateway connected above already counts.
    expect(await as(client, (tx) => syncIntakeSteps(tx, sub2))).toEqual(["payment_gateway"]);
    await as(client, (tx) => saveIntakeSection(tx, scopeClient, "meta", { partnerAccess: true }));
    await as(client, (tx) => saveIntakeSection(tx, scopeClient, "domain", { domainName: "letsconceive.in" }));
    expect((await as(client, (tx) => syncIntakeSteps(tx, sub2))).sort()).toEqual(["domain_access", "meta_access"]);
    expect((await keys()).sort()).toEqual(["domain_access", "meta_access", "payment_gateway"]);
    // Nothing more to tick; unchecking partner access doesn't untick the step.
    await as(client, (tx) => saveIntakeSection(tx, scopeClient, "meta", { partnerAccess: false }));
    expect(await as(client, (tx) => syncIntakeSteps(tx, sub2))).toEqual([]);
    expect(await keys()).toContain("meta_access");
    // Submitting ticks the worksheet step.
    await as(client, (tx) => submitIntake(tx, scopeClient));
    expect(await as(client, (tx) => syncIntakeSteps(tx, sub2))).toEqual(["fill_worksheet"]);
    // Saving a login from the form updates the completion (saved logins count).
    await as(client, (tx) => saveIntakeSection(tx, scopeClient, "domain", { access: "login" }));
    const before = (await as(client, (tx) => getClientIntake(tx, sub2))).completion;
    const res = await as(client, (tx) => saveIntakeLogin(tx, scopeClient, "domain_login", "me@letsconceive.in"));
    expect(res.completion).toBeGreaterThan(before);
    const now = await as(client, (tx) => getClientIntake(tx, sub2));
    expect(now.completion).toBe(intakeProgress(now.answers, now.secretsSaved.map((x) => x.kind)).percent);
    // People outside the agency tick nothing.
    expect(await as(outsider, (tx) => syncIntakeSteps(tx, sub2))).toEqual([]);

    // Uploads go into the library's folders and tick their step on the first file.
    const file = (folder: string, ext = "png") => `${sub2}/${folder}/${crypto.randomUUID()}.${ext}`;
    const logo = await as(client, (tx) => registerIntakeUpload(tx, scopeClient, { kind: "logo", path: file("brand"), name: "logo.png", mime: "image/png", sizeBytes: 2048, width: 400, height: 200 }));
    expect(logo.ticked).toEqual(["upload_logo"]);
    expect(logo.upload).toMatchObject({ kind: "logo", name: "logo.png" });
    const clip = await as(client, (tx) => registerIntakeUpload(tx, scopeClient, { kind: "testimonial", path: file("testimonials", "mp4"), name: "Asha.mp4", mime: "video/mp4", sizeBytes: 4096 }));
    expect(clip.ticked).toEqual(["upload_testimonials"]);
    const second = await as(client, (tx) => registerIntakeUpload(tx, scopeClient, { kind: "logo", path: file("brand"), name: "logo-dark.png", mime: "image/png", sizeBytes: 2048 }));
    expect(second.ticked).toEqual([]);
    expect((await keys()).filter((k) => k?.startsWith("upload_")).sort()).toEqual(["upload_logo", "upload_testimonials"]);
    // Not outside the kind's folder or the account; not a kind we don't know.
    await expect(as(client, (tx) => registerIntakeUpload(tx, scopeClient, { kind: "photo", path: file("testimonials"), name: "me.png", mime: "image/png", sizeBytes: 10 }))).rejects.toThrow(/library/);
    await expect(as(client, (tx) => registerIntakeUpload(tx, scopeClient, { kind: "photo", path: `${subAccountId}/brand/${crypto.randomUUID()}.png`, name: "me.png", mime: "image/png", sizeBytes: 10 }))).rejects.toThrow(/library/);
    await expect(as(client, (tx) => registerIntakeUpload(tx, scopeClient, { kind: "photo", path: `${sub2}/brand/../other/x.png`, name: "me.png", mime: "image/png", sizeBytes: 10 }))).rejects.toThrow(/library/);
    await expect(as(outsider, (tx) => registerIntakeUpload(tx, { ...scopeClient, userId: outsider }, { kind: "photo", path: file("brand"), name: "x.png", mime: "image/png", sizeBytes: 10 }))).rejects.toThrow(UserFacingError);
    // Both sides list them; the client removes their own file, the steps stay ticked.
    expect((await as(owner, (tx) => listIntakeUploads(tx, sub2))).map((u) => u.name).sort()).toEqual(["Asha.mp4", "logo-dark.png", "logo.png"]);
    await as(client, (tx) => removeIntakeUpload(tx, sub2, logo.upload.id));
    expect((await as(client, (tx) => listIntakeUploads(tx, sub2))).map((u) => u.name).sort()).toEqual(["Asha.mp4", "logo-dark.png"]);
    await expect(as(client, (tx) => removeIntakeUpload(tx, sub2, logo.upload.id))).rejects.toThrow(UserFacingError);
    expect(await keys()).toContain("upload_logo");
  });
});

describe("intake for the team (database)", () => {
  let sub3: string;
  let scopeClient: { agencyId: string; subAccountId: string; userId: string };
  let scopeOwner: { agencyId: string; subAccountId: string; userId: string };
  beforeAll(async () => {
    sub3 = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Fit Mums" }));
    await t.admin.insert(subAccountMembers).values({ subAccountId: sub3, agencyId, userId: client, role: "user", modules: ["onboarding"] });
    scopeClient = { agencyId, subAccountId: sub3, userId: client };
    scopeOwner = { agencyId, subAccountId: sub3, userId: owner };
  });

  it("shows the team what's waiting, reveals logins only to owners and admins, and finishes the hand-offs", async () => {
    const ok = async () => undefined;
    await as(client, (tx) => saveIntakeSection(tx, scopeClient, "contact", { firstName: "Priya", lastName: "Rao", address: "1 Park St", city: "Kolkata", state: "West Bengal", pincode: "700016" }));
    await as(client, (tx) => saveIntakeSection(tx, scopeClient, "business", { gstin: "29ABCDE1234F1ZW", legalName: "Fit Mums LLP" }));
    await as(client, (tx) => applyIntakeTaxProfile(tx, scopeClient, { business: { gstin: "29ABCDE1234F1ZW", legalName: "Fit Mums LLP" }, contact: {} }));
    expect(await as(client, (tx) => connectIntakeGateway(tx, scopeClient, { keyId: "rzp_live_fitmums1", keySecret: "fit-mums-secret-1" }, ok))).toBe("sent");
    await as(client, (tx) => saveIntakeLogin(tx, scopeClient, "domain_login", "priya@fitmums.in"));

    const forOwner = await as(owner, (tx) => getIntakeOverview(tx, sub3));
    expect(forOwner).toMatchObject({ canViewSecrets: true, pending: { taxProfile: true, gatewayKey: true } });
    expect(forOwner.secretsSaved.map((s) => s.kind).sort()).toEqual(["domain_login", "gateway_key_secret"]);
    expect(JSON.stringify(forOwner)).not.toContain("fit-mums-secret-1");
    expect(JSON.stringify(forOwner)).not.toContain("priya@fitmums.in");
    // The client sees no reveal; reading a login is refused.
    expect((await as(client, (tx) => getIntakeOverview(tx, sub3))).canViewSecrets).toBe(false);
    await expect(as(client, (tx) => readIntakeSecret(tx, sub3, "domain_login"))).rejects.toThrow(/owners and admins/);
    expect(await as(owner, (tx) => readIntakeSecret(tx, sub3, "domain_login"))).toBe("priya@fitmums.in");
    await expect(as(owner, (tx) => readIntakeSecret(tx, sub3, "gateway_login"))).rejects.toThrow(/isn't saved/);

    // GST: the owner adds it to the business profile.
    await as(owner, (tx) => teamApplyIntakeTaxProfile(tx, scopeOwner));
    expect(await as(owner, (tx) => getTaxProfile(tx, sub3))).toMatchObject({ gstin: "29ABCDE1234F1ZW", legalName: "Fit Mums LLP" });
    // Razorpay: connects with the sealed secret, then the sealed copy goes.
    await expect(as(client, (tx) => teamConnectIntakeGateway(tx, scopeClient, ok))).rejects.toThrow(UserFacingError);
    expect(await as(owner, (tx) => teamConnectIntakeGateway(tx, scopeOwner, ok))).toBe("connected");
    expect((await as(owner, (tx) => listPaymentAccounts(tx, sub3))).map((p) => p.provider)).toEqual(["razorpay"]);
    const after = await as(owner, (tx) => getIntakeOverview(tx, sub3));
    expect(after.pending).toEqual({ taxProfile: false, gatewayKey: false });
    expect(after.secretsSaved.map((s) => s.kind)).toEqual(["domain_login"]);
  });

  it("lists the client's own people who can open the form for the team's sign-in link, and nobody else", async () => {
    const bookkeeper = await t.createUser("bookkeeper@example.com");
    const clientAdmin = await t.createUser("client-admin@example.com");
    await t.admin.insert(subAccountMembers).values([
      { subAccountId: sub3, agencyId, userId: bookkeeper, role: "user", modules: ["payments"] },
      { subAccountId: sub3, agencyId, userId: clientAdmin, role: "admin", modules: [] },
    ]);
    const list = await as(owner, (tx) => intakeLinkRecipients(tx, sub3));
    expect(list?.map((r) => r.email).sort()).toEqual(["client-admin@example.com", "client@example.com"]);
    // People who can't edit projects (the client themselves, outsiders) get nothing to send.
    expect(await as(client, (tx) => intakeLinkRecipients(tx, sub3))).toBeNull();
    expect(await as(outsider, (tx) => intakeLinkRecipients(tx, sub3))).toBeNull();
  });

  it("fills the CAM inputs from the intake without overwriting what the team wrote", async () => {
    await as(client, (tx) => saveIntakeSection(tx, scopeClient, "offer", { story: "Two kids, one gym.", credentials: "1,200 mums coached" }));
    const first = await as(owner, (tx) => applyIntakeToCamInputs(tx, scopeOwner, null));
    expect(first.filled).toEqual(["coachName", "originStory", "credentials"]);
    expect((await as(owner, (tx) => getCamInputs(tx, sub3, null))).inputs).toMatchObject({ coachName: "Priya Rao", originStory: "Two kids, one gym.", credentials: "1,200 mums coached" });
    // A second run keeps everything that's already there.
    await as(client, (tx) => saveIntakeSection(tx, scopeClient, "offer", { story: "A newer story." }));
    expect(await as(owner, (tx) => applyIntakeToCamInputs(tx, scopeOwner, null))).toEqual({ filled: [], kept: ["coachName", "originStory", "credentials"] });
    expect((await as(owner, (tx) => getCamInputs(tx, sub3, null))).inputs.originStory).toBe("Two kids, one gym.");
    // The client can't write the CAM inputs (Project Studio isn't theirs).
    await as(client, (tx) => saveIntakeSection(tx, scopeClient, "audience", { whoYouHelp: "New mums" }));
    await expect(as(client, (tx) => applyIntakeToCamInputs(tx, scopeClient, null))).rejects.toThrow(UserFacingError);
  });
});
