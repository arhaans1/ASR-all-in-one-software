import { withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  broadcastAbStats,
  cancelBroadcast,
  connectEmailChannel,
  createAgency,
  createBroadcast,
  createContact,
  createSubAccount,
  decideBroadcastTests,
  getBroadcast,
  runBroadcasts,
  saveBroadcast,
  startBroadcast,
  type TransportFactory,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

// Broadcast A/B tests: part of the audience gets subject A or B, the winner goes to everyone else.
let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const mails: { to: string; subject: string; text?: string }[] = [];
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const transport: TransportFactory = () => ({
  verify: async () => {},
  sendMail: async (m) => (mails.push({ to: String(m.to), subject: String(m.subject), text: typeof m.text === "string" ? m.text : undefined }), { messageId: `<${mails.length}@t>` }),
});
const statuses = async (id: string) =>
  Object.fromEntries((await t.admin.execute<{ status: string; n: number }>(sql`select status, count(*)::int as n from broadcast_recipients where broadcast_id = ${id} group by status`)).map((r) => [r.status, r.n]));
const sendAll = async () => {
  while ((await runBroadcasts(run, { transport })).claimed > 0);
};
const abTest = { subject: "B: Don't miss Diwali smiles", body: "", testPercent: 40, winnerBy: "opens" as const, waitHours: 4 };

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  for (let i = 1; i <= 10; i++) {
    await as(owner, (tx) => createContact(tx, scope(), { firstName: `P${i}`, email: `p${i}@example.com` }));
  }
  await as(owner, (tx) => connectEmailChannel(tx, scope(), { address: "hi@smile.in", displayName: null, host: "smtp.test", port: 465, user: "u", password: "p" }, transport));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("broadcast A/B tests", () => {
  it("sends A and B to the test group, then the version with more opens to everyone else", async () => {
    mails.length = 0;
    const id = await as(owner, (tx) => createBroadcast(tx, scope(), "Diwali"));
    await as(owner, (tx) => saveBroadcast(tx, subAccountId, id, { name: "Diwali", subject: "A: Diwali smiles", body: "Hi {{contact.first_name}}", audience: { tags: [], excludeTags: [] }, abTest }));
    expect(await as(owner, (tx) => startBroadcast(tx, subAccountId, id, "https://app.test", null))).toBe(10);
    // 40% of 10: 2 get A, 2 get B; 6 wait.
    expect(await statuses(id)).toEqual({ queued: 4, held: 6 });
    await sendAll();
    expect(mails.filter((m) => m.subject.startsWith("A:"))).toHaveLength(2);
    expect(mails.filter((m) => m.subject.startsWith("B:"))).toHaveLength(2);
    expect((await as(owner, (tx) => getBroadcast(tx, subAccountId, id)))!.status).toBe("sending"); // still waiting for the winner

    // Not due yet: nothing happens.
    expect(await decideBroadcastTests(run)).toEqual([]);
    // B's two were both opened, A's not at all.
    await t.admin.execute(sql`update messages m set opened_at = now() from broadcast_recipients r where r.broadcast_id = ${id} and r.variant = 'b' and m.id = r.message_id`);
    await t.admin.execute(sql`update broadcasts set ab_decide_at = now() - interval '1 minute' where id = ${id}`);
    expect(await decideBroadcastTests(run)).toEqual([{ broadcast_id: id, winner: "b", released: 6 }]);
    await sendAll();
    expect(mails.filter((m) => m.subject.startsWith("B:"))).toHaveLength(8);
    expect(mails).toHaveLength(10);
    expect(new Set(mails.map((m) => m.to)).size).toBe(10);
    const b = (await as(owner, (tx) => getBroadcast(tx, subAccountId, id)))!;
    expect(b).toMatchObject({ status: "sent", abWinner: "b", sentCount: 10 });

    const stats = await as(owner, (tx) => broadcastAbStats(tx, subAccountId, id));
    expect(stats.waiting).toBe(0);
    expect(stats.variants).toEqual([
      { variant: "a", sent: 2, opened: 0, clicked: 0, openRate: 0, clickRate: 0 },
      { variant: "b", sent: 2, opened: 2, clicked: 0, openRate: 100, clickRate: 0 },
    ]);
    // Decided once only.
    expect(await decideBroadcastTests(run)).toEqual([]);
  });

  it("message B for plain-text emails; a tie keeps A; by clicks; everyone in the test means no wait group", async () => {
    mails.length = 0;
    const id = await as(owner, (tx) => createBroadcast(tx, scope(), "Split"));
    await as(owner, (tx) =>
      saveBroadcast(tx, subAccountId, id, { name: "Split", subject: "A subject", body: "Message A", audience: { tags: [], excludeTags: [] }, abTest: { ...abTest, subject: "B subject", body: "Message B", testPercent: 100, winnerBy: "clicks" } }),
    );
    await as(owner, (tx) => startBroadcast(tx, subAccountId, id, "https://app.test", null));
    expect(await statuses(id)).toEqual({ queued: 10 });
    await sendAll();
    expect(mails.filter((m) => m.subject === "B subject").every((m) => m.text?.includes("Message B"))).toBe(true);
    expect(mails.filter((m) => m.subject === "A subject").every((m) => m.text?.includes("Message A"))).toBe(true);
    expect(mails.filter((m) => m.subject === "B subject")).toHaveLength(5);
    expect((await as(owner, (tx) => getBroadcast(tx, subAccountId, id)))!.status).toBe("sent");
    await t.admin.execute(sql`update broadcasts set ab_decide_at = now() - interval '1 minute' where id = ${id}`);
    // Opens don't count when the winner is picked by clicks: a tie, so A.
    await t.admin.execute(sql`update messages m set opened_at = now() from broadcast_recipients r where r.broadcast_id = ${id} and r.variant = 'b' and m.id = r.message_id`);
    expect(await decideBroadcastTests(run)).toEqual([{ broadcast_id: id, winner: "a", released: 0 }]);
    expect((await as(owner, (tx) => getBroadcast(tx, subAccountId, id)))!.status).toBe("sent");
  });

  it("designed emails test the subject only; WhatsApp has no A/B test; cancelling skips those waiting", async () => {
    const id = await as(owner, (tx) => createBroadcast(tx, scope(), "Designed"));
    const design = { version: 1, blocks: [{ id: "t1", type: "text", text: "Designed A" }] };
    await as(owner, (tx) => saveBroadcast(tx, subAccountId, id, { name: "Designed", subject: "S", body: "", design, audience: { tags: [], excludeTags: [] }, abTest: { ...abTest, body: "ignored" } } as never));
    expect((await as(owner, (tx) => getBroadcast(tx, subAccountId, id)))!.abTest).toMatchObject({ subject: abTest.subject, body: "" });

    await as(owner, (tx) => startBroadcast(tx, subAccountId, id, "https://app.test", null));
    expect(await statuses(id)).toEqual({ queued: 4, held: 6 });
    await as(owner, (tx) => cancelBroadcast(tx, id));
    expect(await statuses(id)).toEqual({ skipped: 10 });

    const wa = await as(owner, (tx) => createBroadcast(tx, scope(), "WA"));
    await as(owner, (tx) =>
      saveBroadcast(tx, subAccountId, wa, { name: "WA", channel: "whatsapp", template: { name: "offer", language: "en", params: [], header: "", urlButtons: [] }, subject: "", body: "", audience: { tags: [], excludeTags: [] }, abTest }),
    );
    expect((await as(owner, (tx) => getBroadcast(tx, subAccountId, wa)))!.abTest).toBeNull();

    // Only the database picks the winner.
    await expect(as(owner, (tx) => tx.execute(sql`update broadcasts set ab_winner = 'b' where id = ${id}`))).rejects.toThrow();
    for (const role of ["authenticated", "anon"]) {
      const [r] = await t.admin.execute<{ ok: boolean }>(sql`select has_function_privilege(${role}, 'app.broadcast_ab_decide(int)', 'execute') as ok`);
      expect(r!.ok).toBe(false);
    }
  });
});
