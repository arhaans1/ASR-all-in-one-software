import { agencyMembers, contactAssignees, contacts, conversations, memberships, membershipOverrides, messages, messagingChannels, roles, subAccountMembers, subAccounts, teamNotifications, withService, withUser, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  assignStaff,
  createAgency,
  createContact,
  createSubAccount,
  ensureCommClientConversation,
  getCommConversation,
  listTeamNotifications,
  markConversationRead,
  markTeamNotificationRead,
  openConversation,
  pickCommTopic,
  postCommMessage,
  pushVapidKeys,
  queueMessage,
  registerNativeDevice,
  runPushNotifications,
  saveIntakeSection,
  savePushDevice,
  sendCommMessagePush,
  sendConversationPushes,
  submitIntake,
} from "../src";
import { createECDH } from "node:crypto";

type Channel = "whatsapp" | "whatsapp_qr" | "email" | "chat" | "facebook" | "instagram";

/** Who hears about a contact's message (docs/PUSH.md "Who gets a contact's messages"), in the app and by push. */
describe("contacts' messages: who is told", () => {
  let t: TestDb;
  let agencyId: string;
  let sub: string;
  const u = {} as Record<"agencyOwner" | "operator" | "client" | "sam" | "priya" | "admin", string>;
  const names = new Map<string, string>();
  const endpoints = new Map<string, string>();
  const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
  const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
  const scope = () => ({ agencyId, subAccountId: sub, userId: u.agencyOwner });
  const roleId = async (key: string) => (await t.admin.select({ id: roles.id }).from(roles).where(and(eq(roles.key, key), eq(roles.isSystem, true))))[0]!.id;

  const got: { endpoint: string; urgency: string | null }[] = [];
  const service = (async (url: string, init?: RequestInit) => {
    got.push({ endpoint: url, urgency: new Headers(init!.headers).get("urgency") });
    return new Response(null, { status: 201 });
  }) as unknown as typeof fetch;
  /** The people pushed, by name, once per notification (everyone has one device). */
  async function pushed() {
    got.length = 0;
    await runPushNotifications(run, { fetch: service });
    return got.map((g) => endpoints.get(g.endpoint)).sort();
  }
  /** The people with an unread alert for this conversation. */
  async function alerted(conv: string) {
    const rows = await t.admin.select().from(teamNotifications).where(eq(teamNotifications.conversationId, conv));
    return rows.filter((r) => !r.readAt).map((r) => names.get(r.userId)).sort();
  }

  let n = 0;
  async function lead(first: string, assignee: string | null = null) {
    const contact = (await as(u.agencyOwner, (tx) => createContact(tx, scope(), { firstName: first, phone: `+91980000${String(1000 + n++)}` }))).id;
    // Not anyone's yet, whoever made it.
    await t.admin.update(contacts).set({ ownerUserId: null }).where(eq(contacts.id, contact));
    await t.admin.delete(contactAssignees).where(eq(contactAssignees.contactId, contact));
    const conv = await as(u.agencyOwner, (tx) => openConversation(tx, scope(), contact));
    await t.admin.update(conversations).set({ assignedUserId: assignee }).where(eq(conversations.id, conv));
    return { contact, conv };
  }
  const inbound = (conversationId: string, body: string, channel: Channel = "whatsapp", more: Partial<typeof messages.$inferInsert> = {}) =>
    t.admin.insert(messages).values({ agencyId, subAccountId: sub, conversationId, direction: "inbound", channel, body, status: "received", ...(channel === "facebook" || channel === "instagram" ? { social: { kind: "dm" as const, accountId: agencyId } } : {}), ...more });

  beforeAll(async () => {
    t = await createTestDb();
    for (const k of ["agencyOwner", "operator", "client", "sam", "priya", "admin"] as const) {
      u[k] = await t.createUser(`${k.toLowerCase()}@example.com`);
      names.set(u[k], k);
    }
    agencyId = await as(u.agencyOwner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
    sub = await as(u.agencyOwner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
    await t.admin.insert(agencyMembers).values({ userId: u.operator, agencyId, role: "staff" });
    await t.admin.insert(subAccountMembers).values([
      { subAccountId: sub, agencyId, userId: u.client, role: "admin", modules: [] },
      { subAccountId: sub, agencyId, userId: u.admin, role: "admin", modules: [] },
      { subAccountId: sub, agencyId, userId: u.sam, role: "user", modules: ["conversations", "contacts"] },
      { subAccountId: sub, agencyId, userId: u.priya, role: "user", modules: ["contacts"] },
    ]);
    await t.admin.update(memberships).set({ roleId: await roleId("sub_owner") }).where(and(eq(memberships.userId, u.client), eq(memberships.subAccountId, sub)));
    const keys = pushVapidKeys();
    Object.assign(process.env, { VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey, VAPID_SUBJECT: "mailto:support@example.test" });
    for (const [id, name] of names) {
      const ecdh = createECDH("prime256v1");
      const p256dh = ecdh.generateKeys("base64url");
      const endpoint = `https://fcm.googleapis.com/fcm/send/${name}`;
      endpoints.set(endpoint, name);
      await as(id, (tx) => savePushDevice(tx, { endpoint, p256dh, auth: Buffer.alloc(16, 7).toString("base64url") }));
    }
  });
  afterAll(async () => {
    for (const k of ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT"]) delete process.env[k];
    await t?.cleanup();
  });
  beforeEach(async () => {
    await t.admin.delete(teamNotifications);
  });

  it("an unassigned lead: only the account's own owner, not its admin, staff or the agency", async () => {
    const { conv } = await lead("Asha");
    await inbound(conv, "Hi, are you open?");
    expect(await alerted(conv)).toEqual(["client"]);
    expect(await pushed()).toEqual(["client"]);
    expect(await pushed()).toEqual([]); // once
  });

  it("an assigned lead: the owner and the assignee with Conversations", async () => {
    const { conv } = await lead("Ravi", u.sam);
    await inbound(conv, "Hello");
    expect(await alerted(conv)).toEqual(["client", "sam"]);
    expect(await pushed()).toEqual(["client", "sam"]);
  });

  it("a contact assigned to someone counts too, as its owner or another assignee", async () => {
    const owned = await lead("Meena");
    await t.admin.update(contacts).set({ ownerUserId: u.sam }).where(eq(contacts.id, owned.contact));
    await inbound(owned.conv, "Hello");
    expect(await alerted(owned.conv)).toEqual(["client", "sam"]);
    const shared = await lead("Kiran");
    await t.admin.insert(contactAssignees).values({ agencyId, subAccountId: sub, contactId: shared.contact, userId: u.sam });
    await inbound(shared.conv, "Hello");
    expect(await alerted(shared.conv)).toEqual(["client", "sam"]);
  });

  it("an assignee without Conversations gets nothing, and nor does one who loses it before the push", async () => {
    const a = await lead("Tara", u.priya);
    await inbound(a.conv, "Hello");
    expect(await alerted(a.conv)).toEqual(["client"]);
    expect(await pushed()).toEqual(["client"]);

    const b = await lead("Uma", u.sam);
    await inbound(b.conv, "Hello");
    const [m] = await t.admin.select().from(memberships).where(and(eq(memberships.userId, u.sam), eq(memberships.subAccountId, sub)));
    await t.admin.insert(membershipOverrides).values({ membershipId: m!.id, permissionKey: "conversations.view", effect: "deny" }).onConflictDoUpdate({ target: [membershipOverrides.membershipId, membershipOverrides.permissionKey], set: { effect: "deny" } });
    expect(await pushed()).toEqual(["client"]);
    // Nor can they read the preview in the app any more.
    expect(await as(u.sam, (tx) => listTeamNotifications(tx, sub, u.sam))).toEqual([]);
    await t.admin.update(membershipOverrides).set({ effect: "allow" }).where(and(eq(membershipOverrides.membershipId, m!.id), eq(membershipOverrides.permissionKey, "conversations.view")));
    expect(await as(u.sam, (tx) => listTeamNotifications(tx, sub, u.sam))).toHaveLength(1);
  });

  it("agency people who aren't on the account's team get nothing, on any channel, even as the lead's owner or assignee", async () => {
    // How it leaked: whoever adds a contact owns it, so the agency's owner owned leads in clients' accounts.
    const owned = await lead("Santosh", u.agencyOwner);
    await t.admin.update(contacts).set({ ownerUserId: u.agencyOwner }).where(eq(contacts.id, owned.contact));
    await t.admin.insert(contactAssignees).values({ agencyId, subAccountId: sub, contactId: owned.contact, userId: u.operator });
    for (const channel of ["whatsapp", "whatsapp_qr", "email", "chat", "facebook", "instagram"] as const) {
      await t.admin.delete(teamNotifications);
      await inbound(owned.conv, "Hello", channel);
      expect(await alerted(owned.conv), channel).toEqual(["client"]);
      expect(await pushed(), channel).toEqual(["client"]);
    }

    // An agency role in this one account (assigned staff) isn't being on its team either.
    await as(u.agencyOwner, async (tx) => assignStaff(tx, agencyId, u.operator, sub, await roleId("agency_staff")));
    const theirs = await lead("Vik", u.operator);
    await inbound(theirs.conv, "Hello");
    expect(await alerted(theirs.conv)).toEqual(["client"]);
    await as(u.agencyOwner, (tx) => assignStaff(tx, agencyId, u.operator, sub, null));
  });

  it("an alert already waiting for someone who isn't on the account's team is never pushed", async () => {
    const { conv } = await lead("Todkar", u.agencyOwner);
    await t.admin.insert(teamNotifications).values({ agencyId, subAccountId: sub, userId: u.agencyOwner, kind: "conversation_message", title: "Todkar · WhatsApp", body: "Hi", conversationId: conv, messageCount: 1, email: false });
    expect(await pushed()).toEqual([]);
  });

  it("an agency owner on their own account's team gets that account's messages, and only that account's", async () => {
    const own = await as(u.agencyOwner, (tx) => createSubAccount(tx, { agencyId, name: "ASR Media" }));
    await t.admin.insert(subAccountMembers).values({ subAccountId: own, agencyId, userId: u.agencyOwner, role: "admin", modules: [] });
    const ownLead = async (first: string, assignee: string | null) => {
      const s = { agencyId, subAccountId: own, userId: u.agencyOwner };
      const contact = (await as(u.agencyOwner, (tx) => createContact(tx, s, { firstName: first, phone: `+91981111${String(1000 + n++)}` }))).id;
      await t.admin.update(contacts).set({ ownerUserId: assignee }).where(eq(contacts.id, contact));
      const conv = await as(u.agencyOwner, (tx) => openConversation(tx, s, contact));
      await t.admin.update(conversations).set({ assignedUserId: null }).where(eq(conversations.id, conv));
      return conv;
    };
    // As the lead's owner.
    const mine = await ownLead("Near", u.agencyOwner);
    await inbound(mine, "Hello", "whatsapp", { subAccountId: own });
    expect(await alerted(mine)).toEqual(["agencyOwner"]);
    expect(await pushed()).toEqual(["agencyOwner"]);
    // As the Account owner: unassigned leads too.
    await t.admin.update(memberships).set({ roleId: await roleId("sub_owner") }).where(and(eq(memberships.userId, u.agencyOwner), eq(memberships.subAccountId, own)));
    const anyone = await ownLead("Zoya", null);
    await inbound(anyone, "Hello", "whatsapp", { subAccountId: own });
    expect(await alerted(anyone)).toEqual(["agencyOwner"]);
    expect(await pushed()).toEqual(["agencyOwner"]);
    // Being on one account's team says nothing about the agency's others.
    const client = await lead("Far", u.agencyOwner);
    await inbound(client.conv, "Hello");
    expect(await alerted(client.conv)).toEqual(["client"]);
    expect(await pushed()).toEqual(["client"]);
  });

  it("the agency's own alerts about a client still reach its owner: Client Hub chats and a submitted onboarding form", async () => {
    // The client writes in the Client Hub.
    const hub = await as(u.agencyOwner, (tx) => ensureCommClientConversation(tx, sub));
    const topic = pickCommTopic((await as(u.client, (tx) => getCommConversation(tx, hub)))!)!.id;
    const id = await as(u.client, (tx) => postCommMessage(tx, { topicId: topic, body: "Can we talk?" }));
    got.length = 0;
    await sendCommMessagePush(run, id, { fetch: service });
    expect(got.map((g) => endpoints.get(g.endpoint))).toContain("agencyOwner");

    // The client submits their onboarding form.
    const s = { agencyId, subAccountId: sub, userId: u.client };
    await as(u.client, (tx) => saveIntakeSection(tx, s, "business", { businessName: "Smile Dental" }));
    await as(u.client, (tx) => submitIntake(tx, s));
    expect((await as(u.agencyOwner, (tx) => listTeamNotifications(tx, sub, u.agencyOwner))).map((a) => a.kind)).toEqual(["intake_submitted"]);
    expect(await pushed()).toContain("agencyOwner");
  });

  it("an owner the lead is assigned to, every way at once, gets one", async () => {
    const { conv, contact } = await lead("Dev", u.client);
    await t.admin.update(contacts).set({ ownerUserId: u.client }).where(eq(contacts.id, contact));
    await t.admin.insert(contactAssignees).values({ agencyId, subAccountId: sub, contactId: contact, userId: u.client });
    await inbound(conv, "Hello");
    expect(await alerted(conv)).toEqual(["client"]);
    expect(await pushed()).toEqual(["client"]);
  });

  it("outgoing messages (staff, automations, AI, the mailbox) and notes tell nobody", async () => {
    const { conv } = await lead("Esha", u.sam);
    const base = { agencyId, subAccountId: sub, conversationId: conv };
    await as(u.agencyOwner, (tx) => queueMessage(tx, scope(), conv, { channel: "note", body: "Call back tomorrow" }));
    await t.admin.insert(messages).values([
      { ...base, direction: "outbound", channel: "whatsapp", body: "From Sam", sentBy: u.sam },
      { ...base, direction: "outbound", channel: "email", subject: "Welcome", body: "From an automation" },
      { ...base, direction: "outbound", channel: "chat", body: "From the AI", origin: "ai" },
      { ...base, direction: "outbound", channel: "email", body: "From the mailbox", origin: "mailbox" },
    ]);
    expect(await alerted(conv)).toEqual([]);
    expect(await pushed()).toEqual([]);
  });

  it("shows who, where and what on every channel, with a link to the conversation", async () => {
    const one = async (channel: Channel, body: string, more: Partial<typeof messages.$inferInsert> = {}) => {
      const { conv } = await lead("Farah");
      await inbound(conv, body, channel, more);
      const [row] = await t.admin.select().from(teamNotifications).where(eq(teamNotifications.conversationId, conv));
      expect(row).toMatchObject({ kind: "conversation_message", email: false, link: `/s/${sub}/conversations?c=${conv}` });
      return [row!.title, row!.body];
    };
    expect(await one("whatsapp", "Is  this\nfree?")).toEqual(["Farah · WhatsApp", "Is this free?"]);
    expect(await one("whatsapp_qr", "Hi")).toEqual(["Farah · WhatsApp", "Hi"]);
    expect(await one("email", "Long body", { subject: "Re: Quote" })).toEqual(["Farah · Email", "Re: Quote"]);
    expect(await one("chat", "Hi")).toEqual(["Farah · Chat", "Hi"]);
    expect(await one("facebook", "Hi")).toEqual(["Farah · Facebook", "Hi"]);
    expect(await one("instagram", "Hi")).toEqual(["Farah · Instagram", "Hi"]);
    expect(await one("whatsapp", "")).toEqual(["Farah · WhatsApp", "Sent a file"]);
    expect((await one("whatsapp", "x".repeat(5000)))[1]).toHaveLength(200);
  });

  it("through the real WhatsApp door: a new sender's message tells the owner; a redelivery or blocked contact doesn't", async () => {
    const [ch] = await t.admin.insert(messagingChannels).values({ agencyId, subAccountId: sub, kind: "whatsapp", address: "+919000000001", encryptedSecret: "x" }).returning();
    const receive = (id: string, body: string) => run((tx) => tx.execute(sql`select app.record_inbound_message(${ch!.id}, '919812345678', 'Gita Rao', ${body}, ${id})`));
    await receive("wamid.1", "Price?");
    await receive("wamid.1", "Price?");
    const mine = () => as(u.client, (tx) => listTeamNotifications(tx, sub, u.client));
    expect(await mine()).toMatchObject([{ title: "Gita Rao · WhatsApp", body: "Price?" }]);
    expect(await pushed()).toEqual(["client"]);
    await t.admin.update(contacts).set({ messagesBlockedAt: new Date() }).where(eq(contacts.phone, "+919812345678"));
    await receive("wamid.2", "Hello??");
    expect(await pushed()).toEqual([]);
    expect((await mine())[0]!.body).toBe("Price?");
  });

  it("groups a conversation's messages, clears them when it's opened, and starts over after", async () => {
    const { conv } = await lead("Hari", u.sam);
    const body = async () => (await as(u.sam, (tx) => listTeamNotifications(tx, sub, u.sam))).map((a) => a.body);
    await inbound(conv, "One");
    await inbound(conv, "Two");
    expect(await body()).toEqual(["2 new messages. Latest: Two"]);
    // Opened by one of the team before the push went out: read for everyone, nothing sent.
    await as(u.sam, (tx) => markConversationRead(tx, sub, conv));
    expect(await alerted(conv)).toEqual([]);
    expect(await pushed()).toEqual([]);
    await inbound(conv, "Three");
    expect(await body()).toEqual(["Three"]);
    // Dismissing is only the person's own.
    const [a] = await as(u.sam, (tx) => listTeamNotifications(tx, sub, u.sam));
    await as(u.sam, (tx) => markTeamNotificationRead(tx, sub, a!.id));
    expect(await alerted(conv)).toEqual(["client"]);
  });

  it("a busy inbox never hides the alerts that need fixing", async () => {
    await t.admin.insert(teamNotifications).values({ agencyId, subAccountId: sub, userId: u.client, kind: "whatsapp_qr_unlinked", title: "Unlinked", body: "x", createdAt: new Date(Date.now() - 3_600_000) });
    for (let i = 0; i < 7; i++) await inbound((await lead(`Lead ${i}`)).conv, "Hello");
    const list = await as(u.client, (tx) => listTeamNotifications(tx, sub, u.client));
    expect(list.map((a) => a.title)).toEqual(["Unlinked", ...[6, 5, 4, 3, 2].map((i) => `Lead ${i} · WhatsApp`)]);
  });

  it("goes out right after the webhook, high urgency, once; the tick doesn't repeat it", async () => {
    const { conv } = await lead("Isha");
    await inbound(conv, "Hello");
    got.length = 0;
    expect(await sendConversationPushes(run, { fetch: service })).toEqual({ notifications: 1, sent: 1, removed: 0 });
    expect(got).toEqual([{ endpoint: "https://fcm.googleapis.com/fcm/send/client", urgency: "high" }]);
    expect(await pushed()).toEqual([]);
  });

  it("phones with the app are targets as well", async () => {
    await as(u.sam, (tx) => registerNativeDevice(tx, { platform: "android", token: `fcm-${"a".repeat(60)}`, deviceId: "sam-phone" }));
    const { conv } = await lead("Jaya", u.sam);
    await inbound(conv, "Hello");
    const due = await run((tx) => tx.execute<{ user_id: string; tag: string; subs: { native?: boolean }[] }>(sql`select * from app.conversation_push_claim(10)`));
    const forSam = due.find((d) => d.user_id === u.sam)!;
    expect(forSam.tag).toBe(`conv-${conv}`);
    expect(forSam.subs.map((s) => !!s.native).sort()).toEqual([false, true]);
  });

  it("old mail from a sync, and a paused account's own people, get nothing", async () => {
    const { conv } = await lead("Kavya", u.sam);
    await inbound(conv, "Last week", "email", { createdAt: new Date(Date.now() - 7 * 86_400_000) });
    expect(await alerted(conv)).toEqual([]);
    await t.admin.update(subAccounts).set({ billingPausedAt: new Date(Date.now() - 1000) }).where(eq(subAccounts.id, sub));
    await inbound(conv, "Hello");
    expect(await alerted(conv)).toEqual([]);
    await t.admin.update(subAccounts).set({ billingPausedAt: null }).where(eq(subAccounts.id, sub));
  });

  it("previews stay out of the activity log, and the functions are the server's only", async () => {
    const { conv } = await lead("Lata");
    await inbound(conv, "Private");
    const [row] = await t.admin.select().from(teamNotifications).where(eq(teamNotifications.conversationId, conv));
    await t.admin.delete(teamNotifications).where(eq(teamNotifications.id, row!.id));
    expect((await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.audit_log where entity_type = 'team_notifications' and entity_id = ${row!.id}`))[0]!.n).toBe(0);
    await expect(as(u.client, (tx) => tx.execute(sql`select * from app.conversation_push_claim(10)`))).rejects.toThrow();
    await expect(as(u.client, (tx) => tx.execute(sql`select * from app.conversation_alert_recipients(${conv}::uuid)`))).rejects.toThrow();
  });
});
