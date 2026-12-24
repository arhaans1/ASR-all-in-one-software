"use server";

import {
  archiveCommGroup,
  archiveMyTeamChannel,
  archiveCommTopic,
  chatFileStore,
  chatFileType,
  chatUploadTarget,
  commHeartbeat,
  commPresenceLeave,
  commTopicForUpload,
  commTyping,
  commUploadedFileInput,
  COMM_FILES_PER_MESSAGE,
  createCommGroup,
  createCommTopic,
  createMyTeamChannel,
  deleteCommMessage,
  editCommMessage,
  finishChatUploads,
  getCommMessage,
  listMyTeamChannels,
  markCommRead,
  moveCommMessage,
  openCommDm,
  postCommMessage,
  reactToCommMessage,
  renameMyTeamChannel,
  setMyTeamChannelMembers,
  renameCommGroup,
  sendCommMessagePush,
  renameCommTopic,
  setCommGroupMembers,
  setCommMuted,
  UserFacingError,
  type ChatUpload,
} from "@asr/core";
import type { CommGroup, CommMessage } from "@asr/core/comm-hub-client";
import { getDatabase, withService } from "@asr/db";
import { after } from "next/server";
import { z } from "zod";
import { runDataAction, type DataResult } from "@/lib/actions";
import { sendCommWebhooksSoon } from "@/lib/comm-webhooks";
import { asUser, assertAgencySection } from "@/lib/session";

/**
 * The Communication Hub's actions (docs/COMM-HUB.md), shared by the agency's Client Hub and the client's Team Chat.
 * Everything runs as the signed-in person; the app.comm_* functions decide who may do what. Agency-only actions
 * (groups, DMs) also check the agency's "chat" section.
 */

const uuid = z.uuid();
const id = (v: unknown, what = "that") => {
  const r = uuid.safeParse(v);
  if (!r.success) throw new UserFacingError(`Couldn't find ${what}.`);
  return r.data;
};

/**
 * One-time upload addresses for files to send in a topic. Made with the server's storage keys only after the person's
 * own app.comm_can_post passed (as them, RLS); the files are checked by their bytes when the message is sent.
 */
export async function startChatUploadsAction(topicId: string, files: { name: string; type: string; size: number }[]): Promise<DataResult<(ChatUpload & { name: string; mime: string })[]>> {
  return runDataAction(async () => {
    if (!Array.isArray(files) || !files.length) throw new UserFacingError("Choose a file.");
    if (files.length > COMM_FILES_PER_MESSAGE) throw new UserFacingError(`Up to ${COMM_FILES_PER_MESSAGE} files at a time.`);
    const conv = await asUser((tx) => commTopicForUpload(tx, id(topicId, "that topic")));
    if (!conv) throw new UserFacingError("You can't send files here.");
    const store = chatFileStore();
    const out: (ChatUpload & { name: string; mime: string })[] = [];
    for (const f of files) {
      const type = chatFileType({ name: String(f?.name ?? ""), type: String(f?.type ?? ""), size: Number(f?.size ?? 0) });
      if ("problem" in type) throw new UserFacingError(type.problem);
      const target = chatUploadTarget(conv, type);
      out.push({ ...(await store.startUpload(target.bucket, target.path, type.mime)), name: String(f.name).slice(0, 200), mime: type.mime });
    }
    return out;
  }, "startChatUploads");
}

const postSchema = z.object({
  topicId: z.uuid(),
  body: z.string().max(5000),
  parentId: z.uuid().nullish(),
  alsoInTopic: z.boolean().optional(),
  mentions: z.array(z.uuid()).max(50).optional(),
  files: z.array(commUploadedFileInput).max(COMM_FILES_PER_MESSAGE).optional(),
});

/**
 * Sends a message (or a thread reply). Uploaded files are read back and checked by their bytes first. Returns the saved
 * message, read as the person (RLS), so the chat swaps its "Sending…" copy for it without waiting for the next refresh.
 * Its push goes out once the response is on its way (sendCommMessagePush, withService: app.comm_push_claim, only after
 * the person's own post went through; the every-minute tick sends anything this missed).
 */
export async function postCommMessageAction(input: z.input<typeof postSchema>): Promise<DataResult<CommMessage>> {
  return runDataAction(async () => {
    const v = postSchema.parse(input);
    const files = v.files ?? [];
    let checked: Awaited<ReturnType<typeof finishChatUploads>> = [];
    const store = files.length ? chatFileStore() : null;
    if (store) {
      const conv = await asUser((tx) => commTopicForUpload(tx, v.topicId));
      if (!conv) throw new UserFacingError("You can't send files here.");
      checked = await finishChatUploads(store, conv, files);
    }
    try {
      const saved = await asUser(async (tx) => {
        const id = await postCommMessage(tx, { topicId: v.topicId, body: v.body, parentId: v.parentId ?? null, alsoInTopic: !!v.alsoInTopic, mentions: v.mentions ?? [] }, checked);
        // A new message was never moved, so the operator-only "moved from" note doesn't come into it.
        const message = await getCommMessage(tx, id, { isOperator: false });
        if (!message) throw new UserFacingError("That didn't send. Please try again.");
        return message;
      });
      after(() => sendCommMessagePush((fn) => withService(getDatabase(), fn), saved.id).then(() => undefined));
      sendCommWebhooksSoon();
      return saved;
    } catch (error) {
      // Refused: the files go again (nothing points at them).
      if (store) await Promise.all(checked.map((f) => store.remove(f.bucket, f.storage, f.path)));
      throw error;
    }
  }, "postCommMessage");
}

export async function editCommMessageAction(messageId: string, body: string): Promise<DataResult<null>> {
  return runDataAction(async () => (await asUser((tx) => editCommMessage(tx, id(messageId, "that message"), String(body ?? ""))), null));
}
export async function deleteCommMessageAction(messageId: string): Promise<DataResult<null>> {
  return runDataAction(async () => (await asUser((tx) => deleteCommMessage(tx, id(messageId, "that message"))), null));
}
export async function moveCommMessageAction(messageId: string, toTopicId: string): Promise<DataResult<null>> {
  return runDataAction(async () => (await asUser((tx) => moveCommMessage(tx, id(messageId, "that message"), id(toTopicId, "that topic"))), null));
}
export async function markCommReadAction(topicId: string): Promise<void> {
  if (!uuid.safeParse(topicId).success) return;
  await asUser((tx) => markCommRead(tx, topicId)).catch(() => undefined);
}
/** Every 30 s while the chat is open and visible: online dots and the topic being looked at. */
export async function commHeartbeatAction(agencyId: string, topicId: string | null): Promise<void> {
  if (!uuid.safeParse(agencyId).success) return;
  await asUser((tx) => commHeartbeat(tx, agencyId, topicId && uuid.safeParse(topicId).success ? topicId : null)).catch(() => undefined);
}
/** The chat was hidden, closed or left (best effort; pushes don't depend on it). */
export async function commPresenceLeaveAction(topicId: string): Promise<void> {
  if (!uuid.safeParse(topicId).success) return;
  await asUser((tx) => commPresenceLeave(tx, topicId)).catch(() => undefined);
}
export async function commTypingAction(topicId: string): Promise<void> {
  if (!uuid.safeParse(topicId).success) return;
  await asUser((tx) => commTyping(tx, topicId)).catch(() => undefined);
}
export async function setCommMutedAction(conversationId: string, muted: boolean): Promise<DataResult<null>> {
  return runDataAction(async () => (await asUser((tx) => setCommMuted(tx, id(conversationId, "that chat"), !!muted)), null));
}

// ── Topics (the agency team in a client's chat; members in internal chats) ──────────────────────────────────────

export async function createCommTopicAction(conversationId: string, name: string): Promise<DataResult<string>> {
  return runDataAction(() => asUser((tx) => createCommTopic(tx, id(conversationId, "that chat"), String(name ?? ""))));
}
export async function renameCommTopicAction(topicId: string, name: string): Promise<DataResult<null>> {
  return runDataAction(async () => (await asUser((tx) => renameCommTopic(tx, id(topicId, "that topic"), String(name ?? ""))), null));
}
export async function archiveCommTopicAction(topicId: string, archived: boolean): Promise<DataResult<null>> {
  return runDataAction(async () => (await asUser((tx) => archiveCommTopic(tx, id(topicId, "that topic"), !!archived)), null));
}

// ── The agency's own chats ───────────────────────────────────────────────────────────────────────────────────────

export async function openCommDmAction(agencyId: string, userId: string): Promise<DataResult<string>> {
  return runDataAction(async () => {
    await assertAgencySection(id(agencyId, "that agency"), "chat");
    return asUser((tx) => openCommDm(tx, agencyId, id(userId, "that teammate")));
  });
}
export async function createCommGroupAction(agencyId: string, name: string, memberIds: string[]): Promise<DataResult<string>> {
  return runDataAction(async () => {
    await assertAgencySection(id(agencyId, "that agency"), "chat");
    return asUser((tx) => createCommGroup(tx, agencyId, String(name ?? ""), (memberIds ?? []).filter((m) => uuid.safeParse(m).success)));
  });
}
export async function updateCommGroupAction(agencyId: string, groupId: string, name: string, memberIds: string[]): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await assertAgencySection(id(agencyId, "that agency"), "chat");
    await asUser(async (tx) => {
      await renameCommGroup(tx, id(groupId, "that group"), String(name ?? ""));
      await setCommGroupMembers(tx, groupId, (memberIds ?? []).filter((m) => uuid.safeParse(m).success));
    });
    return null;
  });
}
export async function archiveCommGroupAction(agencyId: string, groupId: string, archived: boolean): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await assertAgencySection(id(agencyId, "that agency"), "chat");
    await asUser((tx) => archiveCommGroup(tx, id(groupId, "that group"), !!archived));
    return null;
  });
}

// ── My team (docs/COMM-HUB.md "My team") ─────────────────────────────────────────────────────────────────────────────
// A client account's own chats. The database refuses everyone but the account's own people, and channel changes for
// everyone but its owner and admins.

const members = (list: unknown) => z.array(z.uuid()).max(500).parse(list);

export async function createMyTeamChannelAction(subAccountId: string, name: string, memberIds: string[]): Promise<DataResult<string>> {
  return runDataAction(() => asUser((tx) => createMyTeamChannel(tx, id(subAccountId, "that account"), String(name), members(memberIds))), "createMyTeamChannel");
}
/** Every channel, archived ones too, for "Manage channels" (owner and admins). */
export async function listMyTeamChannelsAction(subAccountId: string): Promise<DataResult<CommGroup[]>> {
  return runDataAction(() => asUser((tx) => listMyTeamChannels(tx, id(subAccountId, "that account"))), "listMyTeamChannels");
}
/** The channel's name and who's in it, together: both or neither. */
export async function updateMyTeamChannelAction(channelId: string, name: string, memberIds: string[]): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const channel = id(channelId, "that channel");
    const people = members(memberIds);
    await asUser(async (tx) => {
      await renameMyTeamChannel(tx, channel, String(name));
      await setMyTeamChannelMembers(tx, channel, people);
    });
    return null;
  }, "updateMyTeamChannel");
}
export async function archiveMyTeamChannelAction(channelId: string, archived: boolean): Promise<DataResult<null>> {
  return runDataAction(async () => (await asUser((tx) => archiveMyTeamChannel(tx, id(channelId, "that channel"), archived)), null), "archiveMyTeamChannel");
}
/** One emoji, nothing else: a single picture character with its skin tone, joiners or variation mark, or a flag. */
const EMOJI = /^(?:\p{RI}\p{RI}|\p{Emoji_Presentation}|\p{Extended_Pictographic})(?:\uFE0F|\p{EMod}|\u200D\p{Extended_Pictographic})*$/u;
export async function reactToMessageAction(messageId: string, emoji: string, on: boolean): Promise<DataResult<null>> {
  return runDataAction(async () => {
    if (typeof emoji !== "string" || emoji.length > 32 || !EMOJI.test(emoji)) throw new UserFacingError("Pick an emoji.");
    await asUser((tx) => reactToCommMessage(tx, id(messageId, "that message"), emoji, !!on));
    return null;
  }, "reactToMessage");
}
