import { messages, profiles, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { connectEmailChannel, createAgency, createContact, createSubAccount, getEmailSignature, openConversation, queueMessage, saveEmailSignature, withSignature, type TransportFactory } from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let other: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const transport: TransportFactory = () => ({ verify: async () => {}, sendMail: async () => ({ messageId: "<1@t>" }) });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  other = await t.createUser("other@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
});
afterAll(async () => {
  await t?.cleanup();
});

describe("email signature", () => {
  const scope = () => ({ agencyId, subAccountId, userId: owner });

  it("each person saves only their own signature; empty clears it", async () => {
    expect(await as(owner, (tx) => getEmailSignature(tx))).toBeNull();
    expect(await as(owner, (tx) => saveEmailSignature(tx, "  Asha Rao\r\nSmile Dental  "))).toBe("Asha Rao\nSmile Dental");
    expect(await as(owner, (tx) => getEmailSignature(tx))).toBe("Asha Rao\nSmile Dental");
    expect(await as(other, (tx) => getEmailSignature(tx))).toBeNull();
    // Someone else can't write it (profiles_update is their own row only).
    await as(other, (tx) => tx.update(profiles).set({ emailSignature: "hacked" }).where(eq(profiles.id, owner)));
    expect(await as(owner, (tx) => getEmailSignature(tx))).toBe("Asha Rao\nSmile Dental");
    await expect(as(owner, (tx) => saveEmailSignature(tx, "x".repeat(1001)))).rejects.toThrow("1000 characters");
    expect(await as(other, (tx) => saveEmailSignature(tx, "   "))).toBeNull();

    expect(withSignature("Hi Asha,\nSee you soon.\n", "Dr Rao")).toBe("Hi Asha,\nSee you soon.\n\nDr Rao");
    expect(withSignature("", "Dr Rao")).toBe("Dr Rao");
    expect(withSignature("Hi", null)).toBe("Hi");
  });

  it("is added under an inbox email only when asked, and only to email", async () => {
    await as(owner, (tx) => connectEmailChannel(tx, scope(), { address: "hi@smile.in", displayName: "Smile", host: "smtp.test", port: 465, user: "u", password: "p" }, transport));
    const c = (await as(owner, (tx) => createContact(tx, scope(), { firstName: "Asha", email: "asha@example.com" }))).id;
    const conv = await as(owner, (tx) => openConversation(tx, scope(), c));
    const signed = await as(owner, (tx) => queueMessage(tx, scope(), conv, { channel: "email", subject: "Visit", body: "See you at 5.", signature: true }));
    expect(signed!.body).toBe("See you at 5.\n\nAsha Rao\nSmile Dental");
    await as(owner, (tx) => queueMessage(tx, scope(), conv, { channel: "email", subject: "Quick", body: "Thanks!" }));
    await as(owner, (tx) => queueMessage(tx, scope(), conv, { channel: "note", body: "Called her", signature: true }));
    const bodies = (await t.admin.select({ body: messages.body }).from(messages).where(eq(messages.conversationId, conv))).map((m) => m.body).sort();
    expect(bodies).toEqual(["Called her", "See you at 5.\n\nAsha Rao\nSmile Dental", "Thanks!"]);
  });
});
