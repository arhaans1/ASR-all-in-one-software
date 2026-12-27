import { withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  checkPortalCode,
  connectEmailChannel,
  createAgency,
  createSubAccount,
  issuePortalCode,
  portalLoginCode,
  portalLoginEmail,
  portalLoginPhone,
  savePortalSettings,
  sendStudentCode,
  type MailMessage,
  type TransportFactory,
} from "../src";

// Signing in to the member portal with a 6-digit code (docs/COURSES.md "Signing in"): from asking to the member it signs
// in, and the email. The limits, expiry and rights are in packages/db/test/portal-login-otp.test.ts.
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let priya: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const mails: MailMessage[] = [];
let sends = 0;
const transport: TransportFactory = () => ({ verify: async () => {}, sendMail: async (m) => (mails.push(m), { messageId: `<m${++sends}>` }) });
const scope = () => ({ subAccountId, portalId: subAccountId });
const origin = "https://app.test";

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "Platform Agency", slug: "agency" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
  await as((tx) => connectEmailChannel(tx, { agencyId, subAccountId, userId: owner }, { address: "hi@lc.in", displayName: null, host: "smtp.test", port: 465, user: "u", password: "p" }, transport));
  await as((tx) => savePortalSettings(tx, { agencyId, subAccountId, userId: owner }, { portalName: "Glow Academy", logoUrl: "https://cdn.test/glow-logo.png", brandColor: "#0f766e" }));
  const contact = async (email: string, name: string) =>
    (await t.admin.execute<{ id: string }>(sql`insert into contacts (agency_id, sub_account_id, email, first_name) values (${agencyId}, ${subAccountId}, ${email}, ${name}) returning id`))[0]!.id;
  priya = await contact("priya@example.com", "Priya");
  await contact("lead@example.com", "Lee");
  const [course] = await t.admin.execute<{ id: string }>(sql`insert into courses (agency_id, sub_account_id, title, status) values (${agencyId}, ${subAccountId}, 'Glow', 'published') returning id`);
  await t.admin.execute(sql`insert into course_enrollments (agency_id, sub_account_id, course_id, contact_id) values (${agencyId}, ${subAccountId}, ${course!.id}, ${priya})`);
}, 120_000);
afterAll(async () => {
  await t?.cleanup();
});
beforeEach(() => {
  mails.length = 0;
});

describe("portal sign-in codes", () => {
  it("a member's code signs in that member, and a wrong try is counted", async () => {
    const r = await server((tx) => issuePortalCode(tx, scope(), { email: "priya@example.com", ip: "1.2.3.4" }, { generate: () => "048213" }));
    expect(r).toEqual({ status: "sent", waitSeconds: 0, code: "048213" });
    expect(await server((tx) => checkPortalCode(tx, scope(), { email: "priya@example.com", code: "000000" }))).toEqual({ status: "wrong", contactId: null, attemptsLeft: 4 });
    expect(await server((tx) => checkPortalCode(tx, scope(), { email: "priya@example.com", code: "111111" }))).toMatchObject({ status: "wrong", attemptsLeft: 3 });
    expect(await server((tx) => checkPortalCode(tx, scope(), { email: "priya@example.com", code: "048213" }))).toEqual({ status: "ok", contactId: priya, attemptsLeft: 0 });
    expect(await server((tx) => checkPortalCode(tx, scope(), { email: "priya@example.com", code: "048213" }))).toMatchObject({ status: "invalid" });
  });

  it("gives no code to send for anyone else, with the same status", async () => {
    expect(await server((tx) => issuePortalCode(tx, scope(), { email: "lead@example.com" }))).toEqual({ status: "sent", waitSeconds: 0, code: null });
    expect(await server((tx) => issuePortalCode(tx, scope(), { email: "stranger@example.com" }))).toEqual({ status: "sent", waitSeconds: 0, code: null });
  });

  it("reads what was typed", () => {
    expect(portalLoginEmail(" Priya@Example.com ")).toBe("priya@example.com");
    expect(() => portalLoginEmail("priya")).toThrow("Enter a valid email address.");
    expect(portalLoginCode("048 213")).toBe("048213");
    expect(() => portalLoginCode("4821")).toThrow("Enter the 6-digit code.");
  });
});

describe("portal sign-in codes on WhatsApp", () => {
  const CHANNEL = "4a4f7a3e-0000-4000-8000-000000000001";
  const on = { ...process.env, OTP_WHATSAPP_CHANNEL_ID: CHANNEL };

  it("reads the number as /login does (India unless another country is picked), and only while WhatsApp sign-in is on", () => {
    for (const v of ["98765 43210", "098765-43210", "+91 98765 43210", "919876543210"]) expect(portalLoginPhone(v, "IN", on)).toBe("+919876543210");
    expect(portalLoginPhone("98765 43210", undefined, on)).toBe("+919876543210");
    expect(portalLoginPhone("9123 4567", "SG", on)).toBe("+6591234567");
    expect(portalLoginPhone("+6591234567", "IN", on)).toBe("+6591234567");
    expect(() => portalLoginPhone("12345", "IN", on)).toThrow("10-digit");
    expect(() => portalLoginPhone("", "IN", on)).toThrow("Enter your phone number.");
    expect(() => portalLoginPhone("98765 43210", "IN", {})).toThrow("Signing in with WhatsApp isn't available.");
  });

  it("signs in the member with that number, and gives no code to send for anyone else", async () => {
    await as((tx) => tx.execute(sql`update contacts set phone = '98765 43210' where id = ${priya}`));
    const phone = "+919876543210";
    const ask = (p: string) => server((tx) => issuePortalCode(tx, scope(), { phone: p, ip: "1.2.3.4" }, { generate: () => "048213" }));
    expect(await ask(phone)).toEqual({ status: "sent", waitSeconds: 0, code: "048213" });
    expect(await ask("+919876500000")).toEqual({ status: "sent", waitSeconds: 0, code: null });
    expect(await ask(phone)).toMatchObject({ status: "cooldown", code: null });
    const enter = (code: string) => server((tx) => checkPortalCode(tx, scope(), { phone, code }));
    expect(await enter("000000")).toEqual({ status: "wrong", contactId: null, attemptsLeft: 4 });
    expect(await enter("048213")).toEqual({ status: "ok", contactId: priya, attemptsLeft: 0 });
    expect(await enter("048213")).toMatchObject({ status: "invalid" });
  });
});

describe("the code email", () => {
  const stored = async (email: string) =>
    (await t.admin.execute<{ subject: string; body: string }>(sql`
      select m.subject, m.body from messages m join conversations v on v.id = m.conversation_id join contacts c on c.id = v.contact_id
      where c.email = ${email} order by m.created_at desc limit 1`))[0];

  it("shows the code with the portal's own look, from the business's email, and the inbox copy hides it", async () => {
    expect(await server((tx) => sendStudentCode(tx, scope(), { email: "priya@example.com", code: "048213", origin }, { transport }))).toBe("sent");
    expect(mails).toHaveLength(1);
    const m = mails[0]!;
    expect(m).toMatchObject({ to: "priya@example.com", from: "hi@lc.in", subject: "Your Glow Academy sign-in code: 048213" });
    expect(String(m.text)).toContain("048213");
    const html = String(m.html);
    expect(html).toMatch(/font-size:28px[^>]*>048213</);
    expect(html).toContain("https://cdn.test/glow-logo.png");
    expect(html.toLowerCase()).toContain("#0f766e");
    expect(html).toContain("expires in 10 minutes");
    expect(`${m.subject} ${m.text} ${html}`).not.toMatch(/ASR|Platform Agency|access\//);
    const kept = await stored("priya@example.com");
    expect(kept!.subject).toBe("Your Glow Academy sign-in code");
    expect(kept!.body).toContain("[sign-in code, only in the email]");
    expect(JSON.stringify(kept)).not.toContain("048213");
  });

  it("tells a contact without access so (no code), and sends strangers nothing", async () => {
    expect(await server((tx) => sendStudentCode(tx, scope(), { email: "lead@example.com", code: null, origin }, { transport }))).toBe("no_access");
    expect(mails.map((m) => m.subject)).toEqual(["You don't have access to Glow Academy yet"]);
    expect(await server((tx) => sendStudentCode(tx, scope(), { email: "stranger@example.com", code: null, origin }, { transport }))).toBe("no_access");
    expect(mails).toHaveLength(1);
  });
});
