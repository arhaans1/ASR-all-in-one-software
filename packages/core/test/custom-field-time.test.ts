import { withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  answerToCustomValue,
  createAgency,
  createContact,
  createCustomField,
  createSubAccount,
  formatCustomValue,
  getContact,
  importContacts,
  listCustomFields,
  parseCustomValues,
  parseDateTime,
  parseTime,
} from "../src";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
});
afterAll(async () => {
  await t?.cleanup();
});

describe("Time and date-and-time custom fields", () => {
  it("parses times and dates with times the way people type them", () => {
    expect(parseTime("14:30")).toBe("14:30");
    expect(parseTime("9:05")).toBe("09:05");
    expect(parseTime("2:30 pm")).toBe("14:30");
    expect(parseTime("12 am")).toBe("00:00");
    expect(parseTime("12pm")).toBe("12:00");
    expect(parseTime("9.15 a.m.")).toBe("09:15");
    expect(parseTime("09:05:00")).toBe("09:05");
    expect(parseTime("14")).toBeNull();
    expect(parseTime("24:00")).toBeNull();
    expect(parseTime("13 pm")).toBeNull();
    expect(parseTime("10:75")).toBeNull();

    expect(parseDateTime("2026-11-30T14:30")).toBe("2026-11-30T14:30");
    expect(parseDateTime("2026-11-30 14:30")).toBe("2026-11-30T14:30");
    expect(parseDateTime("30/11/2026 2:30 pm")).toBe("2026-11-30T14:30");
    expect(parseDateTime("30/11/2026, 9am")).toBe("2026-11-30T09:00");
    expect(parseDateTime("31/02/2026 10:00")).toBeNull();
    expect(parseDateTime("30/11/2026")).toBeNull();
  });

  it("shows them in Indian style and keeps form answers", () => {
    expect(formatCustomValue({ type: "time" }, "14:30")).toBe("2:30 pm");
    expect(formatCustomValue({ type: "time" }, "00:05")).toBe("12:05 am");
    expect(formatCustomValue({ type: "datetime" }, "2026-11-30T09:00")).toBe("30/11/2026 9:00 am");
    expect(answerToCustomValue({ type: "time" }, "18:45")).toBe("18:45");
    expect(answerToCustomValue({ type: "datetime" }, "2026-12-01T18:45")).toBe("2026-12-01T18:45");
    expect(answerToCustomValue({ type: "time" }, "later")).toBeNull();
  });

  it("are created, saved on contacts and imported from CSV", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    await as(owner, (tx) => createCustomField(tx, { agencyId, subAccountId }, { label: "Best time to call", type: "time" }));
    await as(owner, (tx) => createCustomField(tx, { agencyId, subAccountId }, { label: "Consultation at", type: "datetime" }));
    const defs = (await as(owner, (tx) => listCustomFields(tx, subAccountId))).filter((d) => !d.isSystem);
    expect(defs.map((d) => [d.key, d.type])).toEqual([
      ["best_time_to_call", "time"],
      ["consultation_at", "datetime"],
    ]);

    const parsed = parseCustomValues(defs, { best_time_to_call: "6 pm", consultation_at: "05/12/2026 11:30 am" });
    expect(parsed).toEqual({ set: { best_time_to_call: "18:00", consultation_at: "2026-12-05T11:30" }, clear: [], errors: [] });
    expect(parseCustomValues(defs, { best_time_to_call: "evening", consultation_at: "soon" }).errors).toEqual([
      'Best time to call: "evening" isn\'t a time (use 14:30 or 2:30 pm)',
      'Consultation at: "soon" isn\'t a date and time (use 30/11/2026 14:30 or 2026-11-30 14:30)',
    ]);
    const c = await as(owner, (tx) => createContact(tx, scope, { firstName: "Priya" }, parsed));
    expect((await as(owner, (tx) => getContact(tx, subAccountId, c.id)))?.customFields).toEqual({ best_time_to_call: "18:00", consultation_at: "2026-12-05T11:30" });

    const r = await as(owner, (tx) =>
      importContacts(tx, scope, [{ line: 2, phone: "+919800011122", firstName: "Kiran", custom: { best_time_to_call: "10:15 am", consultation_at: "2026-12-08 16:00" } }], { onDuplicate: "skip" }),
    );
    expect(r).toMatchObject({ created: 1, errors: [] });
  });
});
