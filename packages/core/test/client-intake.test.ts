import { randomBytes } from "node:crypto";
import { clientIntakeSecrets, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createSubAccount,
  fieldShown,
  getClientIntake,
  INTAKE_SECTIONS,
  intakeProgress,
  parseIntakeSection,
  readIntakeSecrets,
  saveIntakeSection,
  saveIntakeSecret,
  sectionShown,
  submitIntake,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

describe("intake form (pure)", () => {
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
    expect(empty.percent).toBeGreaterThan(0); // the choices with defaults (domain access, gateway, paid programme)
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
    expect(intakeProgress(all).percent).toBe(100);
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
