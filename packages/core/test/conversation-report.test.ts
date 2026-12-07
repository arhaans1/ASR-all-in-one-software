import { conversations, messages, withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { conversationReport, conversationTable, createAgency, createContact, createSubAccount, replyTime } from "../src";

let t: TestDb;
let owner: string;
let outsider: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);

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

describe("conversation report", () => {
  it("counts messages and the first reply by channel and by sender", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const thread = async (name: string, msgs: { dir: "inbound" | "outbound" | "note"; ch: string; at: number; by?: string; origin?: string; status?: string }[]) => {
      const contact = await as(owner, (tx) => createContact(tx, scope, { firstName: name, email: `${name.toLowerCase()}@example.com` }));
      const [c] = await t.admin.insert(conversations).values({ agencyId, subAccountId, contactId: contact.id }).returning({ id: conversations.id });
      await t.admin.insert(messages).values(
        msgs.map((m) => ({ agencyId, subAccountId, conversationId: c!.id, channel: m.ch, direction: m.dir, body: "x", createdAt: ago(m.at), sentBy: m.by ?? null, origin: m.origin ?? null, status: m.status ?? "sent", scheduledFor: m.status === "scheduled" ? new Date(Date.now() + 3_600_000) : null })),
      );
    };
    // Email: two messages in a row from Asha (one wait), the owner answers 10 minutes after the first.
    await thread("Asha", [
      { dir: "inbound", ch: "email", at: 100 },
      { dir: "inbound", ch: "email", at: 95 },
      { dir: "note", ch: "note", at: 92 },
      { dir: "outbound", ch: "email", at: 90, by: owner },
    ]);
    // WhatsApp: the AI answers in 2 minutes, then Ravi writes again and nobody has answered yet.
    await thread("Ravi", [
      { dir: "inbound", ch: "whatsapp", at: 60 },
      { dir: "outbound", ch: "whatsapp", at: 58, origin: "ai" },
      { dir: "inbound", ch: "whatsapp", at: 30 },
      { dir: "outbound", ch: "whatsapp", at: -60, status: "scheduled" },
    ]);
    // Older than the range: not counted.
    await thread("Meera", [{ dir: "inbound", ch: "chat", at: 60 * 24 * 40 }]);

    const byChannel = await as(owner, (tx) => conversationReport(tx, subAccountId, 7));
    expect(byChannel.totals).toEqual({ received: 4, sent: 2, conversations: 2, waiting: 3, answered: 2, medianReplySeconds: 360 });
    expect(byChannel.rows).toEqual([
      { label: "Email", received: 2, sent: 1, conversations: 1, waiting: 1, answered: 1, medianReplySeconds: 600 },
      { label: "WhatsApp (API)", received: 2, sent: 1, conversations: 1, waiting: 2, answered: 1, medianReplySeconds: 120 },
    ]);

    const bySender = await as(owner, (tx) => conversationReport(tx, subAccountId, 7, { group: "sender" }));
    const row = (label: string) => bySender.rows.find((r) => r.label === label);
    expect(row("owner")).toMatchObject({ sent: 1, answered: 1, medianReplySeconds: 600 });
    expect(row("AI replies")).toMatchObject({ sent: 1, answered: 1, medianReplySeconds: 120 });
    expect(row("From contacts")).toMatchObject({ received: 4, sent: 0, waiting: 1, answered: 0 });
    expect(conversationTable(bySender)[0]![0]).toBe("Sent by");

    // Outsiders see nothing.
    expect((await as(outsider, (tx) => conversationReport(tx, subAccountId, 7))).totals.received).toBe(0);
  });

  it("formats reply times", () => {
    expect([replyTime(null), replyTime(45), replyTime(720), replyTime(3 * 3600 + 1800), replyTime(2 * 86400)]).toEqual(["—", "45 sec", "12 min", "3.5 hr", "2 days"]);
  });
});
