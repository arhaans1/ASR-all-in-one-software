"use server";

import {
  acceptInvite,
  CALL_MAX_PEOPLE,
  addCallCandidates,
  addToCall,
  answerCall,
  callBack,
  callClient,
  callConnected,
  callIceServersFor,
  chatFileStore,
  clientChatGeneral,
  endCall,
  finishVoiceNote,
  getCall,
  getCallAvailability,
  getCallRecording,
  getWorkspaceTeam,
  joinHuddle,
  joinRoom,
  listCallbacks,
  listInvitees,
  postCommMessage,
  recordVoiceNote,
  requestCallback,
  restartCall,
  retryCallTranscript,
  saveCallSettings,
  sendCallAlert,
  setCallRecordingAuto,
  setCallStatus,
  startCall,
  setRoomCamera,
  startMyTeamCall,
  startTeamCall,
  startWorkspaceCall,
  updateCallback,
  UserFacingError,
  voiceNoteFileInput,
  voiceNoteUploadTarget,
  type CallAvailability,
  type CallbackCard,
  type CallCandidate,
  type CallInvitee,
  type CallEndDetail,
  type CallbackStatus,
  type CallSettingsInput,
  type CallStartResult,
  type CallStatus,
  type CallTranscript,
  type CallView,
  type ChatUpload,
  type IceServer,
  type GroupRingResult,
  type RingResult,
  type WorkspaceTeam,
} from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { z } from "zod";
import { runDataAction, type DataResult } from "@/lib/actions";
import { sendCommWebhooksSoon } from "@/lib/comm-webhooks";
import { kickCallTranscripts } from "@/lib/call-transcripts";
import { nativeCallDone } from "@/lib/native-app";
import { asUser, requireUser } from "@/lib/session";

/**
 * Client calls, callbacks and voice notes (docs/COMM-HUB.md "Calls, callbacks and voice notes"). Everything runs as the
 * signed-in person; the app.comm_call_* functions decide who may call whom. The one server step is the push right
 * after the person's own write went through (sendCallAlert, withService: app.comm_call_alert_claim; CLAUDE.md).
 */

const uuid = z.uuid();
const id = (v: unknown, what: string) => {
  const r = uuid.safeParse(v);
  if (!r.success) throw new UserFacingError(`Couldn't find ${what}.`);
  return r.data;
};
/** The push goes out once the response is on its way (never slows the call down). */
const alert = (kind: "call" | "room" | "callback" | "voice_note", itemId: string) =>
  after(() => sendCallAlert((fn) => withService(getDatabase(), fn), kind, itemId).then(() => undefined));

/**
 * STUN, plus TURN when the server has one: short-lived Cloudflare credentials, or the fixed TURN settings. They only
 * reach signed-in people, when they make or take a call; the Cloudflare key itself never leaves the server.
 */
export async function callIceAction(): Promise<DataResult<IceServer[]>> {
  return runDataAction(async () => {
    await requireUser();
    return callIceServersFor({
      cloudflareKeyId: process.env.CLOUDFLARE_TURN_KEY_ID,
      cloudflareKeySecret: process.env.CLOUDFLARE_TURN_KEY_SECRET,
      url: process.env.NEXT_PUBLIC_TURN_URL,
      username: process.env.TURN_USERNAME,
      credential: process.env.TURN_CREDENTIAL,
    });
  }, "callIce");
}

export async function callAvailabilityAction(subAccountId: string): Promise<DataResult<CallAvailability | null>> {
  return runDataAction(() => asUser((tx) => getCallAvailability(tx, id(subAccountId, "that account"))), "callAvailability");
}

export async function startCallAction(subAccountId: string, offer: string, calleeId: string | null = null): Promise<DataResult<CallStartResult>> {
  return runDataAction(async () => {
    const r = await asUser((tx) => startCall(tx, id(subAccountId, "that account"), String(offer ?? ""), calleeId ? id(calleeId, "that person") : null));
    if (r.ok) alert("call", r.id);
    return r;
  }, "startCall");
}

export async function callBackAction(callbackId: string, offer: string): Promise<DataResult<CallStartResult>> {
  return runDataAction(async () => {
    const r = await asUser((tx) => callBack(tx, id(callbackId, "that callback"), String(offer ?? "")));
    if (r.ok) alert("call", r.id);
    return r;
  }, "callBack");
}

export async function callClientAction(subAccountId: string, calleeId: string, offer: string): Promise<DataResult<CallStartResult>> {
  return runDataAction(async () => {
    const r = await asUser((tx) => callClient(tx, id(subAccountId, "that client"), id(calleeId, "that person"), String(offer ?? "")));
    if (r.ok) alert("call", r.id);
    return r;
  }, "callClient");
}

export async function getCallAction(callId: string): Promise<DataResult<CallView | null>> {
  return runDataAction(() => asUser((tx) => getCall(tx, id(callId, "that call"))), "getCall");
}

export async function answerCallAction(callId: string, answer: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const call = id(callId, "that call");
    const done = await nativeCallDone();
    await asUser(async (tx) => {
      await answerCall(tx, call, String(answer ?? ""));
      await done(tx, call);
    });
    return null;
  }, "answerCall");
}

const END_DETAILS: CallEndDetail[] = ["no_route", "dropped", "page_closed"];
export async function endCallAction(callId: string, reason: "missed" | "failed" | null = null, detail: CallEndDetail | null = null): Promise<DataResult<string>> {
  return runDataAction(async () => {
    const call = id(callId, "that call");
    const done = await nativeCallDone();
    return asUser(async (tx) => {
      const status = await endCall(tx, call, reason === "missed" || reason === "failed" ? reason : null, detail && END_DETAILS.includes(detail) ? detail : null);
      await done(tx, call);
      return status;
    });
  }, "endCall");
}

/** "Decline with a message": declines a call ringing for this person and posts the message in the client's chat. */
export async function declineWithMessageAction(callId: string, body: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const text = String(body ?? "").trim().slice(0, 500);
    if (!text) throw new UserFacingError("Write a message.");
    const c = await asUser((tx) => getCall(tx, id(callId, "that call")));
    if (!c || c.role !== "callee") throw new UserFacingError("Couldn't find that call.");
    if (c.status === "ringing") {
      const done = await nativeCallDone();
      await asUser(async (tx) => {
        await endCall(tx, c.id);
        await done(tx, c.id);
      });
    }
    const general = await asUser((tx) => clientChatGeneral(tx, c.subAccountId));
    if (!general) throw new UserFacingError("The call was declined, but your message couldn't be sent.");
    await asUser((tx) => postCommMessage(tx, { topicId: general.topicId, body: text }));
    sendCommWebhooksSoon();
    return null;
  }, "declineWithMessage");
}

/** ICE candidates found after this side's description went out (trickle ICE). */
export async function callCandidatesAction(callId: string, candidates: CallCandidate[]): Promise<DataResult<null>> {
  return runDataAction(async () => (await asUser((tx) => addCallCandidates(tx, id(callId, "that call"), candidates)), null), "callCandidates");
}

/** Reconnecting a dropped call: the caller's new offer (seq null), or the callee's answer to offer number `seq`. */
export async function restartCallAction(callId: string, seq: number | null, sdp: string): Promise<DataResult<number>> {
  return runDataAction(() => asUser((tx) => restartCall(tx, id(callId, "that call"), typeof seq === "number" ? seq : null, String(sdp ?? ""))), "restartCall");
}

/** The call connected; whether its audio goes through a TURN relay. */
export async function callConnectedAction(callId: string, relayed: boolean): Promise<DataResult<null>> {
  return runDataAction(async () => (await asUser((tx) => callConnected(tx, id(callId, "that call"), relayed === true)), null), "callConnected");
}

// ── Calls with more people (docs/COMM-HUB.md "Group calls, huddles and team calls") ──────────────────────────────────
// `session` is the page's own id for the call. Once on it, a page keeps up through /api/comm-calls/rooms/<id>.

/** Rings a teammate. */
export async function startTeamCallAction(agencyId: string, userId: string, session: string): Promise<DataResult<RingResult>> {
  return runDataAction(async () => {
    const r = await asUser((tx) => startTeamCall(tx, id(agencyId, "that agency"), id(userId, "that person"), id(session, "that call")));
    if (r.ok) alert("room", r.invite);
    return r;
  }, "startTeamCall");
}

/** Rings someone on your own client account (My team; the database refuses anyone else). */
export async function startMyTeamCallAction(subAccountId: string, userId: string, session: string): Promise<DataResult<RingResult>> {
  return runDataAction(async () => {
    const r = await asUser((tx) => startMyTeamCall(tx, id(subAccountId, "that account"), id(userId, "that person"), id(session, "that call")));
    if (r.ok) alert("room", r.invite);
    return r;
  }, "startMyTeamCall");
}
/** Rings one or several people on an internal workspace's team (the database refuses anyone else). */
export async function startWorkspaceCallAction(subAccountId: string, userIds: string[], session: string): Promise<DataResult<GroupRingResult>> {
  return runDataAction(async () => {
    const people = (Array.isArray(userIds) ? userIds : []).slice(0, CALL_MAX_PEOPLE).map((u) => id(u, "that person"));
    const r = await asUser((tx) => startWorkspaceCall(tx, id(subAccountId, "that account"), people, id(session, "that call")));
    if (r.ok) for (const invite of r.invites) alert("room", invite);
    return r;
  }, "startWorkspaceCall");
}
/** An internal workspace's team as it is now (who's online, who's on a call), for the open My Team menu. */
export async function workspaceTeamAction(subAccountId: string): Promise<DataResult<WorkspaceTeam | null>> {
  return runDataAction(() => asUser((tx) => getWorkspaceTeam(tx, id(subAccountId, "that account"))), "workspaceTeam");
}
/** Your camera is on or off on a My team or internal workspace call. */
export async function roomCameraAction(roomId: string, session: string, on: boolean): Promise<DataResult<null>> {
  return runDataAction(async () => (await asUser((tx) => setRoomCamera(tx, id(roomId, "that call"), id(session, "that call"), !!on)), null), "roomCamera");
}

/** Starts or joins an internal chat's huddle. */
export async function joinHuddleAction(conversationId: string, session: string): Promise<DataResult<string>> {
  return runDataAction(() => asUser((tx) => joinHuddle(tx, id(conversationId, "that chat"), id(session, "that call"))), "joinHuddle");
}

/** Whom the agency's side of a live client call can add. */
export async function callInviteesAction(callId: string | null, roomId: string | null): Promise<DataResult<CallInvitee[]>> {
  return runDataAction(() => asUser((tx) => listInvitees(tx, { callId: callId ? id(callId, "that call") : null, roomId: roomId ? id(roomId, "that call") : null })), "callInvitees");
}

/** "+ Add teammate" / "+ Add people": rings them into the live call (the database decides who may: the agency's side of a client call, anyone on an internal workspace's). */
export async function addToCallAction(callId: string | null, roomId: string | null, userId: string): Promise<DataResult<RingResult>> {
  return runDataAction(async () => {
    const r = await asUser((tx) => addToCall(tx, { callId: callId ? id(callId, "that call") : null, roomId: roomId ? id(roomId, "that call") : null }, id(userId, "that person")));
    if (r.ok) alert("room", r.invite);
    return r;
  }, "addToCall");
}

/** Picks up a ring into a team call or conference. */
export async function acceptInviteAction(inviteId: string, session: string): Promise<DataResult<string>> {
  return runDataAction(async () => {
    const invite = id(inviteId, "that call");
    const done = await nativeCallDone();
    return asUser(async (tx) => {
      const room = await acceptInvite(tx, invite, id(session, "that call"));
      await done(tx, invite);
      return room;
    });
  }, "acceptInvite");
}

/** A client call's two people move onto the conference it became. */
export async function joinRoomAction(roomId: string, session: string): Promise<DataResult<null>> {
  return runDataAction(async () => (await asUser((tx) => joinRoom(tx, id(roomId, "that call"), id(session, "that call"))), null), "joinRoom");
}

export async function requestCallbackAction(input: { subAccountId: string; preferredAt: string; note: string }): Promise<DataResult<string>> {
  return runDataAction(async () => {
    const cb = await asUser((tx) => requestCallback(tx, { subAccountId: String(input?.subAccountId ?? ""), preferredAt: String(input?.preferredAt ?? ""), note: String(input?.note ?? "") }));
    alert("callback", cb);
    sendCommWebhooksSoon();
    return cb;
  }, "requestCallback");
}

export async function updateCallbackAction(callbackId: string, status: CallbackStatus, scheduledFor: string | null = null): Promise<DataResult<null>> {
  return runDataAction(async () => (await asUser((tx) => updateCallback(tx, id(callbackId, "that callback"), status, scheduledFor)), null), "updateCallback");
}

export async function listCallbacksAction(conversationId: string): Promise<DataResult<CallbackCard[]>> {
  return runDataAction(() => asUser((tx) => listCallbacks(tx, id(conversationId, "that chat"))), "listCallbacks");
}

export async function setCallStatusAction(agencyId: string, status: CallStatus): Promise<DataResult<null>> {
  return runDataAction(async () => (await asUser((tx) => setCallStatus(tx, id(agencyId, "that agency"), status)), null), "setCallStatus");
}

export async function saveCallSettingsAction(input: CallSettingsInput): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await asUser((tx) => saveCallSettings(tx, input));
    revalidatePath(`/agency/${input.agencyId}/team`);
    return null;
  }, "saveCallSettings");
}

// ── Voice notes ──────────────────────────────────────────────────────────────────────────────────────────────────

/** A one-time address for one recording, only after the person may post in the client's chat (app.comm_can_post). */
export async function startVoiceNoteAction(subAccountId: string, mime: string): Promise<DataResult<ChatUpload & { mime: string }>> {
  return runDataAction(async () => {
    const conv = await asUser((tx) => clientChatGeneral(tx, id(subAccountId, "that account")));
    if (!conv) throw new UserFacingError("You can't send voice notes here.");
    const target = voiceNoteUploadTarget(conv, String(mime ?? ""));
    return { ...(await chatFileStore().startUpload(target.bucket, target.path, target.mime)), mime: target.mime };
  }, "startVoiceNote");
}

/** Reads the recording back, checks it by its bytes, posts it in # General (kept in the Library) and tells the Account Manager. */
export async function sendVoiceNoteAction(subAccountId: string, file: z.input<typeof voiceNoteFileInput>): Promise<DataResult<string>> {
  return runDataAction(async () => {
    const sub = id(subAccountId, "that account");
    const f = voiceNoteFileInput.parse(file);
    const conv = await asUser((tx) => clientChatGeneral(tx, sub));
    if (!conv) throw new UserFacingError("You can't send voice notes here.");
    const store = chatFileStore();
    const checked = await finishVoiceNote(store, conv, f);
    try {
      const note = await asUser(async (tx) => {
        const message = await postCommMessage(tx, { topicId: conv.topicId, body: "" }, [checked]);
        return recordVoiceNote(tx, message, f.durationMs);
      });
      if (note) alert("voice_note", note);
      sendCommWebhooksSoon();
      return note ?? "";
    } catch (error) {
      // Refused: the recording goes again (nothing points at it).
      await store.remove(checked.bucket, checked.storage, checked.path);
      throw error;
    }
  }, "sendVoiceNote");
}

// ── Call recordings (docs/COMM-HUB.md "Call recordings"): the agency's team on that client only (RLS) ──

/** A recording's whole transcript, when it's opened. */
export async function callTranscriptAction(recordingId: string): Promise<DataResult<CallTranscript | null>> {
  return runDataAction(async () => (await asUser((tx) => getCallRecording(tx, z.uuid().parse(recordingId))))?.transcript ?? null, "callTranscript");
}

/** Transcribes a failed recording again. */
export async function retryCallTranscriptAction(recordingId: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await asUser((tx) => retryCallTranscript(tx, z.uuid().parse(recordingId)));
    after(() => kickCallTranscripts());
    return null;
  }, "retryCallTranscript");
}

/** Whether client calls are recorded on their own, for the whole agency (its owner and team managers). */
export async function setCallRecordingAutoAction(agencyId: string, on: boolean): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await asUser((tx) => setCallRecordingAuto(tx, z.uuid().parse(agencyId), on === true));
    revalidatePath(`/agency/${agencyId}/chat`);
    return null;
  }, "setCallRecordingAuto");
}
