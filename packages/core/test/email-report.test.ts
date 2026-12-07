import { contacts, conversations, messages, workflows, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createContact, createSubAccount, emailRate, emailReport, emailTable } from "../src";

/** docs/REPORTING.md "Emails" */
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

type Mail = { at: number; subject?: string; status?: string; error?: string; opened?: boolean; clicked?: boolean; by?: string; origin?: string; workflowId?: string; channel?: string; direction?: string };

describe("email report", () => {
  it("counts sent, delivered, opened, clicked, bounced, failed and unsubscribes by source, email and day", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const [wf] = await t.admin.insert(workflows).values({ agencyId, subAccountId, name: "Welcome series" }).returning({ id: workflows.id });
    const send = async (name: string, mails: Mail[], unsubscribedMinutesAgo?: number) => {
      const contact = await as(owner, (tx) => createContact(tx, scope, { firstName: name, email: `${name.toLowerCase()}@example.com` }));
      const [c] = await t.admin.insert(conversations).values({ agencyId, subAccountId, contactId: contact.id }).returning({ id: conversations.id });
      await t.admin.insert(messages).values(
        mails.map((m) => ({
          agencyId,
          subAccountId,
          conversationId: c!.id,
          channel: m.channel ?? "email",
          direction: m.direction ?? "outbound",
          subject: m.subject ?? null,
          body: "x",
          createdAt: ago(m.at),
          status: m.status ?? "sent",
          error: m.error ?? null,
          openedAt: m.opened || m.clicked ? ago(m.at - 1) : null,
          clickedAt: m.clicked ? ago(m.at - 1) : null,
          sentBy: m.by ?? null,
          origin: m.origin ?? null,
          workflowId: m.workflowId ?? null,
          scheduledFor: m.status === "scheduled" ? new Date(Date.now() + 3_600_000) : null,
        })),
      );
      if (unsubscribedMinutesAgo !== undefined) await t.admin.update(contacts).set({ unsubscribedAt: ago(unsubscribedMinutesAgo) }).where(eq(contacts.id, contact.id));
    };
    // Asha: two automation emails (the first opened and clicked), then she unsubscribes after the second.
    await send(
      "Asha",
      [
        { at: 300, subject: "Welcome!", workflowId: wf!.id, status: "delivered", clicked: true },
        { at: 200, subject: "Day 2", workflowId: wf!.id, status: "delivered" },
      ],
      100,
    );
    // Ravi: the automation's welcome bounces; a team reply is opened; one email never left; one is still scheduled.
    await send("Ravi", [
      { at: 280, subject: "Welcome!", workflowId: wf!.id, status: "failed", error: "Bounced: address does not exist" },
      { at: 90, subject: "Re: your visit", by: owner, status: "read", opened: true },
      { at: 80, subject: "Re: your visit", by: owner, status: "failed", error: "No sending domain" },
      { at: -60, subject: "Later", by: owner, status: "scheduled" },
      { at: 70, channel: "whatsapp", subject: null as unknown as string },
      { at: 60, direction: "inbound", status: "received", subject: "Thanks" },
    ]);
    // Older than the range: not counted.
    await send("Meera", [{ at: 60 * 24 * 40, subject: "Old news" }]);

    const bySource = await as(owner, (tx) => emailReport(tx, subAccountId, 7));
    expect(bySource.totals).toEqual({ sent: 4, delivered: 3, opened: 2, clicked: 1, bounced: 1, failed: 1, unsubscribed: 1 });
    expect(emailRate(bySource.totals.opened, bySource.totals)).toBeCloseTo(2 / 3);
    expect(bySource.rows).toEqual([
      { key: "automation", label: "Automations", detail: null, sent: 3, delivered: 2, opened: 1, clicked: 1, bounced: 1, failed: 0, unsubscribed: 1 },
      { key: "team", label: "Team members (inbox)", detail: null, sent: 1, delivered: 1, opened: 1, clicked: 0, bounced: 0, failed: 1, unsubscribed: 0 },
    ]);
    expect(bySource.byDay).toHaveLength(7);
    expect(bySource.byDay.reduce((n, d) => n + d.value, 0)).toBe(4);

    const byEmail = await as(owner, (tx) => emailReport(tx, subAccountId, 7, { group: "email" }));
    const welcome = byEmail.rows.find((r) => r.label === "Welcome!");
    expect(welcome).toMatchObject({ detail: "Automation: Welcome series", sent: 2, delivered: 1, clicked: 1, bounced: 1 });
    expect(byEmail.rows.find((r) => r.label === "Day 2")).toMatchObject({ unsubscribed: 1 });
    expect(emailTable(byEmail)[0]!.slice(0, 3)).toEqual(["Email", "From", "Sent"]);

    const byDay = await as(owner, (tx) => emailReport(tx, subAccountId, 7, { group: "day" }));
    expect(byDay.rows.reduce((n, r) => n + r.sent, 0)).toBe(4);

    // Outsiders see nothing.
    expect((await as(outsider, (tx) => emailReport(tx, subAccountId, 7))).totals.sent).toBe(0);
  });
});
