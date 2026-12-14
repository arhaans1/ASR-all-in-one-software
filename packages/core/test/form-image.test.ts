import { withAnon, withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { leadChecksOff } from "./lead-checks-off";
import {
  buildFormFields,
  createAgency,
  createForm,
  createSubAccount,
  formInputNames,
  formSteps,
  getForm,
  getPublicForm,
  listSubmissions,
  newField,
  saveForm,
  submitForm,
} from "../src";

// Forms' "Image" element (docs/FORMS.md "Images"): a picture between questions. It holds no answer, so it never
// shows up in responses, custom-designed forms' input names or the required checks.
let t: TestDb;
let owner: string;
let subAccountId: string;
let formId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const visitor = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);
const PIC = "https://cdn.example.com/team.webp";

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  const agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
  formId = await as((tx) => createForm(tx, { agencyId, subAccountId, userId: owner }, "Enquiry"));
  await leadChecksOff(t.admin);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("form images", () => {
  it("stays with the next question on its own screen, and holds no answer", () => {
    const fields = [
      { ...newField("image", "pic"), imageUrl: PIC, label: "Our team" },
      { ...newField("email", "e") },
      newField("page_break", "b"),
      { ...newField("image", "pic2"), imageUrl: PIC },
    ];
    expect(formSteps(fields, {}, "one_per_screen").map((s) => s.fields.map((f) => f.id))).toEqual([["pic", "e"], ["pic2"]]);
    expect(formSteps(fields, {}).map((s) => s.fields.map((f) => f.id))).toEqual([["pic", "e"], ["pic2"]]);
    expect(formInputNames(fields).map((n) => n.id)).toEqual(["e"]);
  });

  it("needs an https address when built from a spec", () => {
    const [pic] = buildFormFields([{ kind: "image", imageUrl: PIC, label: "Our team", required: true }], []);
    expect(pic).toMatchObject({ kind: "image", imageUrl: PIC, label: "Our team", required: false });
    expect(() => buildFormFields([{ kind: "image" }], [])).toThrow(/imageUrl/);
    expect(() => buildFormFields([{ kind: "image", imageUrl: "http://cdn.example.com/a.png" }], [])).toThrow();
    expect(() => buildFormFields([{ kind: "image", imageUrl: 'https://x.com/a.png" onerror="alert(1)' }], [])).toThrow();
  });

  it("is saved with its address, shown on the public form and left out of responses", async () => {
    const form = (await as((tx) => getForm(tx, subAccountId, formId)))!;
    const email = { ...newField("email", "email"), required: true };
    await expect(as((tx) => saveForm(tx, subAccountId, formId, { name: "Enquiry", fields: [newField("image", "pic"), email], settings: form.settings }))).rejects.toThrow(/picture's address/);
    await expect(
      as((tx) => saveForm(tx, subAccountId, formId, { name: "Enquiry", fields: [{ ...newField("image", "pic"), imageUrl: "javascript:alert(1)" }, email], settings: form.settings })),
    ).rejects.toThrow();
    await as((tx) => saveForm(tx, subAccountId, formId, { name: "Enquiry", fields: [{ ...newField("image", "pic"), imageUrl: PIC, label: "Our team" }, email], settings: form.settings }));

    const pub = await visitor((tx) => getPublicForm(tx, formId));
    expect(pub!.fields[0]).toMatchObject({ kind: "image", imageUrl: PIC, label: "Our team" });
    await visitor((tx) => submitForm(tx, formId, { email: "asha@example.com", pic: "ignored" }, {}, {}, {}));
    const [row] = await as((tx) => listSubmissions(tx, subAccountId, formId));
    expect(row!.answers.map((a) => a.label)).toEqual(["Email"]);
  });
});
