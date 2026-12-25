import { randomBytes } from "node:crypto";
import { agencyMailboxCheckers, agencyPhoneCheckers, subAccountMembers, withAnon, withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  checkEmailTypo,
  checkFormField,
  checkLeadEmail,
  EMAIL_TYPO_LABELS,
  checkLeadPhone,
  createAgency,
  createForm,
  createSubAccount,
  domainReceivesMail,
  FormValidationError,
  formMailboxChecker,
  formPhoneChecker,
  getForm,
  getLeadCheckAccounts,
  getMailboxChecker,
  getPhoneChecker,
  getPublicForm,
  isJunkNumber,
  listContacts,
  parseEmail,
  saveForm,
  leadCheckStatus,
  saveLeadCheckAccounts,
  saveMailboxChecker,
  savePhoneChecker,
  setPhoneOtpHook,
  submitForm,
  suggestEmail,
  suggestEmailDomain,
  testPhoneChecker,
  twilioLineTypeChecker,
  typoDistance,
  type ResolveMx,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

const mx: ResolveMx = async () => [{ exchange: "mx1.mail.example.net", priority: 10 }];
const noDomain: ResolveMx = async () => {
  throw Object.assign(new Error("not found"), { code: "ENOTFOUND" });
};

const SID = `AC${"0123456789abcdef".repeat(2)}`;
const TOKEN = "fedcba9876543210fedcba9876543210";
const DEFAULT_RULES = { blockNonFixedVoip: true, blockFixedVoip: false, blockLandline: false };
/** A Twilio Lookup v2 answer. */
const lookup = (type: string | null, more: Record<string, unknown> = {}) =>
  new Response(JSON.stringify({ valid: true, line_type_intelligence: { type, carrier_name: "Airtel", error_code: null }, ...more }), { status: 200 });

describe("Twilio Lookup line type check", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  const check = async (answer: () => Response | Promise<Response>, rules = DEFAULT_RULES) => {
    const fetched = vi.fn(async (_url: string, _init: RequestInit) => answer());
    vi.stubGlobal("fetch", fetched);
    return { verdict: await twilioLineTypeChecker(SID, TOKEN, rules)("+919811122233"), fetched };
  };
  const VOIP = { ok: false, error: "Please use a real mobile number, not a virtual or VoIP number." };
  const INVALID = { ok: false, error: "Please enter a valid mobile phone number." };

  it("accepts a valid mobile, asking Lookup v2 with Basic auth for the line type only", async () => {
    const { verdict, fetched } = await check(() => lookup("mobile"));
    expect(verdict).toEqual({ ok: true });
    expect(fetched).toHaveBeenCalledTimes(1);
    const [url, init] = fetched.mock.calls[0]!;
    expect(url).toBe("https://lookups.twilio.com/v2/PhoneNumbers/%2B919811122233?Fields=line_type_intelligence");
    expect(init.headers).toEqual({ authorization: `Basic ${Buffer.from(`${SID}:${TOKEN}`).toString("base64")}` });
  });

  it("rejects numbers Twilio says aren't valid, whatever else it answers", async () => {
    expect((await check(() => lookup(null, { valid: false, line_type_intelligence: null }))).verdict).toEqual(INVALID);
    expect((await check(() => lookup(null, { valid: false, line_type_intelligence: { type: null, error_code: 60600 } }))).verdict).toEqual(INVALID);
  });

  it("blocks by the rules: nonFixedVoip by default, fixedVoip and landline only when switched on", async () => {
    expect((await check(() => lookup("nonFixedVoip"))).verdict).toEqual(VOIP);
    expect((await check(() => lookup("nonFixedVoip"), { ...DEFAULT_RULES, blockNonFixedVoip: false })).verdict).toEqual({ ok: true });
    expect((await check(() => lookup("fixedVoip"))).verdict).toEqual({ ok: true });
    expect((await check(() => lookup("fixedVoip"), { ...DEFAULT_RULES, blockFixedVoip: true })).verdict).toEqual(VOIP);
    expect((await check(() => lookup("landline"))).verdict).toEqual({ ok: true });
    expect((await check(() => lookup("landline"), { ...DEFAULT_RULES, blockLandline: true })).verdict).toEqual(INVALID);
  });

  it("always blocks lines no person uses, and accepts the types it has no rule for", async () => {
    const off = { blockNonFixedVoip: false, blockFixedVoip: false, blockLandline: false };
    for (const type of ["tollFree", "premium", "pager", "voicemail"]) expect((await check(() => lookup(type), off)).verdict, type).toEqual(INVALID);
    for (const type of ["personal", "sharedCost", "uan", "unknown", null]) expect((await check(() => lookup(type))).verdict, String(type)).toEqual({ ok: true });
  });

  it("fails open, with a warning: HTTP errors, network errors, timeouts, broken answers and carrier errors (60601, Canada)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const failures: (() => Response | Promise<Response>)[] = [
      ...[401, 403, 404, 429, 500, 503].map((status) => () => new Response("{}", { status })),
      () => Promise.reject(new TypeError("fetch failed")),
      () => new Response("<html>", { status: 200 }),
      () => lookup(null, { line_type_intelligence: { type: null, carrier_name: null, error_code: 60601 } }),
    ];
    for (const [i, f] of failures.entries()) {
      expect((await check(f)).verdict, String(i)).toEqual({ ok: true });
      expect(warn, String(i)).toHaveBeenCalledTimes(i + 1);
    }
    // A request that never answers is cut off by the timeout.
    vi.stubGlobal("fetch", (_url: string, init: RequestInit) => new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason))));
    expect(await twilioLineTypeChecker(SID, TOKEN, DEFAULT_RULES, 20)("+919811122233")).toEqual({ ok: true });
    expect(warn).toHaveBeenCalledTimes(failures.length + 1);
    // The log never holds the account or the visitor's number.
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/9811122233|AC0123|fedcba/);
  });
});

describe("lead validation: the checks that run in the browser", () => {
  it("parses email addresses", () => {
    expect(parseEmail(" Ravi@Example.COM ")).toEqual({ ok: true, email: "ravi@example.com", domain: "example.com" });
    for (const bad of ["", "ravi", "ravi@", "@example.com", "ravi@example", "ra..vi@example.com", "ravi@exa_mple.com", "ravi@example.c", "ravi@-example.com"]) {
      expect(parseEmail(bad).ok, bad).toBe(false);
    }
  });

  it("spots junk numbers: all the same digit, or a run up or down", () => {
    for (const junk of ["9999999999", "1234567890", "9876543210", "0123456789", "7777777"]) expect(isJunkNumber(junk), junk).toBe(true);
    for (const real of ["9811122233", "9845012345", "12345", "7012345678"]) expect(isJunkNumber(real), real).toBe(false);
  });

  it("phones: valid for the country, a mobile in India, not junk", () => {
    expect(checkLeadPhone("98111 22233")).toMatchObject({ ok: true, e164: "+919811122233" });
    expect(checkLeadPhone("+91 98111 22233", "US")).toMatchObject({ ok: true, e164: "+919811122233" });
    expect(checkLeadPhone("040 2345 6789").ok).toBe(false); // an Indian landline
    expect(checkLeadPhone("12345").ok).toBe(false);
    expect(checkLeadPhone("99999 99999")).toEqual({ ok: false, error: expect.stringContaining("real number") });
    expect(checkLeadPhone("98765 43210")).toEqual({ ok: false, error: expect.stringContaining("real number") });
    expect(checkLeadPhone("(201) 555-0123", "US").ok).toBe(true);
  });
});

describe("lead validation: lookalike email domains (browser and server)", () => {
  it("suggests the provider a typo was meant to be", () => {
    const cases: [string, string | null][] = [
      ["arhaans@gmaio.com", "arhaans@gmail.com"], ["a@gmial.com", "a@gmail.com"], ["a@gmai.com", "a@gmail.com"], ["a@gnail.com", "a@gmail.com"],
      ["a@gmal.com", "a@gmail.com"], ["a@gamil.com", "a@gmail.com"], ["a@gmaill.com", "a@gmail.com"], ["a@yaho.com", "a@yahoo.com"],
      ["a@hotmial.com", "a@hotmail.com"], ["a@outlok.com", "a@outlook.com"], ["a@icoud.com", "a@icloud.com"], ["a@rediffmal.com", "a@rediffmail.com"],
      ["a@lve.com", "a@live.com"], ["a@hotmial.co.in", "a@hotmail.co.in"], ["a@yahoo.cm", "a@yahoo.com"],
      // The right name with a wrong ending.
      ["a@gmail.con", "a@gmail.com"], ["a@gmail.co", "a@gmail.com"], ["a@gmail.co.in", "a@gmail.com"], ["a@gmail.com.com", "a@gmail.com"], ["a@outlook.co", "a@outlook.com"],
      // Real addresses: never touched.
      ["a@gmail.com", null], ["a@yahoo.co.in", null], ["a@yahoo.co.id", null], ["a@yahoo.fr", null], ["a@outlook.de", null], ["a@hotmail.fr", null],
      ["a@live.co.uk", null], ["a@ymail.com", null], ["a@mail.com", null], ["a@email.com", null], ["a@gmx.com", null], ["a@love.com", null],
      ["a@cloud.com", null], ["a@zoho.com", null], ["a@asrmediapro.com", null], ["a@smile-clinic.in", null], ["not-an-email", null],
    ];
    for (const [email, expected] of cases) expect(suggestEmail(email), email).toBe(expected);
    expect(suggestEmailDomain("GMAIO.COM")).toBe("gmail.com");
  });

  it("keeps what the visitor typed before the @, and says how to fix it", () => {
    expect(suggestEmail("Arhaan.S+test@gmaio.com")).toBe("Arhaan.S+test@gmail.com");
    expect(checkEmailTypo("Arhaan@Gmaio.com")).toEqual({ ok: false, error: "Did you mean arhaan@gmail.com?", suggestion: "arhaan@gmail.com" });
    expect(checkEmailTypo("arhaan@gmail.com")).toEqual({ ok: true });
  });

  it("counts a swap of neighbouring letters as one edit", () => {
    expect(typoDistance("gmial", "gmail")).toBe(1);
    expect(typoDistance("gmaio", "gmail")).toBe(1);
    expect(typoDistance("hotmial", "hotmail")).toBe(1);
    expect(typoDistance("outlok", "outlook")).toBe(1);
    expect(typoDistance("gmx", "gmail")).toBe(3);
  });

  it("the blocklist covers the common misspellings the brief listed", () => {
    for (const label of ["gmaio", "gmial", "gmai", "gnail", "gmal", "yaho", "hotmial", "outlok"]) expect(EMAIL_TYPO_LABELS[label], label).toBeTruthy();
  });
});

describe("lead validation: email on the server", () => {
  it("accepts mainstream providers without a DNS lookup", async () => {
    const resolve = vi.fn(noDomain);
    for (const e of ["a@gmail.com", "b@googlemail.com", "c@yahoo.co.in", "d@hotmail.com", "e@outlook.com", "f@live.com", "g@icloud.com", "h@proton.me", "i@zoho.com", "j@rediffmail.com"]) {
      expect(await checkLeadEmail(e, { resolveMx: resolve }), e).toMatchObject({ ok: true });
    }
    expect(resolve).not.toHaveBeenCalled();
  });

  it("blocks throwaway domains from the maintained list", async () => {
    for (const e of ["x@mailinator.com", "x@guerrillamail.com", "x@10minutemail.com"]) {
      expect(await checkLeadEmail(e, { resolveMx: mx }), e).toEqual({ ok: false, error: expect.stringContaining("temporary") });
    }
  });

  it("business domains need mail servers: no domain, or a null MX, is rejected; DNS trouble lets it through", async () => {
    expect(await checkLeadEmail("ceo@smiledental-business.in", { resolveMx: mx })).toEqual({ ok: true, email: "ceo@smiledental-business.in" });
    expect(await checkLeadEmail("ceo@no-such-domain-xyz.in", { resolveMx: noDomain })).toEqual({ ok: false, error: expect.stringContaining("can't receive email") });
    expect(await checkLeadEmail("ceo@null-mx-domain.in", { resolveMx: async () => [{ exchange: ".", priority: 0 }] })).toMatchObject({ ok: false });
    const slow: ResolveMx = () => new Promise(() => {});
    expect(await domainReceivesMail("slow-dns-domain.in", slow, 20)).toBe(true);
    const servfail: ResolveMx = async () => {
      throw Object.assign(new Error("server failure"), { code: "ESERVFAIL" });
    };
    expect(await domainReceivesMail("servfail-domain.in", servfail)).toBe(true);
  });

  it("the agency's paid checker can reject a mailbox; if it fails, the lead still goes through", async () => {
    expect(await checkLeadEmail("gone@gmail.com", { mailbox: async () => "invalid" })).toEqual({ ok: false, error: expect.stringContaining("couldn't deliver") });
    expect(await checkLeadEmail("here@gmail.com", { mailbox: async () => "valid" })).toMatchObject({ ok: true });
    expect(await checkLeadEmail("here@gmail.com", { mailbox: async () => Promise.reject(new Error("out of credits")) })).toMatchObject({ ok: true });
  });
});

describe("lead validation on forms", () => {
  let t: TestDb;
  let owner: string;
  let staff: string;
  let agencyId: string;
  let subAccountId: string;
  let formId: string;
  const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
  const visitor = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);
  const denied = async (p: Promise<unknown>) => {
    const e = (await p.then(() => null, (error: unknown) => error)) as { message?: string; cause?: { message?: string } } | null;
    expect(e?.cause?.message ?? e?.message).toMatch(/permission denied/);
  };

  beforeAll(async () => {
    t = await createTestDb();
    owner = await t.createUser("owner@example.com");
    staff = await t.createUser("staff@example.com");
    agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
    subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
    await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId, userId: staff, role: "admin" }); // a client admin: no team.manage
    formId = await as(owner, (tx) => createForm(tx, { agencyId, subAccountId, userId: owner }, "Consultation"));
  });

  afterAll(async () => {
    setPhoneOtpHook(null);
    await t?.cleanup();
  });

  it("is on for new forms, and for Form-builder forms saved before the setting existed (only an explicit off turns it off)", async () => {
    const form = (await as(owner, (tx) => getForm(tx, subAccountId, formId)))!;
    expect(form.settings.validateLeads).toBe(true);
    expect(form.settings.verifyPhoneOtp).toBe(false);
    // Like the "Opt In Form" in production: settings saved by an older version, no validateLeads key at all.
    const old = await as(owner, (tx) => createForm(tx, { agencyId, subAccountId, userId: owner }, "Old form"));
    await t.admin.execute(sql`update public.forms set settings = settings - 'validateLeads' - 'notify' - 'saveAnswers' where id = ${old}`);
    expect((await visitor((tx) => getPublicForm(tx, old)))!.settings.validateLeads).toBe(true);
    expect((await as(owner, (tx) => getForm(tx, subAccountId, old)))!.settings.validateLeads).toBe(true);
    // ...so its submissions are checked: the typo domain, the throwaway domain and the junk number are refused.
    const err = await visitor((tx) => submitForm(tx, old, { f1: "Arhaan", f2: "arhaans@gmaio.com", f3: "98111 22233" }, {}, { resolveMx: mx })).catch((e) => e);
    expect(err.fieldErrors).toEqual({ f2: "Did you mean arhaans@gmail.com?" });
    const err2 = await visitor((tx) => submitForm(tx, old, { f1: "Arhaan", f2: "arhaans@mailinator.com", f3: "98111 22233" }, {}, { resolveMx: mx })).catch((e) => e);
    expect(err2.fieldErrors).toEqual({ f2: expect.stringContaining("temporary") });
    const err3 = await visitor((tx) => submitForm(tx, old, { f1: "Arhaan", f2: "arhaans@gmail.com", f3: "99999 99999" }, {}, { resolveMx: mx })).catch((e) => e);
    expect(err3.fieldErrors).toEqual({ f3: expect.stringContaining("real number") });
    // Switched off on purpose: stays off.
    await t.admin.execute(sql`update public.forms set settings = settings || '{"validateLeads": false}'::jsonb where id = ${old}`);
    expect((await visitor((tx) => getPublicForm(tx, old)))!.settings.validateLeads).toBe(false);
  });

  it("refuses lookalikes of the big providers even when the typo domain has mail servers, with the fix", async () => {
    // gmaio.com has a real MX: the old check let it through.
    expect(await checkLeadEmail("arhaans@gmaio.com", { resolveMx: mx })).toEqual({ ok: false, error: "Did you mean arhaans@gmail.com?" });
    expect(await checkLeadEmail("Neha@Hotmial.co.in", { resolveMx: mx })).toEqual({ ok: false, error: "Did you mean neha@hotmail.co.in?" });
    expect(await checkLeadEmail("neha@gmail.con", { resolveMx: mx })).toEqual({ ok: false, error: "Did you mean neha@gmail.com?" });
    expect(await checkLeadEmail("neha@gmail.com", { resolveMx: noDomain })).toEqual({ ok: true, email: "neha@gmail.com" });
    expect(await checkLeadEmail("neha@mail.com", { resolveMx: mx })).toEqual({ ok: true, email: "neha@mail.com" });
    // Submit (all fields checked at once), and the per-field check the browser calls on blur.
    const err = await visitor((tx) => submitForm(tx, formId, { f1: "Ravi", f2: "ravi@yaho.com", f3: "98111 22233" }, {}, { resolveMx: mx })).catch((e) => e);
    expect(err).toBeInstanceOf(FormValidationError);
    expect(err.fieldErrors).toEqual({ f2: "Did you mean ravi@yahoo.com?" });
    const form = (await visitor((tx) => getPublicForm(tx, formId)))!;
    expect(await checkFormField(form, "f2", "ravi@outlok.com", "IN", { resolveMx: mx })).toEqual({ ok: false, error: "Did you mean ravi@outlook.com?" });
    expect(await checkFormField(form, "f2", "ravi@outlook.com", "IN", { resolveMx: mx })).toEqual({ ok: true });
  });

  it("rejects bad emails and junk phones on submit, inline per field", async () => {
    const err = await visitor((tx) => submitForm(tx, formId, { f1: "Ravi", f2: "ravi@mailinator.com", f3: "99999 99999" }, {}, { resolveMx: mx })).catch((e) => e);
    expect(err).toBeInstanceOf(FormValidationError);
    expect(err.fieldErrors).toEqual({ f3: expect.stringContaining("real number") });
    const err2 = await visitor((tx) => submitForm(tx, formId, { f1: "Ravi", f2: "ravi@mailinator.com", f3: "98111 22233" }, {}, { resolveMx: mx })).catch((e) => e);
    expect(err2.fieldErrors).toEqual({ f2: expect.stringContaining("temporary") });
    const err3 = await visitor((tx) => submitForm(tx, formId, { f1: "Ravi", f2: "ravi@", f3: "98111 22233" }, {})).catch((e) => e);
    expect(err3.fieldErrors).toEqual({ f2: "Enter a valid email address, like name@example.com." });
    const err4 = await visitor((tx) => submitForm(tx, formId, { f1: "Ravi", f2: "ravi@nowhere-at-all.in", f3: "98111 22233" }, {}, { resolveMx: noDomain })).catch((e) => e);
    expect(err4.fieldErrors).toEqual({ f2: expect.stringContaining("can't receive email") });

    await visitor((tx) => submitForm(tx, formId, { f1: "Ravi", f2: "ravi@smile-clinic.in", f3: "98111 22233" }, {}, { resolveMx: mx }));
    const people = await as(owner, (tx) => listContacts(tx, subAccountId, {}));
    expect(people.rows ?? people).toEqual(expect.arrayContaining([expect.objectContaining({ email: "ravi@smile-clinic.in", phone: "+919811122233" })]));
  });

  it("with the toggle off, only the usual checks apply", async () => {
    const form = (await as(owner, (tx) => getForm(tx, subAccountId, formId)))!;
    await as(owner, (tx) => saveForm(tx, subAccountId, formId, { name: form.name, fields: form.fields, settings: { ...form.settings, validateLeads: false } }));
    await visitor((tx) => submitForm(tx, formId, { f1: "Test", f2: "test@mailinator.com", f3: "98765 43210" }, {}, { resolveMx: noDomain }));
    await as(owner, (tx) => saveForm(tx, subAccountId, formId, { name: form.name, fields: form.fields, settings: { ...form.settings, validateLeads: true } }));
  });

  it("checks one field as the visitor leaves it", async () => {
    const form = (await visitor((tx) => getPublicForm(tx, formId)))!;
    expect(await checkFormField(form, "f2", "neha@gmail.com", "IN")).toEqual({ ok: true });
    expect(await checkFormField(form, "f2", "neha@yopmail.com", "IN", { resolveMx: mx })).toMatchObject({ ok: false });
    expect(await checkFormField(form, "f2", "neha@", "IN")).toMatchObject({ ok: false });
    expect(await checkFormField(form, "f3", "1234567890", "IN")).toMatchObject({ ok: false });
    expect(await checkFormField(form, "f3", "98111 22233", "IN")).toEqual({ ok: true });
    expect(await checkFormField(form, "f1", "Neha", "IN")).toEqual({ ok: false, error: "Unknown field." });
  });

  it("asks for the WhatsApp/SMS code only when a hook is set and the form turns it on", async () => {
    const form = (await as(owner, (tx) => getForm(tx, subAccountId, formId)))!;
    await as(owner, (tx) => saveForm(tx, subAccountId, formId, { name: form.name, fields: form.fields, settings: { ...form.settings, verifyPhoneOtp: true } }));
    // No hook registered: nothing to check.
    await visitor((tx) => submitForm(tx, formId, { f1: "Om", f2: "om@gmail.com", f3: "98450 12345" }, {}));
    setPhoneOtpHook({ send: async () => {}, verify: async (_phone, code) => code === "4321" });
    const err = await visitor((tx) => submitForm(tx, formId, { f1: "Om", f2: "om@gmail.com", f3: "98450 12345", f3__otp: "1111" }, {})).catch((e) => e);
    expect(err.fieldErrors).toEqual({ f3: expect.stringContaining("code") });
    await visitor((tx) => submitForm(tx, formId, { f1: "Om", f2: "om@gmail.com", f3: "98450 12345", f3__otp: "4321" }, {}));
    setPhoneOtpHook(null);
    await as(owner, (tx) => saveForm(tx, subAccountId, formId, { name: form.name, fields: form.fields, settings: { ...form.settings, verifyPhoneOtp: false } }));
  });

  it("the agency's paid mailbox checker: owners save it, nobody reads the key, the submit endpoint uses it only when on", async () => {
    await expect(as(owner, (tx) => saveMailboxChecker(tx, agencyId, { provider: "zerobounce", enabled: true }))).rejects.toThrow("API key first");
    await expect(as(owner, (tx) => saveMailboxChecker(tx, agencyId, { provider: "zerobounce", apiKey: "short", enabled: true }))).rejects.toThrow("full API key");
    await expect(as(staff, (tx) => saveMailboxChecker(tx, agencyId, { provider: "zerobounce", apiKey: "zb-key-1234567890", enabled: true }))).rejects.toThrow();

    await as(owner, (tx) => saveMailboxChecker(tx, agencyId, { provider: "zerobounce", apiKey: "zb-key-1234567890", enabled: false }));
    expect(await as(owner, (tx) => getMailboxChecker(tx, agencyId))).toMatchObject({ provider: "zerobounce", keyHint: "7890", enabled: false });
    expect(await as(staff, (tx) => getMailboxChecker(tx, agencyId))).toBeNull();
    await denied(as(owner, (tx) => tx.select({ k: agencyMailboxCheckers.encryptedKey }).from(agencyMailboxCheckers)));
    const [stored] = await t.admin.select().from(agencyMailboxCheckers);
    expect(stored!.encryptedKey).toMatch(/^v1\./);
    expect(stored!.encryptedKey).not.toContain("zb-key");

    // Off: the submit endpoint gets nothing.
    expect(await withService(t.admin, (tx) => formMailboxChecker(tx, formId))).toBeNull();
    // Switch on without re-entering the key.
    await as(owner, (tx) => saveMailboxChecker(tx, agencyId, { provider: "neverbounce", enabled: true }));
    expect(await as(owner, (tx) => getMailboxChecker(tx, agencyId))).toMatchObject({ provider: "neverbounce", keyHint: "7890", enabled: true });
    // On for the agency, but not for this client yet.
    expect(await withService(t.admin, (tx) => formMailboxChecker(tx, formId))).toBeNull();
    await as(owner, (tx) => saveLeadCheckAccounts(tx, agencyId, { accounts: [{ id: subAccountId, email: true }] }));

    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      calls.push(url);
      return new Response(JSON.stringify({ status: "success", result: url.includes("gone%40") ? "invalid" : "valid" }), { status: 200 });
    });
    try {
      const mailbox = await withService(t.admin, (tx) => formMailboxChecker(tx, formId));
      expect(mailbox).not.toBeNull();
      const err = await visitor((tx) => submitForm(tx, formId, { f1: "Gone", f2: "gone@gmail.com", f3: "98450 12346" }, {}, { mailbox })).catch((e) => e);
      expect(err.fieldErrors).toEqual({ f2: expect.stringContaining("couldn't deliver") });
      await visitor((tx) => submitForm(tx, formId, { f1: "Here", f2: "here@gmail.com", f3: "98450 12346" }, {}, { mailbox }));
      expect(calls[0]).toContain("https://api.neverbounce.com/v4/single/check?key=zb-key-1234567890&email=gone%40gmail.com");
    } finally {
      vi.unstubAllGlobals();
    }
    // Visitors and signed-in people can't call the service lookup.
    await denied(visitor((tx) => tx.execute(sql`select * from app.form_mailbox_checker(${formId}::uuid)`)));
    await denied(as(owner, (tx) => tx.execute(sql`select * from app.form_mailbox_checker(${formId}::uuid)`)));
  });

  it("the agency's Twilio phone checker: owners save it, nobody reads the account, the submit endpoint uses it only when on", async () => {
    await expect(as(owner, (tx) => savePhoneChecker(tx, agencyId, { enabled: true }))).rejects.toThrow("Account SID and Auth Token first");
    await expect(as(owner, (tx) => savePhoneChecker(tx, agencyId, { accountSid: SID, enabled: true }))).rejects.toThrow("Account SID and Auth Token first");
    await expect(as(owner, (tx) => savePhoneChecker(tx, agencyId, { accountSid: "AC123", authToken: TOKEN, enabled: true }))).rejects.toThrow("full Account SID");
    await expect(as(owner, (tx) => savePhoneChecker(tx, agencyId, { accountSid: SID, authToken: "short", enabled: true }))).rejects.toThrow("full Auth Token");
    await expect(as(staff, (tx) => savePhoneChecker(tx, agencyId, { accountSid: SID, authToken: TOKEN, enabled: true }))).rejects.toThrow("permission");

    await as(owner, (tx) => savePhoneChecker(tx, agencyId, { accountSid: SID, authToken: TOKEN, enabled: false }));
    const shown = await as(owner, (tx) => getPhoneChecker(tx, agencyId));
    expect(shown).toEqual({ provider: "twilio", sidHint: "cdef", tokenHint: "3210", enabled: false, ...DEFAULT_RULES, updatedAt: expect.any(Date) });
    expect(await as(staff, (tx) => getPhoneChecker(tx, agencyId))).toBeNull();
    await denied(as(owner, (tx) => tx.select({ k: agencyPhoneCheckers.encryptedSid }).from(agencyPhoneCheckers)));
    await denied(as(owner, (tx) => tx.select({ k: agencyPhoneCheckers.encryptedToken }).from(agencyPhoneCheckers)));
    const [stored] = await t.admin.select().from(agencyPhoneCheckers);
    expect([stored!.encryptedSid, stored!.encryptedToken]).toEqual([expect.stringMatching(/^v1\./), expect.stringMatching(/^v1\./)]);

    const service = <T,>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
    const test = (who: string, number: string) => testPhoneChecker((fn) => as(who, fn), service, agencyId, number);
    // Off: the submit endpoint gets nothing.
    expect(await service((tx) => formPhoneChecker(tx, formId))).toBeNull();

    const calls: { url: string; auth: string }[] = [];
    let answer = () => lookup("nonFixedVoip");
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, auth: Buffer.from(String((init.headers as Record<string, string>).authorization).slice(6), "base64").toString() });
      return answer();
    });
    try {
      // "Test a number" works before it's switched on, for people who can see the setting only.
      expect(await test(owner, "98111 22233")).toEqual({ e164: "+919811122233", valid: true, lineType: "nonFixedVoip", carrier: "Airtel", errorCode: null, accepted: false, reason: expect.stringContaining("VoIP") });
      expect(calls).toEqual([{ url: expect.stringContaining("%2B919811122233"), auth: `${SID}:${TOKEN}` }]);
      await expect(test(staff, "98111 22233")).rejects.toThrow("Save your Twilio");
      await expect(test(owner, "99999 99999")).rejects.toThrow("Twilio wasn't asked");
      expect(calls).toHaveLength(1);
      answer = () => new Response("{}", { status: 401 });
      await expect(test(owner, "98111 22233")).rejects.toThrow("Twilio refused");
      calls.length = 0;
      answer = () => lookup("nonFixedVoip");

      // Switched on without pasting the account again; a new token alone keeps the SID.
      await as(owner, (tx) => savePhoneChecker(tx, agencyId, { authToken: `${TOKEN}9999`, enabled: true, blockLandline: true }));
      expect(await as(owner, (tx) => getPhoneChecker(tx, agencyId))).toMatchObject({ sidHint: "cdef", tokenHint: "9999", enabled: true, blockNonFixedVoip: true, blockLandline: true });
      expect(await service((tx) => formPhoneChecker(tx, formId))).toBeNull(); // not chosen for this client yet
      await as(owner, (tx) => saveLeadCheckAccounts(tx, agencyId, { accounts: [{ id: subAccountId, phone: true }] }));
      const phone = await service((tx) => formPhoneChecker(tx, formId));
      const submit = (values: Record<string, string>) => visitor((tx) => submitForm(tx, formId, { f1: "Asha", f2: "asha@gmail.com", ...values }, {}, { phone, resolveMx: mx })).catch((e) => e);
      // Malformed and junk numbers, and submissions that fail another check, never cost a lookup.
      expect((await submit({ f3: "12345" })).fieldErrors).toHaveProperty("f3");
      expect((await submit({ f3: "99999 99999" })).fieldErrors).toEqual({ f3: expect.stringContaining("real number") });
      expect((await submit({ f2: "asha@mailinator.com", f3: "98450 12347" })).fieldErrors).toEqual({ f2: expect.stringContaining("temporary") });
      expect(calls).toEqual([]);
      const err = await submit({ f3: "98450 12347" });
      expect(err).toBeInstanceOf(FormValidationError);
      expect(err.fieldErrors).toEqual({ f3: "Please use a real mobile number, not a virtual or VoIP number." });
      expect(calls).toEqual([{ url: expect.stringContaining("%2B919845012347"), auth: `${SID}:${TOKEN}9999` }]);
      answer = () => lookup("mobile");
      expect(await submit({ f3: "98450 12347" })).toMatchObject({ disqualified: false });
      expect(calls).toHaveLength(2);
      // A form with lead validation off isn't checked.
      const form = (await as(owner, (tx) => getForm(tx, subAccountId, formId)))!;
      await as(owner, (tx) => saveForm(tx, subAccountId, formId, { name: form.name, fields: form.fields, settings: { ...form.settings, validateLeads: false } }));
      expect(await submit({ f3: "98450 12348" })).toMatchObject({ disqualified: false });
      expect(calls).toHaveLength(2);
      await as(owner, (tx) => saveForm(tx, subAccountId, formId, { name: form.name, fields: form.fields, settings: { ...form.settings, validateLeads: true } }));
    } finally {
      vi.unstubAllGlobals();
    }
    // Visitors and signed-in people can't call the service lookups.
    for (const q of [sql`select * from app.form_phone_checker(${formId}::uuid)`, sql`select * from app.agency_phone_checker(${agencyId}::uuid)`]) {
      await denied(visitor((tx) => tx.execute(q)));
      await denied(as(owner, (tx) => tx.execute(q)));
    }
  });

  it("paid checks run only in the subaccounts the agency chose; the free checks run in every one", async () => {
    await as(owner, (tx) => saveMailboxChecker(tx, agencyId, { provider: "neverbounce", apiKey: "nb-key-1234567890", enabled: true }));
    await as(owner, (tx) => savePhoneChecker(tx, agencyId, { accountSid: SID, authToken: TOKEN, enabled: true }));
    const other = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Glow Spa" }));
    const own = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "ASR workspace" }));
    await t.admin.execute(sql`update public.sub_accounts set kind = 'internal' where id = ${own}`);
    await as(owner, (tx) => saveLeadCheckAccounts(tx, agencyId, { accounts: [{ id: subAccountId, email: true, phone: false }] }));
    const otherForm = await as(owner, (tx) => createForm(tx, { agencyId, subAccountId: other, userId: owner }, "Spa"));
    const ownForm = await as(owner, (tx) => createForm(tx, { agencyId, subAccountId: own, userId: owner }, "Own"));

    const list = await as(owner, (tx) => getLeadCheckAccounts(tx, agencyId));
    expect(list).toEqual({
      email: { enabled: true, scope: "selected" },
      phone: { enabled: true, scope: "selected" },
      accounts: [
        { id: own, name: "ASR workspace", kind: "internal", email: true, phone: true },
        { id: other, name: "Glow Spa", kind: "client", email: false, phone: false },
        { id: subAccountId, name: "Smile Dental", kind: "client", email: true, phone: false },
      ],
    });
    // A client's admin sees no settings and can't change them, only what their own forms use.
    expect(await as(staff, (tx) => getLeadCheckAccounts(tx, agencyId))).toMatchObject({ email: null, phone: null });
    await expect(as(staff, (tx) => saveLeadCheckAccounts(tx, agencyId, { accounts: [{ id: subAccountId, phone: true }] }))).rejects.toThrow("permission");
    expect(await as(staff, (tx) => leadCheckStatus(tx, subAccountId))).toEqual({ email: "on", phone: "account_off", canManage: false });
    expect(await as(staff, (tx) => leadCheckStatus(tx, other))).toBeNull();

    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      asked.push(new URL(url).hostname);
      return url.includes("neverbounce") ? new Response(JSON.stringify({ status: "success", result: "valid" })) : lookup("mobile");
    });
    const service = <T,>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
    /** Submits as the endpoint does; returns the paid services asked. */
    const submit = async (id: string, email: string, phone: string) => {
      asked.length = 0;
      const paid = { mailbox: await service((tx) => formMailboxChecker(tx, id)), phone: await service((tx) => formPhoneChecker(tx, id)) };
      const result = await visitor((tx) => submitForm(tx, id, { f1: "Asha", f2: email, f3: phone }, {}, { ...paid, resolveMx: mx })).catch((e) => e);
      return { asked: [...asked], errors: result.fieldErrors ?? null };
    };
    try {
      expect(await submit(ownForm, "asha@gmail.com", "98450 22345")).toEqual({ asked: ["api.neverbounce.com", "lookups.twilio.com"], errors: null });
      expect(await submit(formId, "asha@gmail.com", "98450 22345")).toEqual({ asked: ["api.neverbounce.com"], errors: null });
      expect(await submit(otherForm, "asha@gmail.com", "98450 22345")).toEqual({ asked: [], errors: null });
      // Off for this subaccount: throwaway addresses and junk numbers are still refused.
      const bad = await submit(otherForm, "asha@mailinator.com", "98450 22345");
      expect(bad).toEqual({ asked: [], errors: { f2: expect.stringContaining("temporary") } });
      expect((await submit(otherForm, "asha@gmail.com", "99999 99999")).errors).toEqual({ f3: expect.stringContaining("real number") });
      // "All subaccounts" covers it without touching its own switch.
      await as(owner, (tx) => saveLeadCheckAccounts(tx, agencyId, { phoneScope: "all" }));
      expect((await submit(otherForm, "asha@gmail.com", "98450 22345")).asked).toEqual(["lookups.twilio.com"]);
      expect((await as(owner, (tx) => getLeadCheckAccounts(tx, agencyId))).accounts.find((a) => a.id === other)).toMatchObject({ phone: false });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
