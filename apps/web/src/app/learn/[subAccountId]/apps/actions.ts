"use server";

import { appProgress, appEventProblem, appStateProblem, APP_EVENT_KEY, studentAppEvent, studentAppState, studentAppStateSet, studentEngagement, UserFacingError, type AppProgress } from "@asr/core";
import { portalTx, portalViewer } from "@/lib/learn";
import { portalSample } from "@/lib/sample-member";

// A member's mini app talking to the portal (docs/COMMUNITY.md "Mini apps"): each action checks the signed student
// session, then calls the portal's own functions (withService), which check the member, the app and its tiers again.
// In a team member's "Preview as member" nothing is kept (portalTx rolls back).

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Result<T = undefined> = { ok: true; result?: T } | { ok: false; error: string };
const fail = (error: unknown): { ok: false; error: string } => ({ ok: false, error: error instanceof UserFacingError ? error.message : "That didn't work. Try again." });
const SIGNED_OUT = { ok: false as const, error: "Sign in again to use this app." };

export async function appStateAction(sub: string, appId: string, key: string, value: unknown): Promise<Result> {
  const viewer = await portalViewer(sub);
  if (!viewer) return SIGNED_OUT;
  if (!uuid.test(sub) || !uuid.test(appId) || typeof key !== "string") return { ok: false, error: "This app isn't available." };
  const problem = appStateProblem(key, value);
  if (problem) return { ok: false, error: problem };
  try {
    await portalTx((tx) => studentAppStateSet(tx, sub, viewer.contactId, appId, key, value ?? null));
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}

export async function appStateReloadAction(sub: string, appId: string): Promise<Result<Record<string, unknown>>> {
  const viewer = await portalViewer(sub);
  if (!viewer) return SIGNED_OUT;
  if (!uuid.test(sub) || !uuid.test(appId)) return { ok: false, error: "This app isn't available." };
  const state = await portalTx((tx) => studentAppState(tx, sub, viewer.contactId, appId)).catch(() => null);
  return state ? { ok: true, result: state } : { ok: false, error: "This app isn't available." };
}

/**
 * `asrApp.getProgress()`: the signed-in member's own points, level, streak and badges, read only. Whose it is comes only
 * from the session; an app can't name a member, and there's no argument here that could. In "Preview as member" it's the
 * sample member's numbers, never the previewed person's.
 */
export async function appProgressAction(sub: string, appId: string): Promise<Result<AppProgress>> {
  const viewer = await portalViewer(sub);
  if (!viewer) return SIGNED_OUT;
  if (!uuid.test(sub) || !uuid.test(appId)) return { ok: false, error: "This app isn't available." };
  try {
    if (viewer.preview) return { ok: true, result: appProgress((await portalSample(sub)).engagement) };
    const e = await portalTx(async (tx) => ((await studentAppState(tx, sub, viewer.contactId, appId)) ? studentEngagement(tx, sub, viewer.contactId) : null));
    return e ? { ok: true, result: appProgress(e) } : { ok: false, error: "This app isn't available." };
  } catch (error) {
    return fail(error);
  }
}

export async function appEventAction(sub: string, appId: string, eventKey: string, payload: unknown): Promise<Result<{ checkin: unknown }>> {
  const viewer = await portalViewer(sub);
  if (!viewer) return SIGNED_OUT;
  if (!uuid.test(sub) || !uuid.test(appId) || typeof eventKey !== "string" || !APP_EVENT_KEY.test(eventKey)) return { ok: false, error: "This app can't send that event." };
  // The allowed list is checked again by the portal's function; here only the shape.
  const problem = appEventProblem(eventKey, payload, [eventKey]);
  if (problem) return { ok: false, error: problem };
  try {
    const r = await portalTx((tx) => studentAppEvent(tx, sub, viewer.contactId, appId, eventKey, (payload ?? {}) as Record<string, unknown>));
    return { ok: true, result: { checkin: r.checkin } };
  } catch (error) {
    return fail(error);
  }
}
