import { withAnon, withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { leadChecksOff } from "./lead-checks-off";
import {
  connectEmailChannel,
  createAgency,
  createForm,
  createSubAccount,
  formConfirmationEmail,
  getForm,
  getPublicForm,
  newField,
  runFormConfirmations,
  saveForm,
  submitForm,
  type TransportFactory,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let formId: string;
const mails: { to?: unknown; subject?: unknown; text?: unknown }[] = [];
const transport: TransportFactory = () => ({ verify: async () => {}, sendMail: async (m) => (mails.push(m), { messageId: `<c${mails.length}@test>` }) });
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const visitor = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const fields = [
  { ...newField("first_name", "name"), required: true },
  { ...newField("email", "email"), required: true },
  { ...newField("radio", "goal"), label: "Your goal", options: ["Lose weight", "Get stronger", "Spam"], required: true },
];

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Fit Gym" }));
  await as((tx) => connectEmailChannel(tx, { agencyId, subAccountId, userId: owner }, { address: "hi@fitgym.in", displayName: null, host: "smtp.test", port: 465, user: "u", password: "p" }, transport));
  formId = await as((tx) => createForm(tx, { agencyId, subAccountId, userId: owner }, "Free trial"));
  await leadChecksOff(t.admin);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("form confirmation email", () => {
  it("fills merge tags and the answers", () => {
    const e = formConfirmationEmail({
      form_name: "Free trial",
      account_name: "Fit Gym",
      email: "asha@example.com",
      first_name: "Asha",
      last_name: null,
      answers: [{ label: "Your goal", value: "Get stronger" }],
      subject: "Thanks {{contact.first_name | there}}!",
      body: "Hi {{contact.first_name}},\n\nYou asked about {{form.name}}:\n{{form.answers}}\n\n\n\n{{location.name}}",
    });
    expect(e.subject).toBe("Thanks Asha!");
    expect(e.text).toBe("Hi Asha,\n\nYou asked about Free trial:\nYour goal: Get stronger\n\nFit Gym");
  });

  it("needs a subject, a message and an email question to switch on; visitors don't see it", async () => {
    const form = (await as((tx) => getForm(tx, subAccountId, formId)))!;
    const settings = { ...form.settings, disqualify: { ...form.settings.disqualify, rules: [{ fieldId: "goal", equals: "Spam" }] } };
    await expect(as((tx) => saveForm(tx, subAccountId, formId, { name: "Free trial", fields, settings: { ...settings, confirmation: { enabled: true, subject: "", body: "x" } } }))).rejects.toThrow(/subject/);
    await expect(
      as((tx) => saveForm(tx, subAccountId, formId, { name: "Free trial", fields: fields.filter((f) => f.kind !== "email"), settings: { ...settings, confirmation: { enabled: true, subject: "s", body: "b" } } })),
    ).rejects.toThrow(/email question/);
    await as((tx) =>
      saveForm(tx, subAccountId, formId, {
        name: "Free trial",
        fields,
        settings: { ...settings, confirmation: { enabled: true, subject: "You're in, {{contact.first_name}}", body: "Hi {{contact.first_name}},\n\n{{form.answers}}\n\nSee you soon,\n{{location.name}}" } },
      }),
    );
    expect((await visitor((tx) => getPublicForm(tx, formId)))!.settings.confirmation).toEqual({ enabled: false, subject: "", body: "" });
  });

  it("each new response gets one email from the account's own address; not disqualified ones, not twice within the hour", async () => {
    await visitor((tx) => submitForm(tx, formId, { name: "Asha", email: "asha@example.com", goal: "Get stronger" }, {}));
    await visitor((tx) => submitForm(tx, formId, { name: "Asha", email: "asha@example.com", goal: "Lose weight" }, {}));
    await visitor((tx) => submitForm(tx, formId, { name: "Bot", email: "bot@example.com", goal: "Spam" }, {}));
    expect(await runFormConfirmations(run, { deps: { transport } })).toEqual({ responses: 1, sent: 1 });
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ to: "asha@example.com", subject: "You're in, Asha" });
    expect(String(mails[0]!.text)).toContain("Your goal: Get stronger");
    // It's in the contact's conversation, counted as email usage.
    const [msg] = await t.admin.execute<{ status: string; n: number }>(sql`select m.status, (select count(*)::int from usage_events u where u.metadata->>'message_id' = m.id::text) as n from messages m where m.subject = 'You''re in, Asha'`);
    expect(msg).toMatchObject({ status: "sent", n: 1 });
    // Nothing left; a response an hour later would be sent again.
    expect(await runFormConfirmations(run, { deps: { transport } })).toEqual({ responses: 0, sent: 0 });
    // Off: nothing claimed.
    const form = (await as((tx) => getForm(tx, subAccountId, formId)))!;
    await as((tx) => saveForm(tx, subAccountId, formId, { name: "Free trial", fields, settings: { ...form.settings, confirmation: { ...form.settings.confirmation, enabled: false } } }));
    await visitor((tx) => submitForm(tx, formId, { name: "Ravi", email: "ravi@example.com", goal: "Get stronger" }, {}));
    expect(await runFormConfirmations(run, { deps: { transport } })).toEqual({ responses: 0, sent: 0 });
    // People can't call the runner's function.
    await expect(as((tx) => tx.execute(sql`select * from app.form_confirmations_due(5)`))).rejects.toThrow();
  });
});
