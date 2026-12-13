import { withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createCourse,
  createSubAccount,
  enrollByEmail,
  ensureGeneralCommunity,
  getPortalSettings,
  savePortalSettings,
  saveStudentProfile,
  studentOnboarding,
  studentEventJoin,
  studentOnboardingDone,
  updateCourse,
} from "../src";

// Onboarding in the portal: welcome pop-up, guidelines and the first-week checklist (docs/COURSES.md "Onboarding"; 6b).
let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let meera: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const svc = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const onboarding = (contactId = meera) => svc((tx) => studentOnboarding(tx, subAccountId, contactId));

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Clay Studio" }));
  await as((tx) => ensureGeneralCommunity(tx, { agencyId, subAccountId }));
  const courseId = await as((tx) => createCourse(tx, scope(), "Wheel throwing"));
  await as((tx) => updateCourse(tx, subAccountId, courseId, { title: "Wheel throwing", description: "", coverImageUrl: "", status: "published" }));
  await as((tx) => enrollByEmail(tx, scope(), courseId, { email: "meera@example.com", name: "Meera Iyer" }));
  meera = (await t.admin.execute<{ id: string }>(sql`select id from contacts where sub_account_id = ${subAccountId} and email = 'meera@example.com'`))[0]!.id;
});
afterAll(async () => {
  await t?.cleanup();
});

describe("Onboarding", () => {
  it("is nothing until the team turns something on", async () => {
    expect(await onboarding()).toBeNull();
  });

  it("the welcome shows once; the guidelines until accepted, and again after they change", async () => {
    await as((tx) => savePortalSettings(tx, scope(), { welcomePopup: true, welcomeTitle: "Hi {first_name}", welcomeText: "Start here.", guidelines: "Be kind." }));
    const first = (await as((tx) => getPortalSettings(tx, subAccountId))).guidelinesUpdatedAt;
    expect(first).toBeInstanceOf(Date);
    expect(await onboarding()).toEqual({ welcome: { title: "Hi {first_name}", text: "Start here." }, guidelines: { text: "Be kind.", changed: false }, checklist: null });

    expect(await svc((tx) => studentOnboardingDone(tx, subAccountId, meera, "welcome"))).toBe(true);
    expect(await onboarding()).toMatchObject({ welcome: null, guidelines: { text: "Be kind." } });
    expect(await svc((tx) => studentOnboardingDone(tx, subAccountId, meera, "guidelines"))).toBe(true);
    expect(await onboarding()).toBeNull();

    // Saving other fields keeps the date; new text asks again.
    await as((tx) => savePortalSettings(tx, scope(), { welcomeText: "Start with lesson 1." }));
    expect((await as((tx) => getPortalSettings(tx, subAccountId))).guidelinesUpdatedAt).toEqual(first);
    expect(await onboarding()).toBeNull();
    await as((tx) => savePortalSettings(tx, scope(), { guidelines: "Be kind. No selling." }));
    expect(await onboarding()).toEqual({ welcome: null, guidelines: { text: "Be kind. No selling.", changed: true }, checklist: null });
    await svc((tx) => studentOnboardingDone(tx, subAccountId, meera, "guidelines"));
    expect(await onboarding()).toBeNull();
    // The acceptance is in the activity log.
    const [audit] = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from audit_log where entity_type = 'member_profiles' and entity_id = (select id from member_profiles where contact_id = ${meera}) and action = 'update'`);
    expect(audit!.n).toBeGreaterThan(0);
  });

  it("the first-week checklist ticks off as the member does things, and goes away when done or hidden", async () => {
    await as((tx) => savePortalSettings(tx, scope(), { checklist: true }));
    const items = async () => (await onboarding())?.checklist?.map((i) => [i.key, i.done]);
    expect(await items()).toEqual([["guidelines", true], ["profile", false], ["post", false], ["course", false]]);
    await svc((tx) => saveStudentProfile(tx, subAccountId, meera, { bio: "Potter from Pune", link: "", notifyReplies: true, notifyAnnouncements: true }));
    expect((await items())?.find(([k]) => k === "profile")).toEqual(["profile", true]);

    // A live call in the main community adds "Join a live call", done once she opens its link from the Calendar.
    const [ev] = await t.admin.execute<{ id: string }>(sql`insert into community_events (agency_id, sub_account_id, community_id, title, starts_at, duration_minutes, location)
      select ${agencyId}, ${subAccountId}, id, 'Live Q&A', now() + interval '1 day', 60, 'https://meet.example.com/qa' from communities where sub_account_id = ${subAccountId} and kind = 'general' returning id`);
    expect((await items())?.find(([k]) => k === "live_call")).toEqual(["live_call", false]);
    expect(await svc((tx) => studentEventJoin(tx, subAccountId, meera, crypto.randomUUID()))).toBeNull();
    expect(await svc((tx) => studentEventJoin(tx, subAccountId, meera, ev!.id))).toBe("https://meet.example.com/qa");
    expect((await items())?.find(([k]) => k === "live_call")).toEqual(["live_call", true]);

    // A week after first seeing it, it's gone.
    await t.admin.execute(sql`update member_profiles set onboarded_at = now() - interval '8 days' where contact_id = ${meera}`);
    expect(await onboarding()).toBeNull();
    await t.admin.execute(sql`update member_profiles set onboarded_at = now() where contact_id = ${meera}`);
    expect(await items()).toHaveLength(5);
    // Without its own text, the welcome uses Branding's welcome message.
    await as((tx) => savePortalSettings(tx, scope(), { welcomeText: "", welcomeMessage: "Hello from the studio" }));
    await t.admin.execute(sql`update member_profiles set welcomed_at = null where contact_id = ${meera}`);
    expect((await onboarding())?.welcome).toEqual({ title: "Hi {first_name}", text: "Hello from the studio" });
    await svc((tx) => studentOnboardingDone(tx, subAccountId, meera, "welcome"));
    await svc((tx) => studentOnboardingDone(tx, subAccountId, meera, "checklist"));
    expect(await onboarding()).toBeNull();
  });

  it("never for the team's own portal identity, someone without access, or a made-up step", async () => {
    await t.admin.transaction(async (tx) => {
      await tx.execute(sql`set local session_replication_role = replica`);
      await tx.execute(sql`update contacts set team_user_id = ${owner} where id = ${meera}`);
    });
    expect(await onboarding()).toBeNull();
    expect(await svc((tx) => studentOnboardingDone(tx, subAccountId, meera, "welcome"))).toBe(false);
    await t.admin.transaction(async (tx) => {
      await tx.execute(sql`set local session_replication_role = replica`);
      await tx.execute(sql`update contacts set team_user_id = null where id = ${meera}`);
    });
    expect(await onboarding(crypto.randomUUID())).toBeNull();
    expect(await svc((tx) => studentOnboardingDone(tx, subAccountId, meera, "nope" as "welcome"))).toBe(false);
  });

  it("only the server calls it, and only admins change it", async () => {
    const member = await t.createUser("member@example.com");
    expect(await withUser(t.admin, { sub: member }, (tx) => studentOnboarding(tx, subAccountId, meera)).catch((e: { cause?: { code?: string } }) => e.cause?.code)).toBe("42501");
  });
});
