import "server-only";
import { ensurePortalCommunity, portalBrand, PREVIEW_NEW_MEMBER, studentChatUnread, studentHome, studentNotifications, studentSpace, type PortalBrand, type StudentHome, type StudentSpace } from "@asr/core";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import { getDatabase, withService } from "@asr/db";
import { portalTx, portalViewer } from "@/lib/learn";
import { brandColor } from "./shell";

/**
 * The client account's own brand (name, logo, main colour, its privacy and terms links), signed in or not: the sign-in
 * page, the browser tab and icon, and the portal's header and footer (docs/COURSES.md "Portal branding"). Once per
 * request; a read-only app_service call (app.portal_brand), never the agency's or the platform's brand.
 */
export const brandFor = cache(async function brandFor(sub: string): Promise<PortalBrand | null> {
  if (!/^[0-9a-f-]{36}$/i.test(sub)) return null;
  return withService(getDatabase(), (tx) => portalBrand(tx, sub)).catch(() => null);
});

export type Portal = {
  contactId: string;
  /** A team member's read-only preview (docs/COURSES.md "Preview as member"). */
  preview: boolean;
  home: StudentHome & { student: NonNullable<StudentHome["student"]> };
  space: StudentSpace;
  color: string;
};

/**
 * The signed-in member's home and space (main community, every group and course, locked or not). Once per request: the
 * layout's title (the business's name) and the page share it.
 */
export const portalFor = cache(async function portalFor(sub: string, contactId: string, preview = false): Promise<Portal | null> {
  const data = await portalTx(async (tx) => {
    const found = await studentHome(tx, sub, contactId);
    // "Preview as a new member who has nothing": no contact, so an empty profile (docs/COURSES.md "Preview as member").
    const home = preview && contactId === PREVIEW_NEW_MEMBER && found ? { ...found, student: { first_name: null, email: null } } : found;
    if (!home?.student) return null;
    let space = await studentSpace(tx, sub, contactId);
    // Members land in the main community, so make it if the team hasn't opened Community yet.
    if (!space.general && (space.courses.some((c) => c.access) || space.groups.some((g) => g.access))) {
      await ensurePortalCommunity(tx, sub);
      space = await studentSpace(tx, sub, contactId);
    }
    // The bell's count; a failure here never blocks the portal.
    const unread = await studentNotifications(tx, sub, contactId).then((n) => n.unread).catch(() => 0);
    // Member chat: the Chats tab and its badge (null: chat is off).
    const unreadChats = await studentChatUnread(tx, sub, contactId).catch(() => null);
    return { home: { ...home, unread_notifications: unread, unread_chats: unreadChats } as Portal["home"], space };
  });
  if (!data) return null;
  // The account's own name, logo and colour, over the agency's (student_home's branding).
  const brand = await brandFor(sub);
  const home = brand
    ? { ...data.home, business_name: brand.businessName, branding: { logoUrl: brand.logoUrl ?? undefined, primaryColor: brand.primaryColor ?? undefined }, legal: { privacyUrl: brand.privacyUrl, termsUrl: brand.termsUrl } }
    : data.home;
  return { contactId, preview, home, space: data.space, color: brandColor(home) };
});

/** Like portalFor, for pages that need a signed-in member: otherwise back to the sign-in page. */
export async function requirePortal(sub: string): Promise<Portal> {
  if (!/^[0-9a-f-]{36}$/i.test(sub)) notFound();
  const viewer = await portalViewer(sub);
  const portal = viewer ? await portalFor(sub, viewer.contactId, viewer.preview) : null;
  if (!portal) redirect(`/learn/${sub}`);
  return portal;
}
