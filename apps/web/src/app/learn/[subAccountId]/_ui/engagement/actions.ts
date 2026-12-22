"use server";

import {
  studentCelebrated,
  studentChallengeCheck,
  studentChallengeJoin,
  studentCheckin,
  studentEngagement,
  studentEventBeat,
  studentEventPost,
  studentEventRoom,
  studentEventRsvp,
  studentPointsLog,
  studentSetBoardPrefs,
  UserFacingError,
} from "@asr/core";
import { revalidatePath } from "next/cache";
import { portalTx, portalViewer } from "@/lib/learn";
import { sampleFor } from "@/lib/sample-member";

// The member's own engagement actions (docs/COMMUNITY.md "Points", "Event RSVPs and live rooms", "Challenges"): each
// checks the signed student session, then calls the portal's own functions (withService), which check membership again.

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const at = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
};
const problem = (error: unknown) => (error instanceof UserFacingError ? error.message : "That didn't work. Try again.");

/** Points, level and anything to celebrate, for "+N" toasts and the celebration card. */
export async function engagementPulseAction(sub: string) {
  const viewer = await portalViewer(sub);
  if (!viewer || !uuid.test(sub)) return null;
  const sample = await sampleFor(sub, viewer);
  const e = sample ? sample.engagement : await portalTx((tx) => studentEngagement(tx, sub, viewer.contactId)).catch(() => null);
  return e ? { points: e.points, level: e.level, levelName: e.level_name, levelsTotal: e.levels_total ?? 1, celebrate: e.celebrate, preview: viewer.preview } : null;
}

/** The celebration was shown: it isn't shown again. */
export async function celebratedAction(sub: string, level: number | null, badgeIds: string[]) {
  const viewer = await portalViewer(sub);
  if (!viewer || viewer.preview) return;
  const ids = badgeIds.filter((b) => uuid.test(b)).slice(0, 50);
  await portalTx((tx) => studentCelebrated(tx, sub, viewer.contactId, level && Number.isInteger(level) ? level : null, ids)).catch(() => undefined);
}

export async function checkinAction(sub: string) {
  const viewer = await portalViewer(sub);
  if (!viewer) return { error: "Sign in again to check in." };
  // The sample member's button answers like a real one's; nothing is recorded.
  const sample = await sampleFor(sub, viewer);
  if (sample) return { points: sample.engagement.rules.find((x) => x.key === "daily_check_in")?.points ?? 0, streak: (sample.engagement.streaks.checkin?.current ?? 0) + 1, new: true };
  const r = await portalTx((tx) => studentCheckin(tx, sub, viewer.contactId)).catch(() => null);
  if (!r) return { error: "That didn't work. Try again." };
  if (!r.ok) return { error: "Check-ins are off in this community." };
  return { points: r.points ?? 0, streak: r.streak ?? 1, new: !!r.new };
}

export async function pointsLogAction(sub: string, before: number | null) {
  const viewer = await portalViewer(sub);
  if (!viewer) return [];
  const sample = await sampleFor(sub, viewer);
  if (sample) return before ? [] : sample.log;
  return portalTx((tx) => studentPointsLog(tx, sub, viewer.contactId, before && Number.isInteger(before) ? before : null, 25)).catch(() => []);
}

export async function hideNameAction(sub: string, hide: boolean) {
  const viewer = await portalViewer(sub);
  if (!viewer) return { error: "Sign in again." };
  if (await sampleFor(sub, viewer)) return { ok: true };
  await portalTx((tx) => studentSetBoardPrefs(tx, sub, viewer.contactId, !!hide));
  revalidatePath(`/learn/${sub}/leaderboard`);
  return { ok: true };
}

export async function rsvpAction(sub: string, eventId: string, startsAt: string, going: boolean) {
  const viewer = await portalViewer(sub);
  const when = at(startsAt);
  if (!viewer || !uuid.test(eventId) || !when) return { error: "That event isn't available." };
  try {
    const r = await portalTx((tx) => studentEventRsvp(tx, sub, viewer.contactId, eventId, when, !!going));
    return { ok: true, going: !!going, rsvps: r.rsvps, points: r.points };
  } catch (error) {
    return { error: problem(error) };
  }
}

export async function roomPollAction(sub: string, eventId: string, startsAt: string, after: string | null) {
  const viewer = await portalViewer(sub);
  const when = at(startsAt);
  if (!viewer || !uuid.test(eventId) || !when) return null;
  return portalTx((tx) => studentEventRoom(tx, sub, viewer.contactId, eventId, when, after ? at(after) : null)).catch(() => null);
}

export async function roomPostAction(sub: string, eventId: string, startsAt: string, kind: "chat" | "question", body: string) {
  const viewer = await portalViewer(sub);
  const when = at(startsAt);
  if (!viewer || !uuid.test(eventId) || !when) return { error: "That event isn't available." };
  if (typeof body !== "string" || !body.trim()) return { error: "Write something first." };
  try {
    await portalTx((tx) => studentEventPost(tx, sub, viewer.contactId, eventId, when, kind === "question" ? "question" : "chat", body));
    return { ok: true };
  } catch (error) {
    return { error: problem(error) };
  }
}

export async function roomBeatAction(sub: string, eventId: string, startsAt: string) {
  const viewer = await portalViewer(sub);
  const when = at(startsAt);
  if (!viewer || !uuid.test(eventId) || !when) return { points: 0 };
  return portalTx((tx) => studentEventBeat(tx, sub, viewer.contactId, eventId, when)).catch(() => ({ ok: false, points: 0, seconds: 0 }));
}

export async function challengeJoinAction(sub: string, challengeId: string, join: boolean) {
  const viewer = await portalViewer(sub);
  if (!viewer || !uuid.test(challengeId)) return { error: "That challenge isn't available." };
  try {
    await portalTx((tx) => studentChallengeJoin(tx, sub, viewer.contactId, challengeId, !!join));
  } catch (error) {
    return { error: problem(error) };
  }
  revalidatePath(`/learn/${sub}/challenges/${challengeId}`);
  return { ok: true };
}

export async function challengeCheckAction(sub: string, challengeId: string, taskId: string, done: boolean, note: string | null) {
  const viewer = await portalViewer(sub);
  if (!viewer || !uuid.test(challengeId) || !uuid.test(taskId)) return { error: "That task isn't available." };
  try {
    const r = await portalTx((tx) => studentChallengeCheck(tx, sub, viewer.contactId, challengeId, taskId, !!done, typeof note === "string" ? note.slice(0, 280) : null));
    return { ok: true, ...r };
  } catch (error) {
    return { error: problem(error) };
  }
}
