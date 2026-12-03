import { withAnon, withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { leadChecksOff } from "./lead-checks-off";
import {
  answerText,
  createAgency,
  createForm,
  createSubAccount,
  encodeSignature,
  formNotificationEmail,
  FormValidationError,
  getForm,
  listContacts,
  listNotes,
  listSubmissions,
  newField,
  saveForm,
  setFormStatus,
  SIGNATURE_MAX_LENGTH,
  signaturePath,
  submitForm,
} from "../src";

const wave = (n: number, y0 = 100) => Array.from({ length: n }, (_, i) => ({ x: (i * 600) / n, y: y0 + Math.sin(i / 3) * 60 }));

describe("signature values", () => {
  it("encodes strokes as a path and reads it back", () => {
    const v = encodeSignature([[{ x: 10, y: 20 }, { x: 40, y: 60 }, { x: 80, y: 30 }], [{ x: 300.4, y: 150.6 }]])!;
    expect(v).toBe("signature:v1:M10,20L40,60L80,30M300,151L300,151");
    expect(signaturePath(v)).toBe("M10,20L40,60L80,30M300,151L300,151");
  });
  it("clamps to the box, drops near points and thins long drawings to fit", () => {
    expect(encodeSignature([[{ x: -5, y: 999 }, { x: 0.5, y: 199.6 }, { x: 900, y: 0 }]])).toBe("signature:v1:M0,200L600,0");
    const long = encodeSignature(Array.from({ length: 12 }, (_, i) => wave(400, 30 + i * 12)))!;
    expect(long.length).toBeLessThanOrEqual(SIGNATURE_MAX_LENGTH);
    expect(signaturePath(long)).not.toBeNull();
    expect(encodeSignature([])).toBeNull();
  });
  it("refuses anything that isn't a plain path inside the box", () => {
    expect(signaturePath("signature:v1:M1,1L2,2")).toBeNull(); // a tap, not a signature
    expect(signaturePath("signature:v1:M1,1L2,2L700,3")).toBeNull();
    expect(signaturePath('signature:v1:M1,1L2,2L3,3"/><script>')).toBeNull();
    expect(signaturePath("M1,1L2,2L3,3")).toBeNull();
    expect(answerText("signature:v1:M1,1L2,2L3,3")).toBe("Signed (drawn signature)");
    expect(answerText("Yes")).toBe("Yes");
  });
});

let t: TestDb;
let owner: string;
let subAccountId: string;
let formId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const visitor = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  const agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  formId = await as(owner, (tx) => createForm(tx, { agencyId, subAccountId, userId: owner }, "Consent form"));
  const form = (await as(owner, (tx) => getForm(tx, subAccountId, formId)))!;
  const fields = [
    { ...newField("first_name", "name"), required: true },
    { ...newField("email", "email"), required: true },
    { ...newField("signature", "sig"), label: "Your signature", required: true },
  ];
  await as(owner, (tx) => saveForm(tx, subAccountId, formId, { name: "Consent form", fields, settings: { ...form.settings, saveAnswers: true } }));
  await as(owner, (tx) => setFormStatus(tx, subAccountId, formId, "active"));
  await leadChecksOff(t.admin);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("signature field on a form", () => {
  it("requires a real drawing", async () => {
    const empty = await visitor((tx) => submitForm(tx, formId, { name: "Asha", email: "asha@example.com", sig: "" }, {})).catch((e) => e);
    expect(empty).toBeInstanceOf(FormValidationError);
    expect(empty.fieldErrors.sig).toBe("This field is required.");
    const junk = await visitor((tx) => submitForm(tx, formId, { name: "Asha", email: "asha@example.com", sig: "hello" }, {})).catch((e) => e);
    expect(junk.fieldErrors.sig).toContain("Please sign");
  });

  it("keeps the drawing on the response; the note and the team email just say it was signed", async () => {
    const sig = encodeSignature([wave(200)])!;
    await visitor((tx) => submitForm(tx, formId, { name: "Asha", email: "asha@example.com", sig }, {}));
    const [sub] = await as(owner, (tx) => listSubmissions(tx, subAccountId, formId));
    expect(sub!.answers.find((a) => a.label === "Your signature")?.value).toBe(sig);
    const contact = (await as(owner, (tx) => listContacts(tx, subAccountId, { q: "asha" }))).rows[0]!;
    const notes = await as(owner, (tx) => listNotes(tx, subAccountId, contact.id));
    expect(notes[0]!.body).toContain("Your signature: Signed (drawn signature, see the response)");
    expect(notes[0]!.body).not.toContain("signature:v1:");
    // "Save answers on the contact" leaves signatures out (no custom field is made for them).
    expect(Object.values(contact.customFields ?? {}).some((v) => String(v).startsWith("signature:"))).toBe(false);
    const email = formNotificationEmail({ form_name: "Consent form", account_name: "Smile Dental", answers: sub!.answers, disqualified: false, sub_account_id: subAccountId, contact_id: contact.id, form_id: formId }, null);
    expect(email.text).toContain("Your signature: Signed (drawn signature)");
    expect(email.text).not.toContain("signature:v1:");
  });
});
