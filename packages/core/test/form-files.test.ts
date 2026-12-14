import { withAnon, withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { leadChecksOff } from "./lead-checks-off";
import {
  createAgency,
  createForm,
  createSubAccount,
  FormValidationError,
  formSubmissionFile,
  formUploadToken,
  getForm,
  getPublicForm,
  listSubmissions,
  newField,
  saveForm,
  startFormUpload,
  submitForm,
  verifyFormUploadToken,
  type FormFileStore,
} from "../src";

// "File upload" questions on forms (docs/FORMS.md "File upload"): the upload address and its signed token, and the
// server's check of the file's bytes when the form is sent, before the response lists it.
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let stranger: string;
let subAccountId: string;
let otherSub: string;
let formId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>, sub = owner) => withUser(t.admin, { sub }, fn);
const visitor = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);

const pdf = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF");

/** Storage in memory: what the browser PUT to an upload address, and what the server stored or removed. */
function memoryStore() {
  const files = new Map<string, Buffer>();
  const removed: string[] = [];
  const store: FormFileStore = {
    async put(path, data) {
      files.set(path, data);
    },
    async get(path, max) {
      const d = files.get(path);
      return d && d.length <= max ? d : null;
    },
    async uploadUrl(path) {
      return `https://storage.test/upload/${path}?token=x`;
    },
    async remove(paths) {
      for (const p of paths) {
        files.delete(p);
        removed.push(p);
      }
    },
    async signedUrl(path, seconds, name) {
      return `https://storage.test/sign/${path}?exp=${seconds}&download=${name}`;
    },
  };
  return { files, removed, store };
}

/** The browser's side: ask for an address, then PUT the bytes there. Returns the token the form keeps. */
async function attach(s: ReturnType<typeof memoryStore>, fieldId: string, name: string, data: Buffer) {
  const form = await visitor((tx) => getPublicForm(tx, formId));
  const up = await startFormUpload(form, fieldId, name, data.length, s.store);
  s.files.set(decodeURIComponent(new URL(up.url).pathname.replace("/upload/", "")), data);
  return up.token;
}

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  stranger = await t.createUser("stranger@example.com");
  const agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
  otherSub = await as((tx) => createSubAccount(tx, { agencyId, name: "Other" }));
  formId = await as((tx) => createForm(tx, { agencyId, subAccountId, userId: owner }, "Application"));
  const form = (await as((tx) => getForm(tx, subAccountId, formId)))!;
  const fields = [
    { ...newField("email", "email"), required: true },
    { ...newField("file", "cv"), label: "Your CV", required: true },
    { ...newField("file", "photo"), label: "A photo", maxMb: 20 },
    { ...newField("file", "docs"), label: "Reports", maxFiles: 3, fileTypes: ["pdf" as const, "image" as const] },
  ];
  await as((tx) => saveForm(tx, subAccountId, formId, { name: "Application", fields, settings: form.settings }));
  await leadChecksOff(t.admin);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("form file uploads", () => {
  it("gives an upload address in the form's own folder, only for a file question", async () => {
    const s = memoryStore();
    const form = await visitor((tx) => getPublicForm(tx, formId));
    const up = await startFormUpload(form, "cv", "My CV.pdf", 1200, s.store);
    expect(up.url).toMatch(new RegExp(`/upload/${subAccountId}/${formId}/[0-9a-f-]{36}\\.pdf`));
    expect(up.contentType).toBe("application/pdf");
    expect(verifyFormUploadToken(up.token, subAccountId, formId, "cv")).toMatchObject({ name: "My CV.pdf" });
    // The token is for that question of that form only.
    expect(verifyFormUploadToken(up.token, subAccountId, formId, "photo")).toBeNull();
    expect(verifyFormUploadToken(up.token, otherSub, formId, "cv")).toBeNull();
    expect(verifyFormUploadToken(`${up.token}x`, subAccountId, formId, "cv")).toBeNull();
    await expect(startFormUpload(form, "email", "a.pdf", 10, s.store)).rejects.toThrow("doesn't take files");
    await expect(startFormUpload(form, "cv", "run.exe", 10, s.store)).rejects.toThrow("can't be attached");
    await expect(startFormUpload(form, "cv", "big.pdf", 11 * 1024 * 1024, s.store)).rejects.toThrow("over 10 MB");
    // A question can raise its own limit (up to 25 MB): 15 MB is fine on the photo question, 21 MB isn't.
    await expect(startFormUpload(form, "photo", "p.jpg", 15 * 1024 * 1024, s.store)).resolves.toMatchObject({ contentType: "image/jpeg" });
    await expect(startFormUpload(form, "photo", "p.jpg", 21 * 1024 * 1024, s.store)).rejects.toThrow("over 20 MB");
    for (const bad of ["page.html", "logo.svg", "run.exe", "macro.docm", "old.doc"]) await expect(startFormUpload(form, "cv", bad, 10, s.store)).rejects.toThrow("can't be attached");
  });

  it("stops working after 2 hours and for a path outside the form's folder", () => {
    const old = formUploadToken(`${subAccountId}/${formId}/${crypto.randomUUID()}.pdf`, "cv", "a.pdf", Date.now() - 3 * 3600_000);
    expect(verifyFormUploadToken(old, subAccountId, formId, "cv")).toBeNull();
    const elsewhere = formUploadToken(`${otherSub}/${formId}/${crypto.randomUUID()}.pdf`, "cv", "a.pdf");
    expect(verifyFormUploadToken(elsewhere, subAccountId, formId, "cv")).toBeNull();
  });

  it("checks each file by its bytes on submit and lists it on the response", async () => {
    const s = memoryStore();
    const cv = await attach(s, "cv", "Priya CV.pdf", pdf);
    const png = await sharp({ create: { width: 40, height: 30, channels: 3, background: "#cc3366" } }).png().toBuffer();
    const photo = await attach(s, "photo", "me.png", png);
    await visitor((tx) => submitForm(tx, formId, { email: "priya@example.com", cv, photo }, {}, {}, {}, s.store));

    const [row] = await as((tx) => listSubmissions(tx, subAccountId, formId));
    const cvAnswer = row!.answers.find((a) => a.label === "Your CV")!;
    expect(cvAnswer.value).toBe("Priya CV.pdf");
    expect(cvAnswer.file).toMatchObject({ name: "Priya CV.pdf", type: "application/pdf", size: pdf.length });
    // The photo is stored again as WebP and the upload removed.
    const photoAnswer = row!.answers.find((a) => a.label === "A photo")!;
    expect(photoAnswer.file).toMatchObject({ name: "me.webp", type: "image/webp" });
    expect(photoAnswer.file!.path).toMatch(/\.webp$/);
    expect(s.files.has(photoAnswer.file!.path)).toBe(true);
    expect(s.removed.some((p) => p.endsWith(".png"))).toBe(true);

    // The team finds it through its own read of the response (RLS); others don't.
    const found = await as((tx) => formSubmissionFile(tx, subAccountId, formId, row!.id, cvAnswer.file!.path));
    expect(found).toMatchObject({ name: "Priya CV.pdf" });
    expect(await as((tx) => formSubmissionFile(tx, subAccountId, formId, row!.id, `${subAccountId}/${formId}/nope.pdf`))).toBeNull();
    expect(await as((tx) => formSubmissionFile(tx, subAccountId, formId, row!.id, cvAnswer.file!.path), stranger)).toBeNull();
  });

  it("refuses a file that isn't what its name says, and a missing or forged upload", async () => {
    const s = memoryStore();
    const fake = await attach(s, "cv", "cv.pdf", Buffer.from("MZ not a pdf at all"));
    const err = await visitor((tx) => submitForm(tx, formId, { email: "a@example.com", cv: fake }, {}, {}, {}, s.store)).catch((e) => e);
    expect(err).toBeInstanceOf(FormValidationError);
    expect((err as FormValidationError).fieldErrors.cv).toBeTruthy();
    expect(s.files.size).toBe(0);

    const missing = formUploadToken(`${subAccountId}/${formId}/${crypto.randomUUID()}.pdf`, "cv", "cv.pdf");
    const err2 = await visitor((tx) => submitForm(tx, formId, { email: "a@example.com", cv: missing }, {}, {}, {}, s.store)).catch((e) => e);
    expect((err2 as FormValidationError).fieldErrors.cv).toMatch(/didn't arrive/);

    const err3 = await visitor((tx) => submitForm(tx, formId, { email: "a@example.com", cv: "ffu1.forged.sig" }, {}, {}, {}, s.store)).catch((e) => e);
    expect((err3 as FormValidationError).fieldErrors.cv).toMatch(/attach the file again/);

    // A required file question needs a file.
    const err4 = await visitor((tx) => submitForm(tx, formId, { email: "a@example.com" }, {}, {}, {}, s.store)).catch((e) => e);
    expect((err4 as FormValidationError).fieldErrors.cv).toBe("This field is required.");
  });

  it("keeps an upload when another answer is refused, so sending again works", async () => {
    const s = memoryStore();
    const cv = await attach(s, "cv", "cv.pdf", pdf);
    const err = await visitor((tx) => submitForm(tx, formId, { email: "not an email", cv }, {}, {}, {}, s.store)).catch((e) => e);
    expect((err as FormValidationError).fieldErrors.email).toBeTruthy();
    expect(s.files.size).toBe(1);
    await visitor((tx) => submitForm(tx, formId, { email: "second@example.com", cv }, {}, {}, {}, s.store));
  });

  it("takes several files on a question that allows them, of its own types only", async () => {
    const s = memoryStore();
    const form = await visitor((tx) => getPublicForm(tx, formId));
    // The question takes PDFs and photos, not Word files.
    await expect(startFormUpload(form, "docs", "notes.docx", 10, s.store)).rejects.toThrow("PDF or Photos");
    const a = await attach(s, "docs", "Blood test.pdf", pdf);
    const png = await sharp({ create: { width: 20, height: 20, channels: 3, background: "#3366cc" } }).png().toBuffer();
    const b = await attach(s, "docs", "scan.png", png);
    const cv = await attach(s, "cv", "cv.pdf", pdf);

    // More than it allows is refused (before any file is checked).
    const tooMany = await visitor((tx) => submitForm(tx, formId, { email: "m@example.com", cv, docs: [a, b, a + "x", "ffu1.y.z"] }, {}, {}, {}, s.store)).catch((e) => e);
    expect((tooMany as FormValidationError).fieldErrors.docs).toBe("Attach up to 3 files.");

    // A Word file renamed .pdf on the PDF-and-photos question is refused by its bytes, and removed.
    const word = await attach(s, "docs", "sneaky.pdf", Buffer.from("PK\u0003\u0004 not really"));
    const refused = await visitor((tx) => submitForm(tx, formId, { email: "m@example.com", cv, docs: [a, word] }, {}, {}, {}, s.store)).catch((e) => e);
    expect((refused as FormValidationError).fieldErrors.docs).toBeTruthy();

    await visitor((tx) => submitForm(tx, formId, { email: "m@example.com", cv, docs: [a, b] }, {}, {}, {}, s.store));
    const rows = await as((tx) => listSubmissions(tx, subAccountId, formId));
    const row = rows.find((r) => r.answers.some((x) => x.label === "Reports" && x.files))!;
    const docs = row.answers.find((x) => x.label === "Reports")!;
    expect(docs.value).toBe("Blood test.pdf, scan.webp");
    expect(docs.file).toBeUndefined();
    expect(docs.files).toHaveLength(2);
    expect(docs.files![1]).toMatchObject({ name: "scan.webp", type: "image/webp" });
    // Each listed file opens for the team.
    for (const f of docs.files!) expect(await as((tx) => formSubmissionFile(tx, subAccountId, formId, row.id, f.path))).toMatchObject({ name: f.name });

    // The jobs tick's sweep keeps form files a response lists (as file or files) and removes the rest after a day (the
    // test database has no Storage, so a stand-in storage.objects table is enough for the function).
    const cvPath = row.answers.find((x) => x.label === "Your CV")!.file!.path;
    const stray = `${subAccountId}/${formId}/${crypto.randomUUID()}.pdf`;
    const fresh = `${subAccountId}/${formId}/${crypto.randomUUID()}.pdf`;
    await t.admin.execute(sql`create schema if not exists storage`);
    await t.admin.execute(sql`create table if not exists storage.objects (bucket_id text, name text, created_at timestamptz default now())`);
    await t.admin.execute(sql`insert into storage.objects (bucket_id, name, created_at) values
      ('form-files', ${cvPath}, now() - interval '2 days'), ('form-files', ${docs.files![0]!.path}, now() - interval '2 days'),
      ('form-files', ${docs.files![1]!.path}, now() - interval '2 days'), ('form-files', ${stray}, now() - interval '2 days'),
      ('form-files', ${fresh}, now() - interval '1 hour'), ('form-files', ${`${subAccountId}/not-a-form/x.pdf`}, now() - interval '2 days')`);
    const swept = await withService(t.admin, (tx) => tx.execute<{ bucket_id: string; name: string }>(sql`select * from app.orphan_storage_files(100)`));
    expect(swept.filter((r) => r.bucket_id === "form-files").map((r) => r.name).sort()).toEqual([stray, `${subAccountId}/not-a-form/x.pdf`].sort());
  });
});
