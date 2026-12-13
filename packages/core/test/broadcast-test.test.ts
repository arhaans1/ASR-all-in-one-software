import { contacts, subAccountMembers, withService, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  connectEmailChannel,
  createAgency,
  createBroadcast,
  createSubAccount,
  emailDesignSchema,
  parseTestAddresses,
  saveBroadcast,
  saveEmailSettings,
  sendBroadcastTest,
  updateContact,
  type MailMessage,
  type TransportFactory,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let sam: string;
let outsider: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const mails: MailMessage[] = [];
const transport: TransportFactory = () => ({ verify: async () => {}, sendMail: async (m) => (mails.push(m), { messageId: `<${mails.length}@t>` }) });
const audience = { tags: [], excludeTags: [] };

async function broadcast(input: Partial<Parameters<typeof saveBroadcast>[3]> = {}) {
  const scope = { agencyId, subAccountId, userId: owner };
  const id = await as(owner, (tx) => createBroadcast(tx, scope, "Diwali offer"));
  await as(owner, (tx) => saveBroadcast(tx, subAccountId, id, { name: "Diwali offer", subject: "Diwali smiles, {{contact.first_name | friend}}!", body: "Hi {{contact.first_name | there}}, 20% off at {{location.name}}.", audience, ...input }));
  return id;
}
const test = (userId: string, id: string, to: string) => as(userId, (tx) => sendBroadcastTest(tx, run, { subAccountId, userId }, id, to, { transport }));

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  sam = await t.createUser("Sam@Example.com");
  outsider = await t.createUser("outsider@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await t.admin.insert(subAccountMembers).values([{ subAccountId, agencyId, userId: sam, role: "admin", modules: ["contacts", "conversations"] }]);
  await as(owner, (tx) => connectEmailChannel(tx, { agencyId, subAccountId, userId: owner }, { address: "hi@smile.in", displayName: "Smile", host: "smtp.test", port: 465, user: "u", password: "p" }, transport));
  await as(owner, (tx) => saveEmailSettings(tx, subAccountId, { provider: "custom_smtp", physicalAddress: "12 MG Road, Pune" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("broadcast test emails", () => {
  it("reads one to three addresses, separated by commas, spaces or new lines", () => {
    expect(parseTestAddresses(" Me@Example.com, sam@example.com;me@example.com\n")).toEqual(["me@example.com", "sam@example.com"]);
    expect(() => parseTestAddresses("  ")).toThrow("Enter an email address");
    expect(() => parseTestAddresses("a@x.com b@x.com c@x.com d@x.com")).toThrow("at most 3");
    expect(() => parseTestAddresses("me@example.com, nope")).toThrow('"nope" isn\'t an email address');
  });

  it("sends the saved email with [Test] before the subject, merge fields from the matching contact", async () => {
    const id = await broadcast();
    // No contact with the address: contact fields use their fallbacks.
    expect(await test(owner, id, "owner@example.com")).toEqual({ sent: ["owner@example.com"] });
    expect(mails.at(-1)).toMatchObject({ to: "owner@example.com", subject: "[Test] Diwali smiles, friend!", from: '"Smile" <hi@smile.in>' });
    expect(mails.at(-1)!.text).toContain("Hi there, 20% off at Smile Dental.");

    // A team member who is also a contact (their own portal profile, docs/COURSES.md "Team in the portal"): their own
    // fields; both team members get it.
    const [samContact] = await as(owner, (tx) => tx.select({ id: contacts.id }).from(contacts).where(eq(contacts.email, "sam@example.com")));
    await as(owner, (tx) => updateContact(tx, subAccountId, samContact!.id, { firstName: "Sam", email: "sam@example.com" }));
    const before = mails.length;
    expect(await test(owner, id, "SAM@example.com, owner@example.com")).toEqual({ sent: ["sam@example.com", "owner@example.com"] });
    expect(mails.slice(before).map((m) => [m.to, m.subject])).toEqual([
      ["sam@example.com", "[Test] Diwali smiles, Sam!"],
      ["owner@example.com", "[Test] Diwali smiles, Sam!"],
    ]);
    expect(mails.at(-1)!.text).toContain("Hi Sam, 20% off");
    // Sam (on the account's team) can send one to himself.
    expect(await test(sam, id, "sam@example.com")).toEqual({ sent: ["sam@example.com"] });
  });

  it("only sends to the team, so a test can't email anyone else", async () => {
    const id = await broadcast();
    const before = mails.length;
    await expect(test(owner, id, "owner@example.com, stranger@gmail.com")).rejects.toThrow("stranger@gmail.com isn't on the team");
    // Someone with no access to the account can't send (or see) the broadcast.
    await expect(test(outsider, id, "outsider@example.com")).rejects.toThrow("Broadcast not found");
    expect(mails.length).toBe(before);
  });

  it("fills designed emails, and needs a subject and a message", async () => {
    const design = emailDesignSchema.parse({
      blocks: [
        { id: "h", type: "heading", text: "Hi {{contact.first_name | there}}", size: "large", align: "center" },
        { id: "b", type: "button", label: "Book now", url: "https://smile.example.com/book", align: "center" },
      ],
    });
    const id = await broadcast({ design });
    await test(owner, id, "sam@example.com");
    expect(mails.at(-1)!.html).toContain("Hi Sam");
    expect(mails.at(-1)!.html).toContain("https://smile.example.com/book");
    expect(mails.at(-1)!.text).toContain("Hi Sam");

    const blank = await broadcast({ subject: "" });
    await expect(test(owner, blank, "owner@example.com")).rejects.toThrow("Add a subject first");
    const empty = await broadcast({ body: "  " });
    await expect(test(owner, empty, "owner@example.com")).rejects.toThrow("Write the message first");
  });

  it("is for email broadcasts only", async () => {
    const id = await broadcast({ channel: "whatsapp", subject: "", body: "", template: { name: "diwali", language: "en", variables: [] } as never });
    await expect(test(owner, id, "owner@example.com")).rejects.toThrow("for email broadcasts");
  });
});
