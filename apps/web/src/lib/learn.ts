import "server-only";
import { isSampleMember, mergedInto, SESSION_TTL, setPortalScope, signStudentToken, studentTeamUser, verifyStudentPreviewToken, verifyStudentToken } from "@asr/core";
import { getDatabase, StandInFailed, withService, withServiceRolledBack, withStandInRolledBack, type UserTx } from "@asr/db";
import { cookies, headers } from "next/headers";
import type { NextResponse } from "next/server";
import { cache } from "react";
import { LEARN_COOKIE, LEARN_PREVIEW_BACK_COOKIE, LEARN_PREVIEW_COOKIE, PORTAL_ID_HEADER } from "@/lib/edge-routes";
import { portalCookiePaths, portalIdOf } from "@/lib/portal-base";
import { appUrl } from "@/lib/app-url";
import { sampleStandIn } from "@/lib/sample-member";
import { appUserId } from "@/lib/team-portal";

/**
 * LEARN_PREVIEW_COOKIE: "Preview as member" (docs/COURSES.md), a team member's read-only look at the portal as one
 * student. LEARN_PREVIEW_BACK_COOKIE: where "Exit preview" goes back to (a path in the team app, checked again when used).
 */
export { LEARN_COOKIE, LEARN_PREVIEW_BACK_COOKIE, LEARN_PREVIEW_COOKIE };

/**
 * Set by the portal's Sign out (docs/COURSES.md "Team in the portal"): until the person signs in again ("Continue" on the
 * sign-in page, "Open member portal" or a sign-in link), the portal doesn't sign a team member straight back in with
 * their app login, so any portal link opened after signing out shows the sign-in page. Its value is the app user who
 * signed out ("1" when none), so a different person signing in to the app on this browser isn't held back.
 */
export const LEARN_SIGNED_OUT_COOKIE = "asr_learn_out";

/**
 * Opens the 30-day student session for one portal (docs/MULTI-PORTAL.md) in this browser, after a sign-in link or a right
 * code: for the whole domain on a portal domain (`base` ""), else for the visit's own /learn/<…> path. Signing in for real
 * also ends a team member's preview here and forgets an earlier Sign out.
 */
export function openStudentSession(jar: Pick<NextResponse["cookies"], "set" | "delete">, s: { portalId: string; base: string; contactId: string; secure: boolean }) {
  jar.set(LEARN_COOKIE, signStudentToken(s.portalId, s.contactId, SESSION_TTL), {
    httpOnly: true,
    secure: s.secure,
    sameSite: "lax",
    path: s.base || "/",
    maxAge: SESSION_TTL / 1000,
  });
  for (const path of portalCookiePaths(s.portalId, s.base)) {
    jar.delete({ name: LEARN_PREVIEW_COOKIE, path });
    jar.delete({ name: LEARN_SIGNED_OUT_COOKIE, path });
  }
}

const validSub = (sub: string) => /^[0-9a-f-]{36}$/i.test(sub);

/** The student a team member is previewing this portal as, or null (a preview is for one portal, docs/MULTI-PORTAL.md). */
export async function previewStudent(subAccountId: string): Promise<string | null> {
  if (!validSub(subAccountId)) return null;
  return verifyStudentPreviewToken((await cookies()).get(LEARN_PREVIEW_COOKIE)?.value, await portalIdOf(subAccountId));
}

/**
 * The signed-in student (contact id) for this portal, or null. A session is for one portal (docs/MULTI-PORTAL.md): signing
 * in to another of the account's portals doesn't open this one. Null during a preview, so nothing a team member clicks
 * there acts as the student: every portal action starts here.
 */
export async function currentStudent(subAccountId: string): Promise<string | null> {
  if (!validSub(subAccountId)) return null;
  if (await previewStudent(subAccountId)) return null;
  const signed = verifyStudentToken((await cookies()).get(LEARN_COOKIE)?.value, await portalIdOf(subAccountId));
  const contactId = signed && (await memberNow(signed));
  return contactId && (await ownSession(subAccountId, contactId)) ? contactId : null;
}

/** When this server last saw that a contact isn't merged away, so a page doesn't ask every time. */
const notMerged = new Map<string, number>();

/**
 * Who a signed session or link is for now: a member whose contact was merged into another (docs/CONTACTS.md "Duplicates")
 * stays signed in, as the kept one. Asked at most once a minute per member; if that fails, the session stays as it is.
 */
export const memberNow = cache(async (contactId: string): Promise<string> => {
  const now = Date.now();
  if ((notMerged.get(contactId) ?? 0) > now - 60_000) return contactId;
  const id = await withService(getDatabase(), (tx) => mergedInto(tx, contactId)).catch(() => contactId);
  if (id === contactId) {
    if (notMerged.size >= 5_000) notMerged.clear();
    notMerged.set(contactId, now);
  }
  return id;
});

/**
 * A team member's own portal profile (docs/COURSES.md "Team in the portal") is a session for them only while they're
 * the one signed in to the app on this browser: once someone else signs in, the old portal session ends, and the home
 * page opens the portal as the new person. Only asked when someone is signed in to the app (members have no app login,
 * and a portal domain doesn't get the app's cookie); once per request.
 */
const ownSession = cache(async (subAccountId: string, contactId: string): Promise<boolean> => {
  const me = await appUserId();
  if (!me) return true;
  const owner = await withService(getDatabase(), (tx) => studentTeamUser(tx, subAccountId, contactId)).catch(() => null);
  return !owner || owner === me;
});

/** Who the portal pages show: the signed-in student, or the student a team member previews as (read only). */
export async function portalViewer(subAccountId: string): Promise<{ contactId: string; preview: boolean } | null> {
  const preview = await previewStudent(subAccountId);
  if (preview) return { contactId: preview, preview: true };
  const contactId = await currentStudent(subAccountId);
  return contactId ? { contactId, preview: false } : null;
}

/**
 * The portal this request is for, as the proxy named it (PORTAL_ID_HEADER, set on every visit to a portal). Without
 * it (never through the proxy), no portal: the portal's reads then find nothing rather than the whole account's.
 */
async function requestPortal(): Promise<string> {
  const id = (await headers()).get(PORTAL_ID_HEADER);
  return id && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ? id : "00000000-0000-0000-0000-000000000000";
}

/** Runs `fn` for this request's portal (app.current_portal, docs/MULTI-PORTAL.md). */
const scoped =
  <T>(fn: (tx: UserTx) => Promise<T>, portalId: string) =>
  async (tx: UserTx) => {
    await setPortalScope(tx, portalId);
    return fn(tx);
  };

/**
 * The portal pages' reads (app.student_*, withService after the signed session), kept to this request's portal. In a
 * preview they run in a transaction that's rolled back, so the team member's look leaves nothing behind (last seen,
 * notifications read). The sample member is added first, inside that same transaction (lib/sample-member.ts), so every page
 * reads it as a real buyer; if it can't be, the page shows what someone without access sees.
 */
export async function portalTx<T>(fn: (tx: UserTx) => Promise<T>): Promise<T> {
  const portalId = await requestPortal();
  const run = scoped(fn, portalId);
  const preview = (await cookies()).get(LEARN_PREVIEW_COOKIE)?.value;
  if (preview === undefined) return withService(getDatabase(), run);
  const who = verifyStudentPreviewToken(preview, portalId);
  const standIn = who && isSampleMember(who) ? await sampleStandIn(portalId) : null;
  if (standIn) {
    try {
      return await withStandInRolledBack(getDatabase(), standIn.claims, standIn.add, run);
    } catch (error) {
      if (!(error instanceof StandInFailed)) throw error;
      console.error("sample member couldn't be added to a preview", error.cause);
    }
  }
  return withServiceRolledBack(getDatabase(), run);
}

/** The portal's own writes and signed-out reads (withService, never rolled back), kept to this request's portal. */
export async function portalService<T>(fn: (tx: UserTx) => Promise<T>): Promise<T> {
  return withService(getDatabase(), scoped(fn, await requestPortal()));
}

/**
 * Where someone on the team turns member chat on (docs/COMMUNITY.md "Member chat"): Courses & Community → Settings →
 * "Let members message each other". Only for the team's own portal profile, or a team member's preview; null for
 * members. On the account's own portal domain the link goes to the app's address (APP_URL).
 */
export const chatSettingsHref = cache(async (subAccountId: string, viewer: { contactId: string; preview: boolean }, base: string): Promise<string | null> => {
  const team = viewer.preview || Boolean(await withService(getDatabase(), (tx) => studentTeamUser(tx, subAccountId, viewer.contactId)).catch(() => null));
  if (!team) return null;
  const path = `/s/${subAccountId}/learning/settings#member-chat`;
  return base === "" ? `${await appUrl()}${path}` : path;
});
