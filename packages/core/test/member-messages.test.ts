import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { contacts, memberships, subAccountMembers, withAnon, withService, withUser, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addGroupMembers,
  addMemberByEmail,
  blockMember,
  canEditMessage,
  connectEmailChannel,
  createAgency,
  createCommunity,
  createGroupThread,
  createSubAccount,
  deleteThreadMessage,
  editThreadMessage,
  ensureGeneralCommunity,
  finishMessageUpload,
  getMemberChatSettings,
  lastMessagePreview,
  leaveGroupThread,
  listMemberChatReports,
  memberChatStats,
  messageUploadKind,
  ownMessagePath,
  prepareMessageFile,
  presenceLabel,
  readThread,
  reportThread,
  resolveMemberChatReport,
  seenLabel,
  sendDirectMessage,
  sendMessageNotices,
  sendThreadMessage,
  setMemberChatSettings,
  setThreadFlag,
  sniffAudio,
  studentChatUnread,
  studentDmThread,
  studentInbox,
  studentMessageFile,
  studentMessagePeople,
  studentThread,
  updateCommunity,
  updateGroupThread,
  type MailMessage,
  type MemberMessageAttachment,
  type MessageFileStore,
  type TransportFactory,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

/** Messages (1446-1448, docs/COMMUNITY.md "Messages"): DMs, groups, read receipts, files, reports, privacy. */

let t: TestDb;
let owner: string;
let viewer: string;
let agencyId: string;
let sub: string;
let asha: string;
let ravi: string;
let meera: string;
let kiran: string;
let outsider: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>, user = owner) => withUser(t.admin, { sub: user }, fn);
// The portal's own calls: withService with the account's first portal named, as portalTx does.
const portal = <T>(fn: (tx: UserTx) => Promise<T>) =>
  withService(t.admin, async (tx) => {
    await tx.execute(sql`select set_config('app.portal_id', ${sub}, true)`);
    return fn(tx);
  });
const scope = () => ({ agencyId, subAccountId: sub, userId: owner });
const mails: MailMessage[] = [];
const transport: TransportFactory = () => ({ verify: async () => {}, sendMail: async (m) => (mails.push(m), { messageId: `<m${mails.length}@test>` }) });
const fileOf = (contact: string, kind: MemberMessageAttachment["kind"] = "image"): MemberMessageAttachment => ({
  key: `${sub}/${contact}/${crypto.randomUUID()}.webp`,
  name: "photo.webp",
  mime: "image/webp",
  size: 1234,
  kind,
  width: 10,
  height: 10,
});

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("msg-owner@example.com");
  viewer = await t.createUser("msg-viewer@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr-msg" }));
  sub = await as((tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
  await as((tx) => connectEmailChannel(tx, scope(), { address: "hi@lc.in", displayName: null, host: "smtp.test", port: 465, user: "u", password: "p" }, transport));
  await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId: sub, userId: viewer, role: "user", modules: ["community"] });
  const [m] = await t.admin.select({ id: memberships.id }).from(memberships).where(and(eq(memberships.userId, viewer), eq(memberships.subAccountId, sub)));
  await t.admin.execute(sql`insert into public.membership_overrides (membership_id, permission_key, effect) values (${m!.id}, 'community.moderate', 'deny') on conflict (membership_id, permission_key) do update set effect = 'deny'`);
  const general = (await as((tx) => ensureGeneralCommunity(tx, { agencyId, subAccountId: sub })))!;
  await t.admin.execute(sql`update communities set status = 'published' where id = ${general}`);
  const vip = await as((tx) => createCommunity(tx, scope(), "VIP circle"));
  await as((tx) => updateCommunity(tx, sub, vip, { name: "VIP circle", description: "", status: "published" }));
  asha = await as((tx) => addMemberByEmail(tx, scope(), vip, { email: "asha@example.com", name: "Asha Rao" }));
  ravi = await as((tx) => addMemberByEmail(tx, scope(), vip, { email: "ravi@example.com", name: "Ravi Kumar" }));
  meera = await as((tx) => addMemberByEmail(tx, scope(), vip, { email: "meera@example.com", name: "Meera Nair" }));
  kiran = await as((tx) => addMemberByEmail(tx, scope(), vip, { email: "kiran@example.com", name: "Kiran Das" }));
  const [o] = await t.admin.insert(contacts).values({ agencyId, subAccountId: sub, firstName: "Out", email: "out@example.com" }).returning({ id: contacts.id });
  outsider = o!.id;
}, 120_000);

afterAll(async () => {
  await t?.cleanup();
});

describe("settings", () => {
  it("starts off; admins turn it on and choose who starts groups; others can't", async () => {
    expect(await as((tx) => getMemberChatSettings(tx, sub))).toMatchObject({ enabled: false, groupMode: "everyone" });
    expect(await portal((tx) => studentInbox(tx, sub, asha))).toEqual({ enabled: false, threads: [] });
    await expect(as((tx) => setMemberChatSettings(tx, sub, { enabled: true }), viewer)).rejects.toThrow("Only admins");
    expect(await as((tx) => setMemberChatSettings(tx, sub, { enabled: true, groupMode: "team" }))).toMatchObject({ enabled: true, groupMode: "team" });
    await expect(as((tx) => setMemberChatSettings(tx, sub, { groupMode: "nobody" as never }))).rejects.toThrow();
  });
});

describe("one to one", () => {
  it("one DM per pair, unread counts, read receipts and the inbox preview", async () => {
    const first = await portal((tx) => sendDirectMessage(tx, sub, asha, ravi, { body: "  Hi Ravi!  " }));
    const again = await portal((tx) => sendDirectMessage(tx, sub, ravi, asha, { body: "Hello Asha" }));
    expect(again.threadId).toBe(first.threadId);
    expect(await portal((tx) => studentDmThread(tx, sub, asha, ravi))).toBe(first.threadId);
    const [n] = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from member_threads where kind = 'dm'`);
    expect(n!.n).toBe(1);

    const inbox = (await portal((tx) => studentInbox(tx, sub, asha)))!;
    expect(inbox.threads.map((x) => [x.title, x.unread, lastMessagePreview(x)])).toEqual([["Ravi K", 1, "Hello Asha"]]);
    expect(inbox.inbox_topic).toMatch(/^[0-9a-f]{64}$/);
    expect(await portal((tx) => studentChatUnread(tx, sub, asha))).toBe(1);

    // Ravi hasn't read Asha's reply... he sent after her, so he read hers: "Seen" under Asha's first message? No: her
    // last message is older than his reply, so the last message isn't hers.
    let thread = (await portal((tx) => studentThread(tx, sub, asha, first.threadId)))!;
    expect(thread.messages.map((m) => [m.body, m.mine])).toEqual([
      ["Hi Ravi!", true],
      ["Hello Asha", false],
    ]);
    expect(seenLabel(thread)).toBeNull();
    await portal((tx) => readThread(tx, sub, asha, first.threadId));
    expect(await portal((tx) => studentChatUnread(tx, sub, asha))).toBe(0);

    await portal((tx) => sendThreadMessage(tx, sub, asha, first.threadId, { body: "See you at the call" }));
    thread = (await portal((tx) => studentThread(tx, sub, asha, first.threadId)))!;
    expect(seenLabel(thread)).toBeNull();
    await new Promise((r) => setTimeout(r, 5));
    await portal((tx) => readThread(tx, sub, ravi, first.threadId));
    thread = (await portal((tx) => studentThread(tx, sub, asha, first.threadId)))!;
    expect(seenLabel(thread)?.label).toBe("Seen");

    // Live updates: only what changed since `after`.
    const since = (await portal((tx) => studentThread(tx, sub, asha, first.threadId, { after: new Date(Date.now() + 60_000).toISOString() })))!;
    expect(since.messages).toEqual([]);
  });

  it("not to outsiders or themselves; nothing empty or too long", async () => {
    await expect(portal((tx) => sendDirectMessage(tx, sub, asha, outsider, { body: "Hi" }))).rejects.toThrow("You can't message this member.");
    await expect(portal((tx) => sendDirectMessage(tx, sub, asha, asha, { body: "Hi" }))).rejects.toThrow("You can't message this member.");
    await expect(portal((tx) => sendDirectMessage(tx, sub, asha, ravi, { body: "   " }))).rejects.toThrow("Write a message first.");
    await expect(portal((tx) => sendDirectMessage(tx, sub, asha, ravi, { body: "x".repeat(2001) }))).rejects.toThrow("2000 characters");
    // Someone not in the thread can't read it or send to it.
    const id = (await portal((tx) => studentDmThread(tx, sub, asha, ravi)))!;
    expect(await portal((tx) => studentThread(tx, sub, meera, id))).toBeNull();
    await expect(portal((tx) => sendThreadMessage(tx, sub, meera, id, { body: "Hi" }))).rejects.toThrow("an't send messages here");
  });

  it("edits within 15 minutes, deletes own messages and hands back their files", async () => {
    const id = (await portal((tx) => studentDmThread(tx, sub, asha, ravi)))!;
    const file = fileOf(asha);
    const msg = await portal((tx) => sendThreadMessage(tx, sub, asha, id, { body: "Look", files: [file] }));
    expect(await portal((tx) => editThreadMessage(tx, sub, asha, msg, "Look at this"))).toBe(true);
    await expect(portal((tx) => editThreadMessage(tx, sub, ravi, msg, "Hacked"))).rejects.toThrow("an't edit");
    let thread = (await portal((tx) => studentThread(tx, sub, ravi, id)))!;
    const m = thread.messages.find((x) => x.id === msg)!;
    expect(m).toMatchObject({ body: "Look at this", kind: "image" });
    expect(m.edited_at).not.toBeNull();
    expect(m.files).toHaveLength(1);
    // Ravi (in the thread) can open the file; Meera (not in it) can't.
    expect(await portal((tx) => studentMessageFile(tx, sub, ravi, m.files[0]!.id))).toMatchObject({ key: file.key });
    expect(await portal((tx) => studentMessageFile(tx, sub, meera, m.files[0]!.id))).toBeNull();
    // A file key can't be reused, or taken from someone else's folder.
    await expect(portal((tx) => sendThreadMessage(tx, sub, asha, id, { files: [file] }))).rejects.toThrow("couldn't be attached");
    await expect(portal((tx) => sendThreadMessage(tx, sub, ravi, id, { files: [fileOf(asha)] }))).rejects.toThrow("couldn't be attached");

    await t.admin.execute(sql`update member_thread_messages set created_at = now() - interval '16 minutes' where id = ${msg}`);
    await expect(portal((tx) => editThreadMessage(tx, sub, asha, msg, "Later"))).rejects.toThrow("15 minutes");
    expect(await portal((tx) => deleteThreadMessage(tx, sub, asha, msg))).toEqual([file.key]);
    thread = (await portal((tx) => studentThread(tx, sub, ravi, id)))!;
    expect(thread.messages.find((x) => x.id === msg)).toMatchObject({ deleted: true, body: null, files: [] });
    expect(await portal((tx) => studentMessageFile(tx, sub, ravi, m.files[0]!.id))).toBeNull();
  });

  it("blocks stop both sides; mute leaves the badge alone", async () => {
    await portal((tx) => sendDirectMessage(tx, sub, meera, asha, { body: "Hey" }));
    expect(await portal((tx) => blockMember(tx, sub, asha, meera, true))).toBe(true);
    await expect(portal((tx) => sendDirectMessage(tx, sub, meera, asha, { body: "Hello?" }))).rejects.toThrow("an't message this member");
    const id = (await portal((tx) => studentDmThread(tx, sub, asha, meera)))!;
    expect(await portal((tx) => studentThread(tx, sub, asha, id))).toMatchObject({ can_send: false, why_not: "blocked_by_me" });
    expect(await portal((tx) => studentThread(tx, sub, meera, id))).toMatchObject({ can_send: false, why_not: "blocked_me" });
    // Blocked people aren't offered to message or add.
    expect((await portal((tx) => studentMessagePeople(tx, sub, asha))).map((p) => p.contact_id)).not.toContain(meera);
    expect(await portal((tx) => blockMember(tx, sub, asha, meera, false))).toBe(true);

    const before = (await portal((tx) => studentChatUnread(tx, sub, asha)))!;
    expect(before).toBeGreaterThan(0);
    expect(await portal((tx) => setThreadFlag(tx, sub, asha, id, "muted", true))).toBe(true);
    expect(await portal((tx) => studentChatUnread(tx, sub, asha))).toBeLessThan(before);
    expect(await portal((tx) => setThreadFlag(tx, sub, asha, id, "pinned", true))).toBe(true);
    expect((await portal((tx) => studentInbox(tx, sub, asha)))!.threads[0]).toMatchObject({ id, pinned: true, muted: true });
    expect(await portal((tx) => setThreadFlag(tx, sub, meera, id, "bogus" as never, true))).toBe(false);
  });
});

describe("groups", () => {
  let group: string;
  it("only the team starts groups in 'team' mode; everyone in 'everyone' mode; none when off", async () => {
    await expect(portal((tx) => createGroupThread(tx, sub, asha, { title: "Study buddies", members: [ravi, kiran] }))).rejects.toThrow("Only the team");
    await as((tx) => setMemberChatSettings(tx, sub, { groupMode: "off" }));
    await expect(portal((tx) => createGroupThread(tx, sub, asha, { title: "Study buddies", members: [ravi, kiran] }))).rejects.toThrow("Only the team");
    await as((tx) => setMemberChatSettings(tx, sub, { groupMode: "everyone" }));
    expect((await portal((tx) => studentInbox(tx, sub, asha)))!.can_create_group).toBe(true);
    await expect(portal((tx) => createGroupThread(tx, sub, asha, { title: " ", members: [ravi, kiran] }))).rejects.toThrow("name");
    await expect(portal((tx) => createGroupThread(tx, sub, asha, { title: "Two", members: [ravi, outsider] }))).rejects.toThrow("at least 2");
    group = await portal((tx) => createGroupThread(tx, sub, asha, { title: "Study buddies", members: [ravi, kiran, asha] }));
    const thread = (await portal((tx) => studentThread(tx, sub, kiran, group)))!;
    expect(thread).toMatchObject({ kind: "group", title: "Study buddies", role: "member", can_send: true });
    expect(thread.members.map((m) => [m.name, m.role])).toEqual([
      ["Asha R", "owner"],
      ["Kiran D", "member"],
      ["Ravi K", "member"],
    ]);
    expect(thread.messages.map((m) => [m.kind, m.body])).toEqual([["system", "Asha R started the group"]]);
  });

  it("send, Seen by N, add, remove, leave (topic changes), admins only", async () => {
    await portal((tx) => sendThreadMessage(tx, sub, asha, group, { body: "Welcome!" }));
    await new Promise((r) => setTimeout(r, 5));
    await portal((tx) => readThread(tx, sub, ravi, group));
    expect(seenLabel((await portal((tx) => studentThread(tx, sub, asha, group)))!)?.label).toBe("Seen by 1");
    await expect(portal((tx) => addGroupMembers(tx, sub, ravi, group, [meera]))).rejects.toThrow("admins can");
    expect(await portal((tx) => addGroupMembers(tx, sub, asha, group, [meera, ravi]))).toBe(1);
    await expect(portal((tx) => updateGroupThread(tx, sub, kiran, group, { title: "Mine" }))).rejects.toThrow("admins can");
    await portal((tx) => updateGroupThread(tx, sub, asha, group, { title: "Study circle" }));
    const topic = (await portal((tx) => studentThread(tx, sub, asha, group)))!.topic;
    await expect(portal((tx) => leaveGroupThread(tx, sub, kiran, group, asha))).rejects.toThrow("an't remove");
    expect(await portal((tx) => leaveGroupThread(tx, sub, asha, group, kiran))).toBe(true);
    expect(await portal((tx) => studentThread(tx, sub, kiran, group))).toBeNull();
    await expect(portal((tx) => sendThreadMessage(tx, sub, kiran, group, { body: "Still here?" }))).rejects.toThrow("an't send");
    const after = (await portal((tx) => studentThread(tx, sub, asha, group)))!;
    expect(after.topic).not.toBe(topic);
    expect(after.title).toBe("Study circle");
    expect(after.messages.filter((m) => m.kind === "system").map((m) => m.body)).toEqual([
      "Asha R started the group",
      "Asha R added Meera N",
      'Asha R renamed the group to "Study circle"',
      "Asha R removed Kiran D",
    ]);
    // The owner leaves: the longest-standing member takes over.
    expect(await portal((tx) => leaveGroupThread(tx, sub, asha, group))).toBe(true);
    const ravis = (await portal((tx) => studentThread(tx, sub, ravi, group)))!;
    expect(ravis.role).toBe("owner");
    expect((await portal((tx) => studentInbox(tx, sub, asha)))!.threads.map((x) => x.id)).not.toContain(group);
  });

  it("emails group members who aren't reading, without the message", async () => {
    await t.admin.execute(sql`update member_thread_members set last_read_at = now() - interval '1 hour', emailed_at = null where thread_id = ${group}`);
    mails.length = 0;
    const msg = await portal((tx) => sendThreadMessage(tx, sub, ravi, group, { body: "Secret plans" }));
    expect(await portal((tx) => sendMessageNotices(tx, msg, "https://app.example.com", { transport }))).toBe(1);
    expect(mails).toHaveLength(1);
    expect(mails[0]!.subject).toBe("Ravi K wrote in Study circle");
    expect(String(mails[0]!.text)).toContain(`/messages/${group}`);
    expect(String(mails[0]!.text)).not.toContain("Secret plans");
    // At most once every 6 hours.
    const next = await portal((tx) => sendThreadMessage(tx, sub, ravi, group, { body: "Again" }));
    expect(await portal((tx) => sendMessageNotices(tx, next, "https://app.example.com", { transport }))).toBe(0);
  });
});

describe("reports and the team", () => {
  it("members report; the team lists and resolves them without reading the conversation", async () => {
    const id = (await portal((tx) => studentDmThread(tx, sub, asha, ravi)))!;
    const msg = await portal((tx) => sendThreadMessage(tx, sub, ravi, id, { body: "Buy my course now!!!" }));
    await expect(portal((tx) => reportThread(tx, sub, meera, { threadId: id, reason: "spam" }))).rejects.toThrow("an't report");
    await expect(portal((tx) => reportThread(tx, sub, asha, { threadId: id, reason: "nope" }))).rejects.toThrow("Pick a reason");
    const reportId = await portal((tx) => reportThread(tx, sub, asha, { threadId: id, messageId: msg, reason: "spam", note: "Keeps selling", share: true }));
    await portal((tx) => reportThread(tx, sub, asha, { threadId: id, reason: "harassment" }));
    const list = await as((tx) => listMemberChatReports(tx, sub, { status: "open" }));
    expect(list.map((r) => [r.reason, r.reporter_name, r.reported_name, r.snapshot])).toEqual([
      ["harassment", "Asha R", "Ravi K", null],
      ["spam", "Asha R", "Ravi K", "Buy my course now!!!"],
    ]);
    // The viewer reads (community module) but can't resolve (moderation denied); the owner can.
    expect(await as((tx) => listMemberChatReports(tx, sub), viewer)).toHaveLength(2);
    await expect(as((tx) => resolveMemberChatReport(tx, reportId!, "resolved"), viewer)).rejects.toThrow("Moderate the community");
    expect(await as((tx) => resolveMemberChatReport(tx, reportId!, "resolved", "Warned them"))).toBe(true);
    expect((await as((tx) => listMemberChatReports(tx, sub, { status: "resolved" })))[0]).toMatchObject({ status: "resolved", resolution_note: "Warned them" });

    const stats = await as((tx) => memberChatStats(tx, sub));
    expect(stats.groups).toBe(1);
    expect(stats.open_reports).toBe(1);
    expect(stats.messages_7d).toBeGreaterThan(3);
    // Someone without the community module gets nothing.
    const stranger = await t.createUser("msg-stranger@example.com");
    await expect(as((tx) => memberChatStats(tx, sub), stranger)).rejects.toThrow("Community module");
    await expect(as((tx) => listMemberChatReports(tx, sub), stranger)).rejects.toThrow("Community module");
  });

  it("is private: the team can't read conversations, and anon can't touch anything", async () => {
    for (const table of ["member_threads", "member_thread_members", "member_thread_messages", "member_message_attachments", "member_inboxes"]) {
      await expect(as((tx) => tx.execute(sql.raw(`select * from public.${table}`)))).rejects.toMatchObject({ cause: { code: "42501" } });
      await expect(withAnon(t.admin, (tx) => tx.execute(sql.raw(`select * from public.${table}`)))).rejects.toMatchObject({ cause: { code: "42501" } });
    }
    await expect(withAnon(t.admin, (tx) => tx.execute(sql`select * from public.member_message_reports`))).rejects.toMatchObject({ cause: { code: "42501" } });
    await expect(as((tx) => tx.execute(sql`update public.member_message_reports set status = 'dismissed'`))).rejects.toMatchObject({ cause: { code: "42501" } });
    for (const q of [
      sql`select app.student_message_inbox(${sub}, ${asha})`,
      sql`select app.student_message_send_dm(${sub}, ${asha}, ${ravi}, 'x', '[]'::jsonb)`,
      sql`select app.student_message_file(${sub}, ${asha}, gen_random_uuid())`,
      sql`select app.member_message_notices(gen_random_uuid())`,
    ]) {
      await expect(as((tx) => tx.execute(q))).rejects.toMatchObject({ cause: { code: "42501" } });
      await expect(withAnon(t.admin, (tx) => tx.execute(q))).rejects.toMatchObject({ cause: { code: "42501" } });
    }
    await expect(withAnon(t.admin, (tx) => tx.execute(sql`select app.member_chat_stats(${sub}, null)`))).rejects.toMatchObject({ cause: { code: "42501" } });
  });

  it("members who lost access can read old conversations but not send", async () => {
    const id = (await portal((tx) => studentDmThread(tx, sub, asha, ravi)))!;
    await t.admin.execute(sql`update community_members set status = 'removed' where contact_id = ${ravi}`);
    try {
      expect(await portal((tx) => studentThread(tx, sub, asha, id))).toMatchObject({ can_send: false, why_not: "other_gone" });
      await expect(portal((tx) => sendThreadMessage(tx, sub, asha, id, { body: "Hi" }))).rejects.toThrow("an't message this member");
    } finally {
      await t.admin.execute(sql`update community_members set status = 'active' where contact_id = ${ravi}`);
    }
  });

  it("copies member chat into Messages (the migration's backfill)", async () => {
    const lo = asha < kiran ? asha : kiran;
    const hi = asha < kiran ? kiran : asha;
    const chat = crypto.randomUUID();
    await t.admin.execute(sql`insert into member_chats (id, agency_id, sub_account_id, contact_a, contact_b, a_read_at) values (${chat}, ${agencyId}, ${sub}, ${lo}, ${hi}, now())`);
    await t.admin.execute(sql`insert into member_chat_messages (agency_id, sub_account_id, chat_id, sender_contact_id, body) values (${agencyId}, ${sub}, ${chat}, ${kiran}, 'From the old chat')`);
    const migration = readFileSync(join(__dirname, "../../db/migrations/1447_member_messages_fns.sql"), "utf8");
    const backfill = migration.split("--> statement-breakpoint").filter((s) => /INSERT INTO public\.member_thread(s|_members|_messages) \(/.test(s) && /FROM public\.member_chat/.test(s));
    expect(backfill).toHaveLength(3);
    for (const statement of backfill) await t.admin.execute(sql.raw(statement));
    const thread = (await portal((tx) => studentThread(tx, sub, asha, chat)))!;
    expect(thread.messages.map((m) => m.body)).toEqual(["From the old chat"]);
    expect(await portal((tx) => studentDmThread(tx, sub, kiran, asha))).toBe(chat);
  });
});

describe("helpers", () => {
  it("previews, presence, edit window", () => {
    const base = { kind: "group" as const, last_from_me: false, last_sender: "Ravi Kumar", last_deleted: false };
    expect(lastMessagePreview({ ...base, last_body: null, last_kind: "image" })).toBe("Ravi: Photo");
    expect(lastMessagePreview({ ...base, last_body: null, last_kind: "voice", last_from_me: true })).toBe("You: Voice message");
    expect(lastMessagePreview({ ...base, last_body: null, last_kind: "text", last_deleted: true })).toBe("Message deleted");
    expect(lastMessagePreview({ ...base, last_body: "Asha added Ravi", last_kind: "system" })).toBe("Asha added Ravi");
    const now = Date.parse("2026-12-17T12:00:00Z");
    expect(presenceLabel("2026-12-17T11:59:00Z", now)).toEqual({ online: true, label: "Online" });
    expect(presenceLabel("2026-12-17T11:30:00Z", now).label).toBe("Active 30m ago");
    expect(presenceLabel("2026-12-17T09:00:00Z", now).label).toBe("Active 3h ago");
    expect(presenceLabel(null, now)).toEqual({ online: false, label: null });
    expect(canEditMessage({ mine: true, kind: "text", deleted: false, at: "2026-12-17T11:50:00Z" }, now)).toBe(true);
    expect(canEditMessage({ mine: true, kind: "text", deleted: false, at: "2026-12-17T11:40:00Z" }, now)).toBe(false);
  });

  it("upload kinds, own paths and audio sniffing", () => {
    expect(messageUploadKind("Photo.JPEG", "image/jpeg")).toEqual({ ext: "jpg", contentType: "image/jpeg", kind: "image" });
    expect(messageUploadKind("notes.pdf", "")).toMatchObject({ kind: "file", ext: "pdf" });
    expect(messageUploadKind("song.mp3", "audio/mpeg")).toMatchObject({ kind: "file", contentType: "audio/mpeg" });
    expect(messageUploadKind("run.exe", "application/octet-stream")).toBeNull();
    expect(messageUploadKind("", "audio/webm;codecs=opus", true)).toEqual({ ext: "webm", contentType: "audio/webm", kind: "voice" });
    expect(messageUploadKind("", "audio/mp4", true)).toMatchObject({ ext: "m4a" });
    const s = "11111111-1111-4111-8111-111111111111";
    const c = "22222222-2222-4222-8222-222222222222";
    expect(ownMessagePath(`${s}/${c}/33333333-3333-4333-8333-333333333333.webp`, s, c)).toBe(true);
    expect(ownMessagePath(`${s}/${c}/../x.webp`, s, c)).toBe(false);
    expect(ownMessagePath(`${s}/${s}/33333333-3333-4333-8333-333333333333.webp`, s, c)).toBe(false);
    expect(sniffAudio(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0, 0, 0, 0, 0]))).toBe("audio/webm");
    expect(sniffAudio(new TextEncoder().encode("OggS\0\0\0\0\0\0\0\0"))).toBe("audio/ogg");
    expect(sniffAudio(new TextEncoder().encode("hello world!!"))).toBeNull();
  });

  it("re-encodes photos as WebP, keeps documents, refuses anything else, and removes refused uploads", async () => {
    const sharp = (await import("sharp")).default;
    const png = await sharp({ create: { width: 40, height: 20, channels: 3, background: "#7c5cff" } }).png().toBuffer();
    const ready = await prepareMessageFile(png, "my pic.png", "image");
    expect(ready).toMatchObject({ mime: "image/webp", name: "my pic.webp", kind: "image", width: 40, height: 20 });
    const pdf = Buffer.from("%PDF-1.4\n%fake\n");
    expect(await prepareMessageFile(pdf, "notes.pdf", "file")).toMatchObject({ mime: "application/pdf", kind: "file" });
    await expect(prepareMessageFile(Buffer.from("MZ not a picture"), "run.exe", "file")).rejects.toThrow("isn't a file we can send");

    const s = "11111111-1111-4111-8111-111111111111";
    const c = "22222222-2222-4222-8222-222222222222";
    const files = new Map<string, Buffer>();
    const removed: string[] = [];
    const store: MessageFileStore = {
      put: async (p, d) => void files.set(p, d),
      get: async (p) => files.get(p) ?? null,
      uploadUrl: async (p) => `https://upload/${p}`,
      remove: async (ps) => void removed.push(...ps),
      signedUrl: async (p) => `https://signed/${p}`,
    };
    const upload = `${s}/${c}/33333333-3333-4333-8333-333333333333.png`;
    files.set(upload, png);
    const done = await finishMessageUpload(store, s, c, { path: upload, name: "my pic.png", kind: "image" });
    expect(done.key).toMatch(new RegExp(`^${s}/${c}/.+\\.webp$`));
    expect(removed).toContain(upload);
    const bad = `${s}/${c}/44444444-4444-4444-8444-444444444444.pdf`;
    files.set(bad, Buffer.from("nope"));
    await expect(finishMessageUpload(store, s, c, { path: bad, name: "x.pdf", kind: "file" })).rejects.toThrow();
    expect(removed).toContain(bad);
    await expect(finishMessageUpload(store, s, c, { path: `${s}/${s}/44444444-4444-4444-8444-444444444444.pdf`, name: "x.pdf", kind: "file" })).rejects.toThrow("didn't work");
  });
});
