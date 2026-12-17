import { randomBytes } from "node:crypto";
import { contacts, memberships, subAccountMembers, withService, withUser, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addMemberByEmail,
  blockMember,
  connectEmailChannel,
  createAgency,
  createCommunity,
  createSubAccount,
  ensureGeneralCommunity,
  sendChatNotice,
  sendStudentChat,
  setMemberChat,
  studentChat,
  studentChats,
  studentChatUnread,
  updateCommunity,
  type MailMessage,
  type TransportFactory,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let viewer: string;
let agencyId: string;
let subAccountId: string;
let generalId: string;
let priya: string;
let ravi: string;
let meera: string;
let outsider: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>, user = owner) => withUser(t.admin, { sub: user }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const mails: MailMessage[] = [];
const transport: TransportFactory = () => ({ verify: async () => {}, sendMail: async (m) => (mails.push(m), { messageId: `<m${mails.length}@test>` }) });
const send = (from: string, to: string, body: string) => server((tx) => sendStudentChat(tx, subAccountId, from, to, body));

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  viewer = await t.createUser("viewer@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
  await as((tx) => connectEmailChannel(tx, scope(), { address: "hi@lc.in", displayName: null, host: "smtp.test", port: 465, user: "u", password: "p" }, transport));
  // A team member who can open Community but not change its settings.
  await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId, userId: viewer, role: "user", modules: ["community"] });
  const [m] = await t.admin.select({ id: memberships.id }).from(memberships).where(and(eq(memberships.userId, viewer), eq(memberships.subAccountId, subAccountId)));
  await t.admin.execute(sql`insert into public.membership_overrides (membership_id, permission_key, effect) values (${m!.id}, 'community.moderate', 'deny') on conflict (membership_id, permission_key) do update set effect = 'deny'`);
  generalId = (await as((tx) => ensureGeneralCommunity(tx, { agencyId, subAccountId })))!;
  await t.admin.execute(sql`update communities set status = 'published' where id = ${generalId}`);
  const vip = await as((tx) => createCommunity(tx, scope(), "VIP circle"));
  await as((tx) => updateCommunity(tx, subAccountId, vip, { name: "VIP circle", description: "", status: "published" }));
  priya = await as((tx) => addMemberByEmail(tx, scope(), vip, { email: "priya@example.com", name: "Priya Sharma" }));
  ravi = await as((tx) => addMemberByEmail(tx, scope(), vip, { email: "ravi@example.com", name: "Ravi Kumar" }));
  meera = await as((tx) => addMemberByEmail(tx, scope(), vip, { email: "meera@example.com", name: "Meera Nair" }));
  const [o] = await t.admin.insert(contacts).values({ agencyId, subAccountId, firstName: "Out", email: "out@example.com" }).returning({ id: contacts.id });
  outsider = o!.id;
});

afterAll(async () => {
  await t?.cleanup();
});

describe("member chat", () => {
  it("is off until a community admin turns it on", async () => {
    expect(await server((tx) => studentChats(tx, subAccountId, priya))).toEqual({ enabled: false, chats: [] });
    await expect(send(priya, ravi, "Hi")).rejects.toThrow("You can't message this member.");
    await expect(as((tx) => setMemberChat(tx, subAccountId, true), viewer)).rejects.toThrow("Only admins");
    await as((tx) => setMemberChat(tx, subAccountId, true));
    expect(await server((tx) => studentChats(tx, subAccountId, outsider))).toBeNull();
  });

  it("sends, lists newest first, counts unread and marks read when opened", async () => {
    await send(priya, ravi, "  Hi Ravi! How was the first session?  ");
    await send(ravi, priya, "Loved it");
    await send(meera, priya, "Are you joining the live call?");

    const list = (await server((tx) => studentChats(tx, subAccountId, priya)))!;
    expect(list.enabled).toBe(true);
    expect(list.chats.map((c) => [c.name, c.last_body, c.last_from_me, c.unread])).toEqual([
      ["Meera N", "Are you joining the live call?", false, 1],
      ["Ravi K", "Loved it", false, 1],
    ]);
    expect(await server((tx) => studentChatUnread(tx, subAccountId, priya))).toBe(2);

    const thread = (await server((tx) => studentChat(tx, subAccountId, priya, ravi)))!;
    expect(thread.other).toEqual({ contact_id: ravi, name: "Ravi K" });
    expect(thread.can_send).toBe(true);
    expect(thread.messages.map((m) => [m.body, m.mine])).toEqual([
      ["Hi Ravi! How was the first session?", true],
      ["Loved it", false],
    ]);
    expect(await server((tx) => studentChatUnread(tx, subAccountId, priya))).toBe(1);

    // One conversation per pair, whoever starts it.
    const [n] = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from member_threads where kind = 'dm'`);
    expect(n!.n).toBe(2);
    // Nobody outside the portal, nobody to themselves, nothing empty or too long.
    await expect(send(priya, outsider, "Hi")).rejects.toThrow("You can't message this member.");
    await expect(send(priya, priya, "Hi")).rejects.toThrow("You can't message this member.");
    await expect(send(priya, ravi, "   ")).rejects.toThrow("Write a message first.");
    await expect(send(priya, ravi, "x".repeat(2001))).rejects.toThrow("Messages can be up to 2000 characters.");
    expect(await server((tx) => studentChat(tx, subAccountId, priya, outsider))).toBeNull();
  });

  it("blocking stops both sides until it's lifted", async () => {
    expect(await server((tx) => blockMember(tx, subAccountId, priya, meera, true))).toBe(true);
    await expect(send(meera, priya, "Hello?")).rejects.toThrow("You can't message this member.");
    await expect(send(priya, meera, "Hello?")).rejects.toThrow("You can't message this member.");
    expect(await server((tx) => studentChat(tx, subAccountId, meera, priya))).toMatchObject({ can_send: false, blocked_me: true, blocked_by_me: false });
    expect(await server((tx) => studentChat(tx, subAccountId, priya, meera))).toMatchObject({ can_send: false, blocked_by_me: true });
    expect(await server((tx) => blockMember(tx, subAccountId, priya, meera, false))).toBe(true);
    await send(meera, priya, "Hello again");
    expect(await server((tx) => blockMember(tx, subAccountId, priya, priya, true))).toBe(false);
  });

  it("emails the other member at most every 6 hours and never while they're reading, without the message text", async () => {
    // Ravi read his chat with Priya a moment ago (sending marks it read): no email.
    const first = await send(ravi, priya, "Quick question");
    mails.length = 0;
    // Priya opened it just now too (earlier test), so she's "reading": no email.
    expect(await server((tx) => sendChatNotice(tx, first, "https://app.example.com", { transport }))).toBeNull();
    await t.admin.execute(sql`update member_thread_members set last_read_at = now() - interval '1 hour'`);
    const second = await send(ravi, priya, "Secret plans");
    expect(await server((tx) => sendChatNotice(tx, second, "https://app.example.com", { transport }))).not.toBeNull();
    expect(mails).toHaveLength(1);
    expect(mails[0]!.subject).toBe("Ravi K sent you a message");
    expect(String(mails[0]!.text)).toContain(`https://app.example.com/learn/${subAccountId}/chats/${ravi}`);
    expect(String(mails[0]!.text)).not.toContain("Secret plans");
    const third = await send(ravi, priya, "Still there?");
    expect(await server((tx) => sendChatNotice(tx, third, "https://app.example.com", { transport }))).toBeNull();
  });

  it("limits how fast a member can send", async () => {
    await t.admin.execute(sql`insert into member_thread_messages (agency_id, sub_account_id, thread_id, sender_contact_id, body)
      select c.agency_id, c.sub_account_id, c.id, ${meera}, 'spam' from member_threads c, generate_series(1, 30) where ${meera} in (c.contact_a, c.contact_b) limit 30`);
    await expect(send(meera, priya, "One more")).rejects.toThrow("too fast");
  });

  it("is private: the team can't read chats, messages or blocks", async () => {
    for (const table of ["member_chats", "member_chat_messages", "member_blocks", "member_threads", "member_thread_members", "member_thread_messages", "member_message_attachments", "member_inboxes"]) {
      await expect(as((tx) => tx.execute(sql.raw(`select * from public.${table}`)))).rejects.toMatchObject({ cause: { code: "42501" } });
    }
    for (const q of [sql`select app.student_chats(${subAccountId}, ${priya})`, sql`select app.student_send_chat(${subAccountId}, ${priya}, ${ravi}, 'x')`, sql`select app.member_chat_notice(gen_random_uuid())`]) {
      await expect(as((tx) => tx.execute(q))).rejects.toMatchObject({ cause: { code: "42501" } });
    }
    // Turning chat off hides it (conversations stay for when it's back on).
    await as((tx) => setMemberChat(tx, subAccountId, false));
    expect(await server((tx) => studentChats(tx, subAccountId, priya))).toEqual({ enabled: false, chats: [] });
    expect(await server((tx) => studentChatUnread(tx, subAccountId, priya))).toBeNull();
  });
});
