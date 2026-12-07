import { formSubmissions, withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createForm, createSubAccount, exportSubmissions, submissionsCsvRows, toCsv, type ExportedSubmission } from "../src";

let t: TestDb;
let owner: string;
let outsider: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  outsider = await t.createUser("outsider@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
});

afterAll(async () => {
  await t?.cleanup();
});

const sub = (over: Partial<ExportedSubmission>): ExportedSubmission => ({ createdAt: new Date("2026-12-01T10:30:00Z"), contactId: null, disqualified: false, answers: [], meta: {}, tracking: {}, ...over });

describe("form submissions export", () => {
  it("builds one column per question in the order they were asked, with tracking only when present", () => {
    const rows = submissionsCsvRows(
      [
        // Newest first, as stored; "City" was added to the form later.
        sub({ createdAt: new Date("2026-12-02T18:45:00Z"), contactId: "c2", answers: [{ label: "Name", value: "Ravi" }, { label: "City", value: "Pune" }], tracking: { utm_source: "facebook" }, meta: { page: "https://smile.example.com/free" } }),
        sub({ answers: [{ label: "Name", value: "Asha" }, { label: "Signature", value: "signature:v1:M0 0L1 1" }], disqualified: true }),
      ],
      "Asia/Kolkata",
      (id) => `https://app.example.com/contacts/${id}`,
    );
    expect(rows[0]).toEqual(["Submitted", "Name", "Signature", "City", "Disqualified", "Page", "UTM source", "Contact"]);
    expect(rows[1]).toEqual(["2026-12-03 00:15", "Ravi", "", "Pune", "", "https://smile.example.com/free", "facebook", "https://app.example.com/contacts/c2"]);
    expect(rows[2]!.slice(0, 3)).toEqual(["2026-12-01 16:00", "Asha", "Signed (drawn signature)"]);
    expect(rows[2]![4]).toBe("Yes");
    expect(submissionsCsvRows([], "Asia/Kolkata", (id) => id)).toEqual([["Submitted", "Disqualified", "Contact"]]);
  });

  it("exports the account's own submissions only", async () => {
    const formId = await as(owner, (tx) => createForm(tx, { agencyId, subAccountId, userId: owner }, "Free guide"));
    await t.admin.insert(formSubmissions).values([
      { agencyId, subAccountId, formId, answers: [{ label: "Email", value: "a@example.com" }], createdAt: new Date("2026-12-01T00:00:00Z") },
      { agencyId, subAccountId, formId, answers: [{ label: "Email", value: "=HYPERLINK(\"x\")" }], createdAt: new Date("2026-12-02T00:00:00Z") },
    ]);
    const rows = await as(owner, (tx) => exportSubmissions(tx, subAccountId, formId));
    expect(rows.map((r) => r.answers[0]!.value)).toEqual(["=HYPERLINK(\"x\")", "a@example.com"]);
    // Formulas are neutralised by toCsv.
    expect(toCsv(submissionsCsvRows(rows, "Asia/Kolkata", (id) => id))).not.toMatch(/(^|,)=HYPERLINK/m);
    expect(await as(outsider, (tx) => exportSubmissions(tx, subAccountId, formId))).toEqual([]);
    expect(await as(owner, (tx) => exportSubmissions(tx, subAccountId, "nope"))).toEqual([]);
  });
});
