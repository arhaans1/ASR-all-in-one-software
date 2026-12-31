import type { CallTranscriptSegment } from "./comm-calls-client";

/** The meeting notetaker (docs/NOTETAKER.md): what pages and the browser share. No server code here. */

export type MeetingKind = "contact" | "client" | "internal";
export type MeetingStatus = "scheduled" | "joining" | "recording" | "ready" | "failed" | "canceled";
export type MeetingStep = "waiting" | "pending" | "processing" | "ready" | "failed";
export type SpeakerTurn = { s: number; e: number; n: string };
export type MeetingActionItem = { text: string; owner: string | null };

export type MeetingEntry = {
  id: string;
  kind: MeetingKind;
  title: string;
  contactId: string | null;
  meetUrl: string;
  startsAt: string;
  endsAt: string;
  status: MeetingStatus;
  cancelReason: "appointment" | "manual" | "calendar_off" | "access_off" | null;
  stopping: boolean;
  error: string | null;
  /** After a failed one: what the meeting's page said, and whether there's a picture of it. */
  joinDetail: string | null;
  joinShot: boolean;
  /** It follows a booking (an "Auto-record meetings" calendar). */
  auto: boolean;
  durationMs: number;
  participants: string[];
  transcriptStatus: MeetingStep;
  transcriptError: string | null;
  summaryStatus: MeetingStep;
  summaryError: string | null;
  /** The start of the summary, or of what was said. */
  snippet: string | null;
};
export type MeetingTranscript = { text: string; segments: CallTranscriptSegment[]; language: string | null; summary: string | null; actionItems: MeetingActionItem[]; decisions: string[] };
export type MeetingDetail = MeetingEntry & { transcript: MeetingTranscript | null };

/** What's set up, and whether it's on: `enabled` for this account, `hub` for the agency's Client Hub meetings (they count
 * under the agency's own account). The bot server ("none": never seen, "offline": not seen for 3 minutes), storage and speech to text. */
export type NotetakerSetup = { enabled: boolean; hub: boolean; name: string; canRename: boolean; worker: "none" | "offline" | "online"; secret: boolean; storage: boolean; speech: boolean };

export const MEETING_KIND_LABELS: Record<MeetingKind, string> = { contact: "Contact", client: "Client", internal: "Internal" };

/** Why a recording didn't happen (meeting_recordings.error), as people read it. */
export const MEETING_ERRORS: Record<string, string> = {
  no_worker: "The notetaker was offline or busy with other meetings.",
  not_admitted: "Nobody let the notetaker in. Next time, press Admit when it asks to join.",
  denied: "Someone in the meeting declined the notetaker.",
  google_blocked: "Google blocked the notetaker from joining, so nobody in the meeting saw it ask. It has to join signed in to its own Google account, best as a guest of the calendar event.",
  google_signed_out: "The notetaker's Google sign-in has ended, and Google blocked it as a guest. Its server needs a new sign-in.",
  meeting_not_found: "Google Meet says this link doesn't work. Check it and try again.",
  sign_in_required: "This meeting only lets signed-in people ask to join. Allow guests in the meeting's settings, or give the notetaker its own Google account.",
  nobody_joined: "Nobody else joined the meeting.",
  no_audio: "The recording had no sound in it.",
  upload: "The recording couldn't be stored.",
  lost: "The notetaker's server stopped during the meeting.",
  crash: "The notetaker had a problem joining this meeting.",
};
export const meetingError = (code: string | null) => (code && MEETING_ERRORS[code]) || "Something went wrong with this recording.";

/** The Meet link in what someone pasted, as the bot opens it ("meet.google.com/abc-defg-hij?authuser=0" works too). */
export function parseMeetLink(text: string): string | null {
  const m = /(?:^|[\s/("'<])meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3})(?![a-z0-9-])/i.exec(text.trim());
  return m ? `https://meet.google.com/${m[1]!.toLowerCase()}` : null;
}

export const meetingLive = (m: Pick<MeetingEntry, "status">) => m.status === "joining" || m.status === "recording";
/** Something is still going to change on its own: worth looking again soon. */
export const meetingMoving = (m: Pick<MeetingEntry, "status" | "transcriptStatus" | "summaryStatus" | "startsAt">, now = Date.now()) =>
  meetingLive(m) ||
  (m.status === "scheduled" && new Date(m.startsAt).getTime() < now + 5 * 60_000) ||
  (m.status === "ready" && [m.transcriptStatus, m.summaryStatus].some((s) => s === "pending" || s === "processing"));

/** The state in a few words, and how it should look. */
export function meetingBadge(m: MeetingEntry): { label: string; tone: "plain" | "live" | "busy" | "good" | "bad" } {
  switch (m.status) {
    case "scheduled": return { label: "Scheduled", tone: "plain" };
    case "joining": return { label: "Joining", tone: "busy" };
    case "recording": return m.stopping ? { label: "Stopping", tone: "busy" } : { label: "Recording", tone: "live" };
    case "failed": return { label: "Not recorded", tone: "bad" };
    case "canceled": return { label: "Canceled", tone: "plain" };
    case "ready":
      if (m.transcriptStatus === "pending" || m.transcriptStatus === "processing") return { label: "Transcribing", tone: "busy" };
      if (m.summaryStatus === "pending" || m.summaryStatus === "processing") return { label: "Summarizing", tone: "busy" };
      if (m.transcriptStatus === "failed") return { label: "No transcript", tone: "bad" };
      if (m.summaryStatus === "failed") return { label: "No summary", tone: "bad" };
      return { label: "Ready", tone: "good" };
  }
}

/** Where the notetaker is on (docs/NOTETAKER.md "Who may use it"), for Agency settings. */
export type NotetakerAccess = { agencyEnabled: boolean; accounts: { id: string; name: string; kind: string; enabled: boolean }[] };

/** What to tell people where the notetaker is turned off, or null. */
export function offNotice(s: NotetakerSetup, hub: boolean): { title: string; body: string } | null {
  if (s.enabled) return null;
  if (hub && s.hub) return { title: "Record a meeting is off for this client", body: "Meetings you schedule with them in the chat are still recorded: they count under your agency. An agency owner can turn it on for this client in Agency settings." };
  return { title: "The notetaker is off for this account", body: hub ? "An agency owner can turn it on in Agency settings, under Meeting notetaker." : "New meetings aren't recorded. Your agency can turn it on." };
}

/** What to tell people while something isn't set up yet, or null. */
export function setupNotice(s: NotetakerSetup): { title: string; body: string } | null {
  if (!s.secret || !s.storage) return { title: "The notetaker isn't set up yet", body: "Meetings can be scheduled, but nothing joins them until its server is connected." };
  if (s.worker === "none") return { title: "The notetaker's server hasn't connected yet", body: "Meetings can be scheduled. The notetaker joins them once its server is running." };
  if (s.worker === "offline") return { title: "The notetaker is offline", body: "Its server hasn't checked in for a few minutes. Meetings won't be recorded until it's back." };
  if (!s.speech) return { title: "Transcripts aren't set up yet", body: "Meetings are recorded and can be played. Transcripts and summaries are made once a speech key is added." };
  return null;
}
