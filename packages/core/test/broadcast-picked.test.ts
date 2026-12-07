import { withService, withUser, type UserTx } from "@asr/db";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  audienceContactIds,
  audienceSize,
  BULK_BROADCAST_MAX,
  broadcastAudience,
  connectEmailChannel,
  createAgency,
  createBroadcastForContacts,
  createContact,
  createSubAccount,
  getBroadcast,
  runBroadcasts,
  saveBroadcast,
  startBroadcast,
  type MailMessage,
  type TransportFactory,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

/** Contacts list → "Send broadcast": a draft broadcast whose audience is exactly the ticked contacts. */
let t: TestDb;
let owner: string;
let outsider: string;
let agencyId: string;
let subAccountId: string;
const ids: Record<string, string> = {};
let otherContact: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const mails: MailMessage[] = [];
const transport: TransportFactory = () => ({ verify: async () => {}, sendMail: async (m) => (mails.push(m), { messageId: `<${mails.length}@t>` }) });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("picked-owner@example.com");
  outsider = await t.createUser("picked-outsider@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr-picked" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  const scope = { agencyId, subAccountId, userId: owner };
  for (const [firstName, email, tags] of [["Anu", "anu@example.com", ["vip"]], ["Bala", "bala@example.com", []], ["Chitra", "chitra@example.com", []], ["Dev", null, ["vip"]]] as const) {
    ids[firstName] = (await as(owner, (tx) => createContact(tx, scope, { firstName, email: email ?? undefined, tags: [...tags] }))).id;
  }
  const otherAgency = await as(outsider, (tx) => createAgency(tx, { name: "Other", slug: "other-picked" }));
  const otherSub = await as(outsider, (tx) => createSubAccount(tx, { agencyId: otherAgency, name: "Other clinic" }));
  otherContact = (await as(outsider, (tx) => createContact(tx, { agencyId: otherAgency, subAccountId: otherSub, userId: outsider }, { firstName: "Eve", email: "eve@example.com" }))).id;
});

afterAll(async () => {
  await t?.cleanup();
});

describe("broadcast to picked contacts", () => {
  it("makes a draft for exactly the ticked contacts and sends only to them", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const picked = [ids.Anu!, ids.Chitra!, ids.Dev!, ids.Anu!];
    const id = await as(owner, (tx) => createBroadcastForContacts(tx, scope, picked, new Date("2026-12-07T10:00:00Z")));
    const b = await as(owner, (tx) => getBroadcast(tx, subAccountId, id));
    expect(b).toMatchObject({ status: "draft", name: "3 picked contacts (7 Dec)" });
    expect(new Set(b!.audience.contactIds)).toEqual(new Set([ids.Anu, ids.Chitra, ids.Dev]));

    // Email: Dev has no email. Tags still narrow the picked contacts.
    expect(await as(owner, (tx) => audienceSize(tx, subAccountId, b!.audience, "email"))).toBe(2);
    expect(await as(owner, (tx) => audienceSize(tx, subAccountId, { ...b!.audience, tags: ["vip"] }, "email"))).toBe(1);

    // Send: only Anu and Chitra (Bala wasn't ticked).
    await as(owner, (tx) => saveBroadcast(tx, subAccountId, id, { name: b!.name, subject: "Hello {{contact.first_name}}", body: "Hi", audience: b!.audience }));
    await as(owner, (tx) => connectEmailChannel(tx, scope, { address: "hi@smile.in", displayName: null, host: "smtp.test", port: 465, user: "u", password: "p" }, transport));
    expect(await as(owner, (tx) => startBroadcast(tx, subAccountId, id, "https://app.test", null))).toBe(2);
    await runBroadcasts(run, { transport });
    expect(mails.map((m) => m.to).sort()).toEqual(["anu@example.com", "chitra@example.com"]);
  });

  it("drops contacts from other accounts, refuses an empty pick, and caps the audience at 5,000", async () => {
    const audience = { tags: [], excludeTags: [], contactIds: [ids.Bala!, otherContact] };
    expect(await as(owner, (tx) => audienceContactIds(tx, subAccountId, audience))).toEqual([ids.Bala]);
    const scope = { agencyId, subAccountId, userId: owner };
    await expect(as(owner, (tx) => createBroadcastForContacts(tx, scope, []))).rejects.toThrow("Tick at least one contact");
    const tooMany = Array.from({ length: BULK_BROADCAST_MAX + 1 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
    await expect(as(owner, (tx) => createBroadcastForContacts(tx, scope, tooMany))).rejects.toThrow("at most 5,000");
    expect(broadcastAudience.safeParse({ tags: [], excludeTags: [], contactIds: tooMany }).success).toBe(false);
    // One narrowing at a time.
    expect(broadcastAudience.safeParse({ tags: [], excludeTags: [], contactIds: [ids.Bala], smartListId: ids.Bala }).success).toBe(false);
    // Old rows without contactIds still parse.
    expect(broadcastAudience.parse({ tags: [], excludeTags: [] }).contactIds).toBeNull();
  });

  it("only the account's admins can create one (RLS)", async () => {
    await expect(as(outsider, (tx) => createBroadcastForContacts(tx, { agencyId, subAccountId, userId: outsider }, [ids.Anu!]))).rejects.toThrow("Only admins can create broadcasts");
  });
});
