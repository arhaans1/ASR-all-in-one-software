import { agencies, broadcasts, withService, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  audienceSize,
  cancelBroadcast,
  connectEmailChannel,
  createAgency,
  createBroadcast,
  createContact,
  createSubAccount,
  createWorkflow,
  getBroadcast,
  runBroadcasts,
  runDueWorkflows,
  saveBroadcast,
  saveWorkflow,
  setWorkflowStatus,
  startBroadcast,
  unsubscribe,
  unsubscribeToken,
  verifyUnsubscribeToken,
  workflowProgress,
  type MailMessage,
  type TransportFactory,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const mails: (MailMessage & { headers?: Record<string, string> })[] = [];
const transport: TransportFactory = () => ({ verify: async () => {}, sendMail: async (m) => (mails.push(m), { messageId: `<${mails.length}@t>` }) });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  const scope = { agencyId, subAccountId, userId: owner };
  for (const [firstName, email, tags] of [["Anu", "anu@example.com", ["newsletter"]], ["Bala", "bala@example.com", ["newsletter", "staff"]], ["Chitra", "chitra@example.com", ["other"]], ["Dev", null, ["newsletter"]]] as const) {
    await as(owner, (tx) => createContact(tx, scope, { firstName, email: email ?? undefined, tags: [...tags] }));
  }
});

afterAll(async () => {
  await t?.cleanup();
});

describe("broadcasts", () => {
  it("signs unsubscribe links", () => {
    const id = "6f1d1b8e-1111-4c4c-9a9a-000000000001";
    expect(verifyUnsubscribeToken(unsubscribeToken(id))).toBe(id);
    expect(verifyUnsubscribeToken(`${id}.forged`)).toBeNull();
  });

  it("sends to the audience with merge tags and an unsubscribe link; unsubscribes are honoured", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const id = await as(owner, (tx) => createBroadcast(tx, scope, "Diwali offer"));
    const draft = { name: "Diwali offer", subject: "Diwali smiles, {{contact.first_name}}!", body: "Hi {{contact.first_name | there}}, 20% off whitening at {{location.name}}.", audience: { tags: ["Newsletter"], excludeTags: ["staff"] } };
    await as(owner, (tx) => saveBroadcast(tx, subAccountId, id, draft));
    expect(await as(owner, (tx) => audienceSize(tx, subAccountId, draft.audience))).toBe(1);
    await expect(as(owner, (tx) => startBroadcast(tx, subAccountId, id, "https://app.test", null))).rejects.toThrow("Connect an email account");
    await as(owner, (tx) => connectEmailChannel(tx, scope, { address: "hi@smile.in", displayName: null, host: "smtp.test", port: 465, user: "u", password: "p" }, transport));
    expect(await as(owner, (tx) => startBroadcast(tx, subAccountId, id, "https://app.test", null))).toBe(1);
    await expect(as(owner, (tx) => saveBroadcast(tx, subAccountId, id, draft))).rejects.toThrow("can't be edited");

    expect(await runBroadcasts(run, { transport })).toMatchObject({ claimed: 1, sent: 1 });
    const m = mails.at(-1)!;
    expect(m).toMatchObject({ to: "anu@example.com", subject: "Diwali smiles, Anu!" });
    expect(m.text).toContain("20% off whitening at Smile Dental.");
    const link = m.text.match(/https:\/\/app\.test\/u\/(\S+)/)![1]!;
    expect(m.headers?.["List-Unsubscribe"]).toBe(`<https://app.test/api/unsubscribe/${link}>`); // one-click (POST)
    expect(m.headers?.["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    expect(await as(owner, (tx) => getBroadcast(tx, subAccountId, id))).toMatchObject({ status: "sent", recipients: 1, sentCount: 1 });

    expect(await run((tx) => unsubscribe(tx, link))).toBe("Smile Dental");
    expect(await run((tx) => unsubscribe(tx, "nope.nope"))).toBeNull();
    expect(await as(owner, (tx) => audienceSize(tx, subAccountId, { tags: ["newsletter"], excludeTags: [] }))).toBe(1); // Bala only now

    // Automation emails skip unsubscribed contacts too.
    const wf = await as(owner, (tx) => createWorkflow(tx, scope, "Tag mail"));
    await as(owner, (tx) => saveWorkflow(tx, subAccountId, wf, { name: "Tag mail", trigger: { type: "tag_added", tag: "promo" }, steps: [{ id: "a", type: "send_email", subject: "Promo", body: "Hi" }] }));
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
    const { contacts } = await import("@asr/db");
    await t.admin.update(contacts).set({ tags: ["newsletter", "promo"] }).where(eq(contacts.email, "anu@example.com"));
    const before = mails.length;
    await runDueWorkflows(run, { transport });
    expect(mails.length).toBe(before);
    expect((await as(owner, (tx) => workflowProgress(tx, wf))).recent[1]!.detail).toContain("unsubscribed");
  });

  it("schedules, cancels, and email is not limited when queued", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const later = await as(owner, (tx) => createBroadcast(tx, scope, "Later"));
    await as(owner, (tx) => saveBroadcast(tx, subAccountId, later, { name: "Later", subject: "Hi", body: "Hello", audience: { tags: [], excludeTags: [] } }));
    await as(owner, (tx) => startBroadcast(tx, subAccountId, later, "https://app.test", new Date(Date.now() + 3_600_000)));
    expect(await runBroadcasts(run, { transport })).toMatchObject({ claimed: 0 });
    await as(owner, (tx) => cancelBroadcast(tx, later));
    expect(await as(owner, (tx) => getBroadcast(tx, subAccountId, later))).toMatchObject({ status: "cancelled" });

    const now = await as(owner, (tx) => createBroadcast(tx, scope, "Now"));
    await as(owner, (tx) => saveBroadcast(tx, subAccountId, now, { name: "Now", subject: "Hi", body: "Hello", audience: { tags: [], excludeTags: [] } }));
    await as(owner, (tx) => startBroadcast(tx, subAccountId, now, "https://app.test", null));
    await t.admin.update(agencies).set({ plan: "free" }).where(eq(agencies.id, agencyId));
    const { usageEvents } = await import("@asr/db");
    await t.admin.insert(usageEvents).values({ agencyId, meter: "email", quantity: 1000 });
    // Email isn't limited when queued: mail through the account's own server doesn't count, and the
    // built-in allowance is checked at send time (email-service tests).
    expect(await runBroadcasts(run, { transport })).toMatchObject({ sent: 2, failed: 0 });
    const b = (await as(owner, (tx) => getBroadcast(tx, subAccountId, now)))!;
    expect(b).toMatchObject({ status: "sent", failedCount: 0 });
    void broadcasts;
  });
});
