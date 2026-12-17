"use server";

import {
  addGroupMembers,
  blockMember,
  createGroupThread,
  deleteThreadMessage,
  editThreadMessage,
  finishMessageUpload,
  leaveGroupThread,
  MESSAGE_FILES_MAX,
  messageFilePath,
  messageFileStore,
  messageMaxBytes,
  messageUploadKind,
  readThread,
  removeMessageFiles,
  reportThread,
  sendDirectMessage,
  sendMessageNotices,
  sendThreadMessage,
  setGroupRole,
  setThreadFlag,
  studentInbox,
  studentMessagePeople,
  studentThread,
  studentTierBadges,
  updateGroupThread,
  UserFacingError,
  type Inbox,
  type MemberMessageAttachment,
  type MessageFileKind,
  type MessagePerson,
  type Thread,
  type TierBadge,
} from "@asr/core";
import { z } from "zod";
import { requestOrigin, runDataAction, type DataResult } from "@/lib/actions";
import { currentStudent, portalService, portalTx, portalViewer } from "@/lib/learn";

/**
 * Messages' server actions (docs/COMMUNITY.md "Messages"). Every one starts from the signed student session for this
 * portal: reads also work in a team member's "Preview as member" (portalTx rolls them back); writes only for the member
 * themselves (currentStudent is null in a preview, so nothing a team member clicks acts as the member).
 */

const uuid = z.uuid();

async function viewer(sub: string) {
  const v = await portalViewer(sub);
  if (!v) throw new UserFacingError("Please sign in again.");
  return v;
}
async function member(sub: string) {
  const me = await currentStudent(sub);
  if (!me) throw new UserFacingError("Sign in as a member to send messages (a preview is read-only).");
  return me;
}

type Tiers = Record<string, TierBadge>;
async function tiersOf(tx: Parameters<typeof studentTierBadges>[0], sub: string, ids: (string | null | undefined)[]): Promise<Tiers> {
  const list = [...new Set(ids.filter((x): x is string => !!x))];
  return list.length ? await studentTierBadges(tx, sub, list).catch(() => ({}) as Tiers) : {};
}

/** The member's inbox and the tier badges of the people in it (live refresh). */
export async function loadInboxAction(sub: string): Promise<DataResult<{ inbox: Inbox; tiers: Tiers }>> {
  return runDataAction(async () => {
    const v = await viewer(sub);
    return portalTx(async (tx) => {
      const inbox = await studentInbox(tx, sub, v.contactId);
      if (!inbox?.enabled) throw new UserFacingError("Messages are turned off.");
      return { inbox, tiers: await tiersOf(tx, sub, inbox.threads.map((t) => t.contact_id)) };
    });
  }, "messages.inbox");
}

/** A thread: the latest messages, those changed since `after`, or the page before `before`. */
export async function loadThreadAction(sub: string, threadId: string, o: { after?: string | null; before?: string | null; tiers?: boolean } = {}): Promise<DataResult<{ thread: Thread; tiers: Tiers | null }>> {
  return runDataAction(async () => {
    const v = await viewer(sub);
    const id = uuid.parse(threadId);
    const after = o.after ? z.iso.datetime({ offset: true }).parse(o.after) : null;
    const before = o.before ? z.iso.datetime({ offset: true }).parse(o.before) : null;
    return portalTx(async (tx) => {
      const thread = await studentThread(tx, sub, v.contactId, id, { after, before });
      if (!thread) throw new UserFacingError("This conversation isn't available any more.");
      return { thread, tiers: o.tiers ? await tiersOf(tx, sub, thread.members.map((m) => m.contact_id)) : null };
    });
  }, "messages.thread");
}

/** Marks the thread read up to now (Seen for the others). A preview reads without marking. */
export async function readThreadAction(sub: string, threadId: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const me = await currentStudent(sub);
    if (!me) return null;
    await portalService((tx) => readThread(tx, sub, me, uuid.parse(threadId)));
    return null;
  }, "messages.read");
}

/** People in this portal the member can start a conversation or group with. */
export async function peopleAction(sub: string, q: string): Promise<DataResult<MessagePerson[]>> {
  return runDataAction(async () => {
    const v = await viewer(sub);
    return portalTx((tx) => studentMessagePeople(tx, sub, v.contactId, String(q ?? "").slice(0, 80)));
  }, "messages.people");
}

// ── Files ──────────────────────────────────────────────────────────────────────────────────────────────────────

const uploadInput = z.array(z.object({ name: z.string().min(1).max(300), type: z.string().max(200), size: z.number().int().min(1), voice: z.boolean().optional() })).min(1).max(MESSAGE_FILES_MAX, `Attach up to ${MESSAGE_FILES_MAX} files at once.`);
export type MessageUpload = { path: string; url: string; name: string; kind: MessageFileKind; contentType: string };

/**
 * One-time upload addresses for files the member is about to send (docs/COMMUNITY.md "Messages"), under their own
 * folder `<account>/<member>/`. The files are read back and checked when the message is sent (finishMessageUpload);
 * ones never sent are swept by the jobs tick after a day.
 */
export async function startUploadsAction(sub: string, files: z.input<typeof uploadInput>): Promise<DataResult<MessageUpload[]>> {
  return runDataAction(async () => {
    const me = await member(sub);
    const list = uploadInput.parse(files);
    const store = messageFileStore();
    const out: MessageUpload[] = [];
    for (const f of list) {
      const kind = messageUploadKind(f.name, f.type, !!f.voice);
      if (!kind) throw new UserFacingError(`"${f.name}" can't be sent. Send photos (JPG, PNG, WebP, GIF), PDF, Word, Excel, PowerPoint or audio files.`);
      if (f.size > messageMaxBytes(kind.kind)) throw new UserFacingError(`"${f.name}" is too big. Photos can be up to 10 MB and files up to 25 MB.`);
      const path = messageFilePath(sub, me, kind.ext);
      out.push({ path, url: await store.uploadUrl(path), name: f.name, kind: kind.kind, contentType: kind.contentType });
    }
    return out;
  }, "messages.uploads");
}

const doneUploads = z
  .array(z.object({ path: z.string().min(1).max(300), name: z.string().min(1).max(300), kind: z.enum(["image", "file", "voice"]), durationMs: z.number().nullish() }))
  .max(MESSAGE_FILES_MAX)
  .default([]);

/** Checks every uploaded file; if one fails, removes them all so nothing half-sent stays. */
async function finishUploads(sub: string, me: string, uploads: z.output<typeof doneUploads>): Promise<MemberMessageAttachment[]> {
  const store = messageFileStore();
  const done: MemberMessageAttachment[] = [];
  try {
    for (const u of uploads) done.push(await finishMessageUpload(store, sub, me, u));
  } catch (error) {
    await removeMessageFiles([...done.map((d) => d.key), ...uploads.map((u) => u.path)], store);
    throw error;
  }
  return done;
}

// ── Sending ────────────────────────────────────────────────────────────────────────────────────────────────────

const sendInput = z.object({
  threadId: z.uuid().nullish(),
  to: z.uuid().nullish(),
  body: z.string().max(2000, "Messages can be up to 2,000 characters.").nullish(),
  replyTo: z.uuid().nullish(),
  uploads: doneUploads,
});

/**
 * Sends a message to a thread, or to a member (`to`, starting the conversation on the first message). The email
 * notice keeps member chat's rules (app.member_message_notices: once until they read, never the text).
 */
export async function sendMessageAction(sub: string, input: z.input<typeof sendInput>): Promise<DataResult<{ threadId: string; messageId: string }>> {
  return runDataAction(async () => {
    const me = await member(sub);
    const i = sendInput.parse(input);
    const body = i.body?.trim() || null;
    if (!body && !i.uploads.length) throw new UserFacingError("Write a message or attach a file.");
    if (!i.threadId && !i.to) throw new UserFacingError("Pick who to message.");
    const files = await finishUploads(sub, me, i.uploads);
    let sent: { threadId: string; messageId: string };
    try {
      sent = await portalService(async (tx) =>
        i.threadId ? { threadId: i.threadId, messageId: await sendThreadMessage(tx, sub, me, i.threadId, { body, replyTo: i.replyTo ?? null, files }) } : await sendDirectMessage(tx, sub, me, i.to!, { body, files }),
      );
    } catch (error) {
      await removeMessageFiles(files.map((f) => f.key));
      throw error;
    }
    const origin = await requestOrigin();
    await portalService((tx) => sendMessageNotices(tx, sent.messageId, origin)).catch((error) => console.error("message notice failed", error));
    return sent;
  }, "messages.send");
}

export async function editMessageAction(sub: string, messageId: string, body: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const me = await member(sub);
    await portalService((tx) => editThreadMessage(tx, sub, me, uuid.parse(messageId), String(body ?? "")));
    return null;
  }, "messages.edit");
}

/** Deletes the member's own message ("Message deleted" for everyone) and its files. */
export async function deleteMessageAction(sub: string, messageId: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const me = await member(sub);
    const keys = await portalService((tx) => deleteThreadMessage(tx, sub, me, uuid.parse(messageId)));
    await removeMessageFiles(keys);
    return null;
  }, "messages.delete");
}

// ── The member's own settings for a thread ─────────────────────────────────────────────────────────────────────

export async function flagThreadAction(sub: string, threadId: string, what: "muted" | "pinned" | "archived", on: boolean): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const me = await member(sub);
    await portalService((tx) => setThreadFlag(tx, sub, me, uuid.parse(threadId), z.enum(["muted", "pinned", "archived"]).parse(what), on === true));
    return null;
  }, "messages.flag");
}

/** Blocks or unblocks a member (as member chat's Block: neither can message the other). */
export async function blockAction(sub: string, other: string, on: boolean): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const me = await member(sub);
    await portalService((tx) => blockMember(tx, sub, me, uuid.parse(other), on === true));
    return null;
  }, "messages.block");
}

const reportInput = z.object({ threadId: z.uuid(), messageId: z.uuid().nullish(), reason: z.string(), note: z.string().max(1000).nullish(), share: z.boolean().optional() });
export async function reportAction(sub: string, input: z.input<typeof reportInput>): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const me = await member(sub);
    const i = reportInput.parse(input);
    await portalService((tx) => reportThread(tx, sub, me, i));
    return null;
  }, "messages.report");
}

// ── Groups ─────────────────────────────────────────────────────────────────────────────────────────────────────

const photoUpload = z.object({ path: z.string().min(1).max(300), name: z.string().min(1).max(300) }).nullish();

async function groupPhoto(sub: string, me: string, photo: z.output<typeof photoUpload>) {
  if (!photo) return null;
  const done = await finishMessageUpload(messageFileStore(), sub, me, { path: photo.path, name: photo.name, kind: "image" });
  if (done.kind !== "image") {
    await removeMessageFiles([done.key]);
    throw new UserFacingError("Pick a photo for the group.");
  }
  return done.key;
}

const groupInput = z.object({ title: z.string().trim().min(1, "Name the group.").max(80, "Group names can be up to 80 characters."), members: z.array(z.uuid()).min(1).max(49), photo: photoUpload });
export async function createGroupAction(sub: string, input: z.input<typeof groupInput>): Promise<DataResult<{ threadId: string }>> {
  return runDataAction(async () => {
    const me = await member(sub);
    const i = groupInput.parse(input);
    const photoKey = await groupPhoto(sub, me, i.photo);
    try {
      return { threadId: await portalService((tx) => createGroupThread(tx, sub, me, { title: i.title, members: i.members, photoKey })) };
    } catch (error) {
      if (photoKey) await removeMessageFiles([photoKey]);
      throw error;
    }
  }, "messages.group.create");
}

const groupEdit = z.object({ title: z.string().trim().min(1).max(80).nullish(), photo: photoUpload, clearPhoto: z.boolean().optional() });
export async function updateGroupAction(sub: string, threadId: string, input: z.input<typeof groupEdit>): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const me = await member(sub);
    const id = uuid.parse(threadId);
    const i = groupEdit.parse(input);
    const photoKey = await groupPhoto(sub, me, i.photo);
    try {
      const old = await portalService((tx) => updateGroupThread(tx, sub, me, id, { title: i.title ?? null, photoKey, clearPhoto: i.clearPhoto }));
      if (old) await removeMessageFiles([old]);
    } catch (error) {
      if (photoKey) await removeMessageFiles([photoKey]);
      throw error;
    }
    return null;
  }, "messages.group.update");
}

export async function addMembersAction(sub: string, threadId: string, members: string[]): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const me = await member(sub);
    await portalService((tx) => addGroupMembers(tx, sub, me, uuid.parse(threadId), z.array(z.uuid()).min(1).max(49).parse(members)));
    return null;
  }, "messages.group.add");
}

/** Leaves a group, or (an owner or admin) removes someone from it. */
export async function leaveGroupAction(sub: string, threadId: string, who?: string | null): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const me = await member(sub);
    await portalService((tx) => leaveGroupThread(tx, sub, me, uuid.parse(threadId), who ? uuid.parse(who) : null));
    return null;
  }, "messages.group.leave");
}

export async function setRoleAction(sub: string, threadId: string, who: string, role: "admin" | "member"): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const me = await member(sub);
    await portalService((tx) => setGroupRole(tx, sub, me, uuid.parse(threadId), uuid.parse(who), z.enum(["admin", "member"]).parse(role)));
    return null;
  }, "messages.group.role");
}
