import "server-only";
import { accountMergeDetails, portalLevelLooks, railItems, type LevelLook, type RailItem, studentApps, ensurePortalCommunity, portalShell, studentGrowthNav, studentRecordings, studentChannelUnread, type PortalShellData, portalBrand, portalLook, PREVIEW_NEW_MEMBER, isPreviewStandIn, isSampleMember, SAMPLE_MEMBER_NAME, recordPortalVisit, safePortalNext, studentChatUnread, studentHome, studentOnboarding, studentNotifications, studentSpace, type PortalLook, type StudentHome, type StudentSpace } from "@asr/core";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import { portalTx, portalViewer, portalService } from "@/lib/learn";
import { brandColor } from "./brand-color";
import { effectiveTheme, isMenusOnly } from "@asr/core/portal-theme";
import { portalBase, portalHome } from "@/lib/portal-base";

/** The portal's look, plus the names the older brand read used (businessName, primaryColor). */
export type PortalBrandLook = PortalLook & { businessName: string; primaryColor: string | null };

/**
 * The client account's own look (name, logos, colours, theme, font, images, what members and the team are called, its
 * privacy and terms links), signed in or not: the sign-in page, the browser tab and icon, link previews and the portal's
 * header and footer (docs/COURSES.md "Portal branding"). Once per request; a read-only app_service call
 * (app.portal_look: Branding, then the brand kit, then the agency), never the platform's brand. Until 0946 is in a
 * database, the older app.portal_brand.
 */
export const brandFor = cache(async function brandFor(sub: string): Promise<PortalBrandLook | null> {
  if (!/^[0-9a-f-]{36}$/i.test(sub)) return null;
  const look = await portalService((tx) => portalLook(tx, sub)).catch(() => undefined);
  // A saved theme decides the colour (brand_color is kept in step with it, but the theme is the source).
  if (look) return { ...look, businessName: look.name, primaryColor: look.theme && !isMenusOnly(look.theme) ? effectiveTheme(look.theme, look).colors.primary : look.brandColor };
  if (look === null) return null;
  const brand = await portalService((tx) => portalBrand(tx, sub)).catch(() => null);
  if (!brand) return null;
  const none = { tagline: null, logoDarkUrl: null, iconUrl: null, coverUrl: null, welcomeBannerUrl: null, loginBackgroundUrl: null, ogImageUrl: null };
  return { ...none, ...brand, name: brand.businessName, brandColor: brand.primaryColor, accentColor: null, defaultTheme: "light", font: null, theme: null, memberAlias: null, teamAlias: null, welcomeMessage: null };
});

/**
 * The client account's business address (Settings → Account → Business address), for the About card under the name;
 * null without one. Once per request; a read-only app_service call (app.account_merge_details, as {{location.address}}).
 */
export const businessAddressFor = cache(async function businessAddressFor(sub: string): Promise<string | null> {
  if (!/^[0-9a-f-]{36}$/i.test(sub)) return null;
  const details = await accountMergeDetails(portalService, [sub]).catch(() => null);
  return details?.get(sub)?.address?.trim() || null;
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
    // "Preview as a new member who has nothing": no contact, so an empty profile (docs/COURSES.md "Preview as member"); the
    // sample member is found like any member (portalTx adds it), or at least has a name when it couldn't be.
    const home = preview && isPreviewStandIn(contactId) && found && !found.student ? { ...found, student: { first_name: isSampleMember(contactId) ? SAMPLE_MEMBER_NAME.first : null, email: null } } : found;
    if (!home?.student) return null;
    // Last active, active days and visits for the team's Analytics (docs/COURSES.md "Portal visits"); never in a preview.
    if (!preview) await recordPortalVisit(tx, sub, contactId);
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
    // Welcome pop-up, guidelines and first-week checklist (docs/COURSES.md "Onboarding"); never for someone with nothing. The
    // sample member gets the checklist only: closing a pop-up isn't saved, so it would be back on every page.
    const o = contactId === PREVIEW_NEW_MEMBER ? null : await studentOnboarding(tx, sub, contactId).catch(() => null);
    const onboarding = o && isSampleMember(contactId) ? { ...o, welcome: null, guidelines: null } : o;
    return { home: { ...home, unread_notifications: unread, unread_chats: unreadChats, onboarding } as Portal["home"], space };
  });
  if (!data) return null;
  // The account's own name, logo and colour, over the agency's (student_home's branding).
  const brand = await brandFor(sub);
  const home = brand
    ? { ...data.home, business_name: brand.businessName, branding: brandingOf(brand), legal: { privacyUrl: brand.privacyUrl, termsUrl: brand.termsUrl } }
    : data.home;
  return { contactId, preview, home, space: data.space, color: brandColor(home) };
});

/**
 * Like portalFor, for pages that need a signed-in member: otherwise back to the sign-in page. `next` (the page's own
 * path inside the portal, docs/COURSES.md "Share links") brings them back to it after they sign in.
 */
export async function requirePortal(sub: string, next?: string): Promise<Portal> {
  if (!/^[0-9a-f-]{36}$/i.test(sub)) notFound();
  const viewer = await portalViewer(sub);
  const portal = viewer ? await portalFor(sub, viewer.contactId, viewer.preview) : null;
  const back = safePortalNext(next);
  if (!portal) redirect(portalHome(await portalBase(sub), back ? `?next=${encodeURIComponent(back)}` : ""));
  return portal;
}

/** The look fields the portal's pages read from home.branding (null fields left out). */
export function brandingOf(brand: PortalBrandLook): NonNullable<StudentHome["branding"]> {
  const v = (x: string | null) => x ?? undefined;
  return {
    logoUrl: v(brand.logoUrl),
    primaryColor: v(brand.primaryColor),
    logoDarkUrl: v(brand.logoDarkUrl),
    accentColor: v(brand.accentColor),
    coverUrl: v(brand.coverUrl),
    welcomeBannerUrl: v(brand.welcomeBannerUrl),
    welcomeMessage: v(brand.welcomeMessage),
    tagline: v(brand.tagline),
    memberAlias: v(brand.memberAlias),
    teamAlias: v(brand.teamAlias),
  };
}

/**
 * What the portal's frame shows around every page (docs/PORTAL-THEME.md "The portal shell"): the top-bar tabs, sidebar
 * links and promo card the team published, and the member's unread posts per channel. Once per request; never blocks a
 * page (empty on failure).
 */
export const shellFor = cache(async function shellFor(sub: string): Promise<{ shell: PortalShellData; unread: Record<string, Record<string, number>> }> {
  const empty = { shell: { menu_tabs: [], promo: null, links: [] }, unread: {} };
  const viewer = await portalViewer(sub);
  if (!viewer) return empty;
  return portalTx(async (tx) => ({
    shell: await portalShell(tx, sub),
    unread: await studentChannelUnread(tx, sub, viewer.contactId),
  })).catch((error) => {
    console.error("portal shell failed", error);
    return empty;
  });
});

/**
 * Whether the portal's Recordings page is on (Engagement → Events & replays), for its link in the portal's navigation.
 * Once per request; off when signed out or if the read fails.
 */
/** Whether the community has mini apps for the member (the sidebar's Apps link; docs/COMMUNITY.md "Mini apps"). */
export const appsOnFor = cache(async function appsOnFor(sub: string): Promise<boolean> {
  const viewer = await portalViewer(sub);
  if (!viewer) return false;
  return portalTx(async (tx) => (await studentApps(tx, sub, viewer.contactId, "community")).length > 0).catch(() => false);
});

export const recordingsOnFor = cache(async function recordingsOnFor(sub: string): Promise<boolean> {
  const viewer = await portalViewer(sub);
  if (!viewer) return false;
  return portalTx(async (tx) => (await studentRecordings(tx, sub, viewer.contactId)) !== null).catch(() => false);
});

/** Whether the portal has a journey or points rewards for the member, for their links in the navigation. Once per request. */
export const growthNavFor = cache(async function growthNavFor(sub: string): Promise<{ journey: boolean; rewards: boolean }> {
  const off = { journey: false, rewards: false };
  const viewer = await portalViewer(sub);
  if (!viewer) return off;
  return portalTx((tx) => studentGrowthNav(tx, sub, viewer.contactId)).catch(() => off);
});

/**
 * The portal's levels as they look (names, icons, badges) and its right rail's boxes, for badges beside names and the
 * feed's rail. Once per request; never blocks a page (no badges, the rail in its default order, on failure).
 */
export const levelLooksFor = cache(async function levelLooksFor(sub: string): Promise<{ levels: LevelLook[]; rail: RailItem[] }> {
  return portalTx((tx) => portalLevelLooks(tx, sub)).catch((error) => {
    console.error("portal levels failed", error);
    return { levels: [], rail: railItems(null) };
  });
});
