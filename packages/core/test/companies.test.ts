import { companies, contacts, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  companyContactChoices,
  createAgency,
  createCompaniesFromContacts,
  createCompany,
  createContact,
  createSubAccount,
  deleteCompany,
  getCompany,
  getContact,
  listCompanies,
  mergeContacts,
  setContactsCompany,
  updateCompany,
  updateContact,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let member: string;
let agencyId: string;
let subAccountId: string;
let otherSub: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const contact = (firstName: string, companyName?: string, sub = subAccountId) =>
  as(owner, (tx) => createContact(tx, { agencyId, subAccountId: sub, userId: owner }, { firstName, companyName })).then((c) => c.id);
const row = (id: string) => t.admin.select({ companyId: contacts.companyId, companyName: contacts.companyName }).from(contacts).where(eq(contacts.id, id)).then((r) => r[0]!);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  member = await t.createUser("member@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
  otherSub = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Gym" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: member, role: "user", modules: ["contacts"] });
});
afterAll(async () => {
  await t?.cleanup();
});

describe("companies", () => {
  it("a new company links the contacts already carrying its name; typed names link and unlink", async () => {
    const asha = await contact("Asha", " acme corp ");
    const bala = await contact("Bala", "Acme Corp");
    const gymAcme = await contact("Gym person", "Acme Corp", otherSub);
    const acme = await as(owner, (tx) => createCompany(tx, scope(), { name: "Acme Corp", website: "acme.example", industry: "Software" }));

    // Matched ignoring case and spaces, and the name takes the company's spelling. Other accounts aren't touched.
    expect(await row(asha)).toEqual({ companyId: acme, companyName: "Acme Corp" });
    expect(await row(bala)).toEqual({ companyId: acme, companyName: "Acme Corp" });
    expect((await row(gymAcme)).companyId).toBeNull();

    // A contact added (or edited) with that company name is linked; another name unlinks it.
    const chitra = await contact("Chitra", "ACME CORP");
    expect((await row(chitra)).companyId).toBe(acme);
    await as(owner, (tx) => updateContact(tx, subAccountId, chitra, { firstName: "Chitra", companyName: "Other Ltd" }));
    expect(await row(chitra)).toEqual({ companyId: null, companyName: "Other Ltd" });
    await as(owner, (tx) => updateContact(tx, subAccountId, chitra, { firstName: "Chitra", companyName: "Acme Corp" }));
    expect((await row(chitra)).companyId).toBe(acme);
    // Saving the contact without changing the name keeps the link.
    await as(owner, (tx) => updateContact(tx, subAccountId, chitra, { firstName: "Chitra K", companyName: "Acme Corp" }));
    expect((await row(chitra)).companyId).toBe(acme);

    // Names are unique per account (ignoring case); the same name in another account is fine.
    await expect(as(owner, (tx) => createCompany(tx, scope(), { name: "acme corp" }))).rejects.toThrow("already a company with that name");
    await as(owner, (tx) => createCompany(tx, { agencyId, subAccountId: otherSub }, { name: "Acme Corp" }));
    expect((await row(gymAcme)).companyId).not.toBeNull();
    await expect(as(owner, (tx) => createCompany(tx, scope(), { name: "X", website: "not a site" }))).rejects.toThrow("website");

    const list = await as(owner, (tx) => listCompanies(tx, subAccountId));
    expect(list).toEqual([expect.objectContaining({ id: acme, name: "Acme Corp", contacts: 3, openDeals: 0, ownerUserId: owner })]);
    expect(await as(owner, (tx) => listCompanies(tx, subAccountId, { q: "softw" }))).toHaveLength(1);
    expect(await as(owner, (tx) => listCompanies(tx, subAccountId, { q: "nothing" }))).toHaveLength(0);
  });

  it("renaming follows onto the contacts; linking sets the name; deleting unlinks and keeps the name", async () => {
    const [acme] = await as(owner, (tx) => listCompanies(tx, subAccountId));
    await as(owner, (tx) => updateCompany(tx, subAccountId, acme!.id, { name: "Acme Inc", website: "https://acme.example" }));
    const co = (await as(owner, (tx) => getCompany(tx, subAccountId, acme!.id)))!;
    expect(co.contacts.map((c) => c.name).sort()).toEqual(["Asha", "Bala", "Chitra K"]);
    for (const c of co.contacts) expect(await row(c.id)).toEqual({ companyId: acme!.id, companyName: "Acme Inc" });

    // Linking from the company page sets the contact's company name; unlinking keeps it.
    const dev = await contact("Dev");
    expect((await as(owner, (tx) => companyContactChoices(tx, subAccountId))).map((c) => c.name)).toContain("Dev");
    expect(await as(owner, (tx) => setContactsCompany(tx, subAccountId, [dev], acme!.id))).toBe(1);
    expect(await row(dev)).toEqual({ companyId: acme!.id, companyName: "Acme Inc" });
    await as(owner, (tx) => setContactsCompany(tx, subAccountId, [dev], null));
    expect(await row(dev)).toEqual({ companyId: null, companyName: "Acme Inc" });
    // Another account's company can't be linked.
    const [gymCo] = await t.admin.select().from(companies).where(eq(companies.subAccountId, otherSub));
    await expect(as(owner, (tx) => setContactsCompany(tx, subAccountId, [dev], gymCo!.id))).rejects.toThrow("No company");

    // Merging contacts: the kept contact takes the company name it ends up with.
    const keep = await contact("Esha");
    await as(owner, (tx) => mergeContacts(tx, keep, [dev]));
    expect((await as(owner, (tx) => getContact(tx, subAccountId, keep)))?.companyId).toBe(acme!.id);

    // Deleting the company: contacts stay, unlinked, with the name.
    await as(owner, (tx) => deleteCompany(tx, subAccountId, acme!.id));
    for (const c of co.contacts) expect(await row(c.id)).toEqual({ companyId: null, companyName: "Acme Inc" });
  });

  it("adds companies from the names typed on contacts", async () => {
    await contact("Farah", "Beta Ltd");
    await contact("Gita", "beta ltd");
    await contact("Hari", "gamma");
    await contact("Hema", "Gamma"); // typed later, but with capitals: this spelling names the company
    await contact("Indu", "  ");
    const r = await as(owner, (tx) => createCompaniesFromContacts(tx, scope()));
    // Acme Inc (4 contacts kept the name after the delete), Beta Ltd (2), Gamma (2).
    expect(r).toEqual({ companies: 3, contacts: 8 });
    expect((await as(owner, (tx) => listCompanies(tx, subAccountId))).map((c) => [c.name, c.contacts])).toEqual([
      ["Acme Inc", 4],
      ["Beta Ltd", 2],
      ["Gamma", 2],
    ]);
    expect(await as(owner, (tx) => createCompaniesFromContacts(tx, scope()))).toEqual({ companies: 0, contacts: 0 });
  });

  it("follows the contacts permissions: a team member adds and edits but can't delete", async () => {
    const id = await as(member, (tx) => createCompany(tx, scope(), { name: "Member Co" }));
    await as(member, (tx) => updateCompany(tx, subAccountId, id, { name: "Member Co 2" }));
    await expect(as(member, (tx) => deleteCompany(tx, subAccountId, id))).rejects.toThrow("permission to delete");
    // Without the contacts module: nothing to see or change.
    await t.admin.update(subAccountMembers).set({ modules: [] }).where(eq(subAccountMembers.userId, member));
    expect(await as(member, (tx) => listCompanies(tx, subAccountId))).toHaveLength(0);
    await expect(as(member, (tx) => createCompany(tx, scope(), { name: "Nope" }))).rejects.toThrow("permission");
    await expect(as(member, (tx) => updateCompany(tx, subAccountId, id, { name: "Nope" }))).rejects.toThrow("permission");
  });
});
