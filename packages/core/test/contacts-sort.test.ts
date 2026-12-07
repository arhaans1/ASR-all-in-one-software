import { contacts, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createContact, createSubAccount, listContacts, type ContactSort } from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const names = async (sort?: ContactSort, page?: { limit: number; offset: number }) =>
  (await as((tx) => listContacts(tx, subAccountId, { sort, ...page }))).rows.map((r) => r.firstName ?? r.email);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  const agencyId = await as((tx) => createAgency(tx, { name: "ASR Media", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  const scope = { agencyId, subAccountId, userId: owner };
  const add = async (input: Parameters<typeof createContact>[2], score: number, at: string) => {
    const c = await as((tx) => createContact(tx, scope, input));
    await t.admin.update(contacts).set({ leadScore: score, createdAt: new Date(at) }).where(eq(contacts.id, c.id));
  };
  await add({ firstName: "bina", companyName: "Zeta" }, 5, "2026-12-01T10:00:00Z");
  await add({ firstName: "Anil", companyName: "acme" }, 40, "2026-12-02T10:00:00Z");
  await add({ email: "no.name@example.com" }, 10, "2026-12-03T10:00:00Z");
  await add({ firstName: "Chitra" }, 40, "2026-12-04T10:00:00Z");
});
afterAll(async () => {
  await t?.cleanup();
});

describe("Contacts list sort", () => {
  it("is newest first by default", async () => {
    expect(await names()).toEqual(["Chitra", "no.name@example.com", "Anil", "bina"]);
  });

  it("sorts names A to Z and Z to A ignoring case, contacts without a name last either way", async () => {
    expect(await names({ key: "name", desc: false })).toEqual(["Anil", "bina", "Chitra", "no.name@example.com"]);
    expect(await names({ key: "name", desc: true })).toEqual(["Chitra", "bina", "Anil", "no.name@example.com"]);
  });

  it("sorts by company with blanks last, and by lead score with ties newest first", async () => {
    expect(await names({ key: "company", desc: false })).toEqual(["Anil", "bina", "Chitra", "no.name@example.com"]);
    expect(await names({ key: "lead_score", desc: true })).toEqual(["Chitra", "Anil", "no.name@example.com", "bina"]);
    expect(await names({ key: "added", desc: false })).toEqual(["bina", "Anil", "no.name@example.com", "Chitra"]);
    // Nobody has an owner: everyone ties, newest first.
    expect(await names({ key: "owner", desc: false })).toEqual(["Chitra", "no.name@example.com", "Anil", "bina"]);
  });

  it("pages don't overlap", async () => {
    const first = await names({ key: "lead_score", desc: true }, { limit: 2, offset: 0 });
    const second = await names({ key: "lead_score", desc: true }, { limit: 2, offset: 2 });
    expect([...first, ...second]).toEqual(["Chitra", "Anil", "no.name@example.com", "bina"]);
  });
});
