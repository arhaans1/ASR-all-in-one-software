import { agencyMembers, contacts, subAccountMembers, webinarLiveMessages, webinarPollVotes, webinarQuestions, webinarRegistrations, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createSubAccount, createWebinar, getWebinar, getWebinarWithAnalytics, webinarAnalytics } from "../src";
import { legacyWebinarAnalytics } from "./webinar-analytics-legacy";

/**
 * The webinar page used to read the webinar, then read it again inside webinarAnalytics. getWebinarWithAnalytics reads it
 * once and returns both. These tests compare it (and webinarAnalytics, which the MCP tool uses) with the previous code,
 * copied unchanged, for everyone who can or can't see the webinar.
 */
let t: TestDb;
const u: Record<"owner" | "staff" | "clientAdmin" | "otherClient" | "outsider", string> = {} as never;
let agencyId: string;
let subA: string;
let subB: string;
const ids: Record<"evergreen" | "live" | "empty" | "otherAccount", string> = {} as never;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const DAY = 86_400_000;

beforeAll(async () => {
  t = await createTestDb();
  for (const k of Object.keys({ owner: 1, staff: 1, clientAdmin: 1, otherClient: 1, outsider: 1 }) as (keyof typeof u)[]) u[k] = await t.createUser(`${k}@example.com`);
  agencyId = await as(u.owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  await t.admin.execute(sql`update agencies set plan = 'unlimited' where id = ${agencyId}`);
  subA = await as(u.owner, (tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
  subB = await as(u.owner, (tx) => createSubAccount(tx, { agencyId, name: "Fit Gym" }));
  await t.admin.insert(agencyMembers).values({ agencyId, userId: u.staff, role: "staff" });
  await t.admin.insert(subAccountMembers).values([
    { agencyId, subAccountId: subA, userId: u.clientAdmin, role: "admin" },
    { agencyId, subAccountId: subB, userId: u.otherClient, role: "admin" },
  ]);
  await as(u.outsider, (tx) => createAgency(tx, { name: "Other", slug: "other" }));
  const scope = (subAccountId: string) => ({ agencyId, subAccountId, userId: u.owner });
  ids.evergreen = await as(u.owner, (tx) => createWebinar(tx, scope(subA), "Evergreen"));
  ids.live = await as(u.owner, (tx) => createWebinar(tx, scope(subA), "Live"));
  ids.empty = await as(u.owner, (tx) => createWebinar(tx, scope(subA), "No one yet"));
  ids.otherAccount = await as(u.owner, (tx) => createWebinar(tx, scope(subB), "Other account"));
  const polls = JSON.stringify([
    { id: "poll1", type: "poll", at: 600, question: "Where from?", options: ["Chennai", "Mumbai", "Elsewhere"] },
    { id: "poll2", type: "poll", at: 1200, question: "Ready?", options: ["Yes", "No"] },
  ]);
  await t.admin.execute(sql`update webinars set interactions = ${polls}::jsonb, duration_minutes = 150, timezone = 'America/New_York' where id = ${ids.evergreen}`);
  await t.admin.execute(sql`update webinars set kind = 'live', interactions = ${polls}::jsonb, duration_minutes = 75, starts_at = now() - interval '2 days' where id = ${ids.live}`);

  // Registrations: past and upcoming sessions, attended or not, offer / handout / replay clicks, watch positions.
  const people = await t.admin
    .insert(contacts)
    .values(Array.from({ length: 40 }, (_, i) => ({ agencyId, subAccountId: subA, email: `p${i}@example.com`, firstName: `P${i}` })))
    .returning({ id: contacts.id });
  const other = await t.admin.insert(contacts).values({ agencyId, subAccountId: subB, email: "b@example.com" }).returning({ id: contacts.id });
  const now = Date.now();
  for (const webinarId of [ids.evergreen, ids.live]) {
    const regs = await t.admin
      .insert(webinarRegistrations)
      .values(
        people.map((p, i) => ({
          agencyId,
          subAccountId: subA,
          webinarId,
          contactId: p.id,
          sessionAt: new Date(now + ((i % 9) - 6) * DAY + (i % 4) * 3_600_000),
          registeredAt: new Date(now - (i % 12) * DAY - i * 61_000),
          attendedAt: i % 9 < 6 && i % 3 !== 0 ? new Date(now - DAY) : null,
          offerClickedAt: i % 5 === 1 ? new Date(now - DAY) : null,
          handoutClickedAt: i % 7 === 2 ? new Date(now) : null,
          replayAt: i % 6 === 4 ? new Date(now) : null,
          watchSeconds: i % 3 !== 0 ? (i * 397) % 9000 : 0,
          maxOffsetSeconds: i % 3 !== 0 ? (i * 433) % 9000 : 0,
        })),
      )
      .returning({ id: webinarRegistrations.id, sessionAt: webinarRegistrations.sessionAt });
    await t.admin.insert(webinarPollVotes).values(regs.slice(0, 25).map((r, i) => ({ agencyId, subAccountId: subA, webinarId, registrationId: r.id, pollId: i % 2 ? "poll2" : "poll1", choice: i % (i % 2 ? 2 : 3) })));
    await t.admin.insert(webinarQuestions).values(regs.slice(0, 9).map((r, i) => ({ agencyId, subAccountId: subA, webinarId, registrationId: r.id, sessionAt: r.sessionAt, body: `Q${i}`, answer: i % 3 === 0 ? "A" : null, hidden: i % 4 === 1 })));
    await t.admin.insert(webinarLiveMessages).values(regs.slice(0, 11).map((r, i) => ({ agencyId, subAccountId: subA, webinarId, sessionAt: r.sessionAt, registrationId: r.id, authorName: "Viewer", kind: i % 3 ? "chat" : "question", body: `m${i}` })));
  }
  await t.admin.insert(webinarRegistrations).values({ agencyId, subAccountId: subB, webinarId: ids.otherAccount, contactId: other[0]!.id, sessionAt: new Date(now - DAY), attendedAt: new Date(now - DAY) });
});

afterAll(async () => {
  await t?.cleanup();
});

describe("webinar page: the webinar and its analytics in one read", () => {
  it("gives the same webinar and analytics as before, for everyone, every webinar and wrong addresses", async () => {
    const missing = "00000000-0000-4000-8000-000000000000";
    const cases: [string, string][] = [
      ...Object.values(ids).flatMap((id) => [subA, subB].map((sub) => [sub, id] as [string, string])),
      [subA, missing],
      [subA, ids.evergreen.toUpperCase()],
    ];
    let seen = 0;
    let checked = 0;
    for (const [who, id] of Object.entries(u)) {
      for (const [sub, webinarId] of cases) {
        // Before: the page read the webinar in one transaction and the analytics (reading it again) in the next.
        const oldWebinar = await as(id, (tx) => getWebinar(tx, sub, webinarId));
        const oldAnalytics = await as(id, (tx) => legacyWebinarAnalytics(tx, sub, webinarId));
        const loaded = await as(id, (tx) => getWebinarWithAnalytics(tx, sub, webinarId));
        const label = `${who} ${sub === subA ? "A" : "B"} ${webinarId}`;
        expect(loaded?.webinar ?? null, label).toEqual(oldWebinar);
        expect(loaded?.analytics ?? null, label).toEqual(oldAnalytics);
        expect(await as(id, (tx) => webinarAnalytics(tx, sub, webinarId)), label).toEqual(oldAnalytics);
        if (loaded) seen++;
        checked++;
      }
    }
    expect(checked).toBe(5 * 10);
    // Not a comparison of two nulls: who sees what.
    expect(seen).toBeGreaterThan(10);
    const view = async (who: keyof typeof u, sub: string, id: string) => (await as(u[who], (tx) => getWebinarWithAnalytics(tx, sub, id)))?.analytics ?? null;
    const live = (await view("clientAdmin", subA, ids.live))!;
    expect(live.registrations).toBe(40);
    expect(live.live).toEqual({ chat: 7, questions: 4 });
    expect(live.polls.map((p) => p.options.reduce((s, o) => s + o.votes, 0))).toEqual([13, 12]);
    expect((await view("staff", subA, ids.evergreen))!.live).toBeNull();
    expect((await view("staff", subA, ids.evergreen))!.dropOff).toHaveLength(31); // 150 minutes in 5-minute steps
    expect((await view("owner", subA, ids.empty))!.registrations).toBe(0);
    expect(await view("otherClient", subA, ids.live)).toBeNull();
    expect((await view("otherClient", subB, ids.otherAccount))!.attended).toBe(1);
    expect(await view("outsider", subA, ids.live)).toBeNull();
    expect(await view("owner", subB, ids.live)).toBeNull(); // the address's account must match
  });
});
