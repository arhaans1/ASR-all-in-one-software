import { memberships, notificationTypes, roles, subAccountMembers, teamNotifications, withService, withUser, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  changedSwitches,
  createAgency,
  createContact,
  createSubAccount,
  getMyNotificationSettings,
  getNotificationDefaults,
  listTeamNotifications,
  markConversationRead,
  NOTIFICATION_GROUPS,
  NOTIFICATION_TYPES,
  notificationType,
  openConversation,
  resetMyNotificationSettings,
  resetNotificationDefaults,
  resolveChannels,
  runTeamAlerts,
  setMyNotificationSettings,
  setNotificationDefaults,
} from "../src";

describe("the notification type list", () => {
  it("keys are unique and every type is in a group that exists", () => {
    expect(new Set(NOTIFICATION_TYPES.map((t) => t.key)).size).toBe(NOTIFICATION_TYPES.length);
    const groups = new Set<string>(NOTIFICATION_GROUPS.map((g) => g.key));
    for (const t of NOTIFICATION_TYPES) expect(groups.has(t.group), t.key).toBe(true);
  });

  it("the person wins over the account, the account over the agency, the agency over the type's default", () => {
    const t = notificationType("note_mention")!;
    expect(resolveChannels(t)).toEqual({ push: true, email: true, inApp: true });
    expect(resolveChannels(t, undefined, { email: null }, { email: false, push: false })).toEqual({ push: false, email: false, inApp: true });
    expect(resolveChannels(t, { push: true }, { push: false }, { email: false })).toEqual({ push: true, email: false, inApp: true });
  });

  it("only switches that differ from what's shown become a choice", () => {
    const now = [{ type: "note_mention", channels: { push: true, email: true, inApp: true }, own: false }];
    expect(changedSwitches(now, [{ type: "note_mention", push: true, email: false, inApp: true }, { type: "made_up", push: true, email: true, inApp: true }])).toEqual([{ type: "note_mention", email: false }]);
    expect(changedSwitches(now, [{ type: "note_mention", push: true, email: true, inApp: true }])).toEqual([]);
    const sale = [{ type: "sale", channels: { push: true, email: false, inApp: true }, own: false, sound: true }];
    expect(changedSwitches(sale, [{ type: "sale", push: true, email: false, inApp: true, sound: false }])).toEqual([{ type: "sale", sound: false }]);
  });
});

describe("notification settings", () => {
  let t: TestDb;
  let agencyId: string;
  let sub: string;
  const u = {} as Record<"agencyOwner" | "client" | "staff" | "stranger", string>;
  const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
  const scope = () => ({ agencyId, subAccountId: sub });
  const alert = (userId: string, kind = "note_mention") => t.admin.insert(teamNotifications).values({ agencyId, subAccountId: sub, userId, kind, title: "T", body: "B" }).returning();
  const row = (list: Awaited<ReturnType<typeof getMyNotificationSettings>>, type = "note_mention") => list.find((s) => s.type === type)!;

  beforeAll(async () => {
    t = await createTestDb();
    for (const k of ["agencyOwner", "client", "staff", "stranger"] as const) u[k] = await t.createUser(`${k.toLowerCase()}@example.com`);
    agencyId = await as(u.agencyOwner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
    sub = await as(u.agencyOwner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
    await t.admin.insert(subAccountMembers).values([
      { subAccountId: sub, agencyId, userId: u.client, role: "admin", modules: [] },
      { subAccountId: sub, agencyId, userId: u.staff, role: "user", modules: ["contacts"] },
    ]);
    const [owner] = await t.admin.select({ id: roles.id }).from(roles).where(and(eq(roles.key, "sub_owner"), eq(roles.isSystem, true)));
    await t.admin.update(memberships).set({ roleId: owner!.id }).where(and(eq(memberships.userId, u.client), eq(memberships.subAccountId, sub)));
  });
  afterAll(() => t?.cleanup());
  beforeEach(async () => {
    await t.admin.delete(teamNotifications);
    await t.admin.execute(sql`delete from notification_preferences`);
    await t.admin.execute(sql`delete from notification_defaults`);
  });

  it("the database has exactly the list in the code", async () => {
    const rows = await t.admin.select().from(notificationTypes);
    expect(rows.sort((a, b) => a.key.localeCompare(b.key))).toEqual(
      NOTIFICATION_TYPES.map((n) => ({ key: n.key, push: n.defaults.push, email: n.defaults.email, inApp: n.defaults.inApp })).sort((a, b) => a.key.localeCompare(b.key)),
    );
  });

  it("with nothing chosen, alerts go out as before", async () => {
    const [a] = await alert(u.client);
    expect(a).toMatchObject({ type: "note_mention", email: true, inApp: true, pushedAt: null });
    const [b] = await alert(u.client, "intake_submitted");
    expect(b).toMatchObject({ email: false, inApp: true, pushedAt: null });
  });

  it("a kind that isn't on the list is refused", async () => {
    await expect(alert(u.client, "made_up")).rejects.toThrow();
  });

  it("the agency's defaults, then the account's, then the person's own", async () => {
    await as(u.agencyOwner, (tx) => setNotificationDefaults(tx, scope(), "agency", [{ type: "note_mention", email: false, push: false }]));
    expect((await alert(u.client))[0]).toMatchObject({ email: false, inApp: true });
    expect((await alert(u.client))[0]!.pushedAt).not.toBeNull();
    expect(row(await as(u.client, (tx) => getMyNotificationSettings(tx, u.client)))).toMatchObject({ own: false, channels: { push: false, email: false, inApp: true } });

    await as(u.client, (tx) => setNotificationDefaults(tx, scope(), "account", [{ type: "note_mention", push: true }]));
    expect((await alert(u.client))[0]).toMatchObject({ email: false, pushedAt: null });
    expect(row(await as(u.agencyOwner, (tx) => getNotificationDefaults(tx, sub, "agency")))).toMatchObject({ own: true, channels: { push: false } });
    expect(row(await as(u.client, (tx) => getNotificationDefaults(tx, sub, "account")))).toMatchObject({ own: true, channels: { push: true, email: false } });

    await as(u.staff, (tx) => setMyNotificationSettings(tx, u.staff, [{ type: "note_mention", email: true }]));
    await as(u.staff, (tx) => setMyNotificationSettings(tx, u.staff, [{ type: "note_mention", inApp: false }]));
    expect((await alert(u.staff))[0]).toMatchObject({ email: true, inApp: false });
    expect((await alert(u.client))[0]).toMatchObject({ email: false, inApp: true }); // only theirs
    expect(await as(u.staff, (tx) => listTeamNotifications(tx, sub, u.staff))).toEqual([]);

    await as(u.staff, (tx) => resetMyNotificationSettings(tx, u.staff));
    await as(u.client, (tx) => resetNotificationDefaults(tx, scope(), "account"));
    expect(row(await as(u.staff, (tx) => getMyNotificationSettings(tx, u.staff)))).toMatchObject({ own: false, channels: { push: false, email: false, inApp: true } });
  });

  it("everything off: no alert is made", async () => {
    await as(u.client, (tx) => setMyNotificationSettings(tx, u.client, [{ type: "note_mention", push: false, email: false, inApp: false }]));
    expect(await alert(u.client)).toEqual([]);
    expect(await alert(u.client, "doc_mention")).toHaveLength(1);
  });

  it("who may set what: agency owners the agency's, the account's admins their own, staff and others neither", async () => {
    const change = [{ type: "note_mention", email: false }];
    await expect(as(u.client, (tx) => setNotificationDefaults(tx, scope(), "agency", change))).rejects.toThrow(/agency owners/);
    await expect(as(u.staff, (tx) => setNotificationDefaults(tx, scope(), "account", change))).rejects.toThrow(/change this account's settings/);
    await expect(as(u.stranger, (tx) => resetNotificationDefaults(tx, scope(), "account"))).rejects.toThrow();
    await expect(as(u.client, (tx) => setMyNotificationSettings(tx, u.client, [{ type: "made_up", email: false }]))).rejects.toThrow(/no notification type/);
  });

  it("someone on accounts with different defaults is told it depends on the account", async () => {
    const other = await as(u.agencyOwner, (tx) => createSubAccount(tx, { agencyId, name: "Second" }));
    await t.admin.insert(subAccountMembers).values({ subAccountId: other, agencyId, userId: u.staff, role: "user", modules: ["contacts"] });
    await as(u.agencyOwner, (tx) => setNotificationDefaults(tx, { agencyId, subAccountId: other }, "agency", [{ type: "note_mention", push: false }]));
    expect(row(await as(u.staff, (tx) => getMyNotificationSettings(tx, u.staff)))).toMatchObject({ varies: true, channels: { push: true } });
    await as(u.staff, (tx) => setMyNotificationSettings(tx, u.staff, [{ type: "note_mention", push: false }]));
    expect(row(await as(u.staff, (tx) => getMyNotificationSettings(tx, u.staff)))).toMatchObject({ varies: false, own: true, channels: { push: false } });
  });

  it("contacts' messages: by channel, and emailed once until read", async () => {
    const s = { ...scope(), userId: u.agencyOwner };
    const contact = (await as(u.agencyOwner, (tx) => createContact(tx, s, { firstName: "Asha", phone: "+919800001234" }))).id;
    const conv = await as(u.agencyOwner, (tx) => openConversation(tx, s, contact));
    const inbound = (channel: string) =>
      t.admin.execute(sql`insert into messages (agency_id, sub_account_id, conversation_id, direction, channel, body, status) values (${agencyId}, ${sub}, ${conv}, 'inbound', ${channel}, 'Hi', 'received')`);
    const sent: string[] = [];
    const tick = async () => {
      sent.length = 0;
      await runTeamAlerts((fn) => withService(t.admin, fn), { send: async (m) => void sent.push(m.to), origin: null });
      return [...sent];
    };
    await inbound("whatsapp");
    expect(await tick()).toEqual([]); // never emailed unless asked for

    await as(u.client, (tx) => setMyNotificationSettings(tx, u.client, [{ type: "message_whatsapp", email: true }, { type: "message_email", push: false, inApp: false }]));
    await inbound("whatsapp");
    expect(await tick()).toEqual(["client@example.com"]);
    await inbound("whatsapp");
    expect(await tick()).toEqual([]); // still unread: one email
    await as(u.client, (tx) => markConversationRead(tx, sub, conv));
    await inbound("whatsapp");
    expect(await tick()).toEqual(["client@example.com"]);

    // Email messages are off for them: nothing new is made, and the WhatsApp one stays as it was.
    await t.admin.delete(teamNotifications);
    await inbound("email");
    expect(await t.admin.select().from(teamNotifications).where(eq(teamNotifications.userId, u.client))).toEqual([]);
  });
});
