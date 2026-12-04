import { subAccountMembers, withUser, type UserTx } from "@asr/db";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createContact,
  createCustomField,
  createCustomValue,
  createSnippet,
  createSubAccount,
  deleteSnippet,
  fillSnippet,
  listSnippets,
  updateContactCustomFields,
  updateSnippet,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agent: string;
let outsider: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const scope = (userId = owner) => ({ agencyId, subAccountId, userId });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agent = await t.createUser("agent@example.com");
  outsider = await t.createUser("outsider@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR Media", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await t.admin.insert(subAccountMembers).values([
    { subAccountId, agencyId, userId: agent, role: "user", modules: ["conversations", "contacts"] },
    { subAccountId, agencyId, userId: outsider, role: "user", modules: ["contacts"] },
  ]);
  await t.admin.execute(`update public.profiles set full_name = 'Riya Kapoor' where id = '${agent}'`);
});
afterAll(async () => {
  await t?.cleanup();
});

describe("Snippets", () => {
  it("are saved, listed by name, changed and deleted by people who can send messages", async () => {
    const b = await as(agent, (tx) => createSnippet(tx, scope(agent), { name: "Directions", body: "We're opposite the metro." }));
    const a = await as(owner, (tx) => createSnippet(tx, scope(), { name: "Address", body: "12 MG Road", subject: "Our address" }));
    expect((await as(agent, (tx) => listSnippets(tx, subAccountId))).map((s) => s.name)).toEqual(["Address", "Directions"]);
    await as(agent, (tx) => updateSnippet(tx, subAccountId, a, { name: "Address", body: "14 MG Road" }));
    expect((await as(owner, (tx) => listSnippets(tx, subAccountId))).find((s) => s.id === a)).toMatchObject({ body: "14 MG Road", subject: "" });
    await as(agent, (tx) => deleteSnippet(tx, subAccountId, b));
    expect(await as(owner, (tx) => listSnippets(tx, subAccountId))).toHaveLength(1);
    await expect(as(owner, (tx) => createSnippet(tx, scope(), { name: " ", body: "x" }))).rejects.toThrow();
  });

  it("can't be read or written without the conversations module", async () => {
    expect(await as(outsider, (tx) => listSnippets(tx, subAccountId))).toEqual([]);
    await expect(as(outsider, (tx) => createSnippet(tx, scope(outsider), { name: "Mine", body: "Hello" }))).rejects.toThrow(/Only people who can send/);
    const [s] = await as(owner, (tx) => listSnippets(tx, subAccountId));
    await expect(as(outsider, (tx) => updateSnippet(tx, subAccountId, s!.id, { name: "X", body: "Y" }))).rejects.toThrow(/Only people who can send/);
    await expect(as(outsider, (tx) => deleteSnippet(tx, subAccountId, s!.id))).rejects.toThrow(/Only people who can send/);
  });

  it("fills merge fields for the contact and the person inserting it, with fallbacks", async () => {
    await as(owner, (tx) => createCustomField(tx, scope(), { label: "Treatment", type: "text" }));
    await as(owner, (tx) => createCustomValue(tx, scope(), { name: "Clinic phone", value: "080 1234 5678" }));
    const priya = (await as(owner, (tx) => createContact(tx, scope(), { firstName: "Priya", lastName: "Sharma", email: "priya@example.com" }))).id;
    await as(owner, (tx) => updateContactCustomFields(tx, subAccountId, priya, { set: { treatment: "Braces" }, clear: [] }));
    const id = await as(owner, (tx) =>
      createSnippet(tx, scope(), {
        name: "Follow-up",
        subject: "Your {{contact.treatment}} plan, {{contact.first_name}}",
        body: "Hi {{contact.first_name | there}}, about your {{contact.treatment | treatment}}: call {{custom_values.clinic_phone}}.\n{{user.first_name}}, {{location.name}} ({{agency.name}})",
      }),
    );
    expect(await as(agent, (tx) => fillSnippet(tx, subAccountId, id, { contactId: priya, userId: agent }))).toEqual({
      subject: "Your Braces plan, Priya",
      body: "Hi Priya, about your Braces: call 080 1234 5678.\nRiya, Smile Dental (ASR Media)",
    });
    expect((await as(agent, (tx) => fillSnippet(tx, subAccountId, id, { contactId: null, userId: agent }))).body).toBe(
      "Hi there, about your treatment: call 080 1234 5678.\nRiya, Smile Dental (ASR Media)",
    );
    await expect(as(outsider, (tx) => fillSnippet(tx, subAccountId, id, { contactId: priya, userId: outsider }))).rejects.toThrow(/gone/);
  });
});
