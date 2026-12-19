import { getMemberPortal, openTeamPortalHome, portalSlug, SESSION_TTL, signStudentToken, UserFacingError } from "@asr/core";
import { NextResponse } from "next/server";
import { LEARN_COOKIE, LEARN_PREVIEW_BACK_COOKIE, LEARN_PREVIEW_COOKIE, LEARN_SIGNED_OUT_COOKIE } from "@/lib/learn";
import { asUser } from "@/lib/session";

export const dynamic = "force-dynamic";

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const text = (body: string, status: number) => new NextResponse(body, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });

/**
 * "Open member portal" (docs/COURSES.md "Team in the portal"): signs the team member in to this account's member portal
 * as themselves (their own Team contact, with every course and the community), like a student's sign-in link does.
 * One transaction as the person (RLS): app.team_portal_contact checks Courses or Community with app.can, which also
 * refuses a paused account and a client held by the onboarding lock.
 */
async function signIn(request: Request, subAccountId: string, respond: (home: URL) => NextResponse): Promise<NextResponse> {
  if (!ID.test(subAccountId)) return text("Not found", 404);
  // ?portal=<id>: one of the account's other portals (docs/MULTI-PORTAL.md); without it, the first.
  const asked = new URL(request.url).searchParams.get("portal");
  const portalId = asked && ID.test(asked) ? asked.toLowerCase() : subAccountId;
  let opened: { contactId: string; slug: string | null } | "archived";
  try {
    opened = await asUser(async (tx) => {
      const own = await openTeamPortalHome(tx, subAccountId);
      if (portalId === subAccountId) return own;
      const portal = await getMemberPortal(tx, subAccountId, portalId);
      if (!portal) throw new UserFacingError("That community wasn't found.");
      if (portal.status !== "active") return "archived" as const;
      return { contactId: own.contactId, slug: await portalSlug(tx, portalId) };
    });
  } catch (error) {
    if (error instanceof UserFacingError) return text(error.message, 403);
    throw error;
  }
  // An archived community's portal doesn't open: the Communities tab says so, with Restore for account admins.
  if (opened === "archived") {
    if (request.method !== "GET") return text("This community is archived.", 409);
    return NextResponse.redirect(new URL(`/s/${subAccountId}/learning/communities?archived=${portalId}`, request.url));
  }
  const { contactId, slug } = opened;
  // The portal at its address name when it has one (docs/COURSES.md "Portal address"); signed in at both addresses.
  const home = new URL(`/learn/${slug ?? portalId}`, request.url);
  const res = respond(home);
  const token = signStudentToken(portalId, contactId, SESSION_TTL);
  for (const path of new Set([`/learn/${portalId}`, home.pathname])) {
    res.cookies.set(LEARN_COOKIE, token, { httpOnly: true, secure: home.protocol === "https:", sameSite: "lax", path, maxAge: SESSION_TTL / 1000 });
    // Their own portal, not a preview of someone else's.
    res.cookies.delete({ name: LEARN_PREVIEW_COOKIE, path });
    res.cookies.delete({ name: LEARN_PREVIEW_BACK_COOKIE, path });
    // Signed in again: their app login opens the portal straight away from now on.
    res.cookies.delete({ name: LEARN_SIGNED_OUT_COOKIE, path });
  }
  return res;
}

/** The button's own link (and a click without JavaScript): signs in, then on to the portal in the same tab. */
export async function GET(request: Request, { params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  return signIn(request, subAccountId, (home) => NextResponse.redirect(home));
}

/**
 * Signs in ahead of the click (the button calls this when the pointer rests on it), so the click goes straight to the
 * portal, already fetched. Only from the app's own pages (the browser's Sec-Fetch-Site).
 */
export async function POST(request: Request, { params }: { params: Promise<{ subAccountId: string }> }) {
  if (request.headers.get("sec-fetch-site") !== "same-origin") return text("Forbidden", 403);
  const { subAccountId } = await params;
  return signIn(request, subAccountId, (home) => NextResponse.json({ home: home.pathname }, { headers: { "cache-control": "no-store" } }));
}
