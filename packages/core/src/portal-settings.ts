import { portalSettings, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { isPermissionDenied, UserFacingError } from "./errors";
import { EMPTY_PORTAL_SETTINGS, PORTAL_FONTS, PORTAL_THEMES, type PortalFont, type PortalSettings, type PortalTheme } from "./portal-look";

export * from "./portal-look";

/**
 * The member portal's own look (docs/COURSES.md "Portal branding"): what the team set in Courses & Community → Settings →
 * Branding, and the look the portal shows, each field falling back to the brand kit, then the agency (app.portal_look).
 */

/** `portalId`: which of the account's portals (docs/MULTI-PORTAL.md); left out, its first (whose id is the account's). */
type Scope = { agencyId: string; subAccountId: string; userId: string; portalId?: string };

/** What the team set for a portal (nothing set: all empty, light theme). Read with Courses or Community (RLS). */
export async function getPortalSettings(tx: UserTx, subAccountId: string, portalId: string = subAccountId): Promise<PortalSettings> {
  const [row] = await tx
    .select()
    .from(portalSettings)
    .where(and(eq(portalSettings.subAccountId, subAccountId), eq(portalSettings.portalId, portalId)))
    .limit(1);
  if (!row) return { ...EMPTY_PORTAL_SETTINGS };
  return {
    portalName: row.portalName,
    tagline: row.tagline,
    logoUrl: row.logoUrl,
    logoDarkUrl: row.logoDarkUrl,
    iconUrl: row.iconUrl,
    coverUrl: row.coverUrl,
    welcomeBannerUrl: row.welcomeBannerUrl,
    loginBackgroundUrl: row.loginBackgroundUrl,
    ogImageUrl: row.ogImageUrl,
    brandColor: row.brandColor,
    accentColor: row.accentColor,
    defaultTheme: (PORTAL_THEMES as readonly string[]).includes(row.defaultTheme) ? (row.defaultTheme as PortalTheme) : "light",
    font: (PORTAL_FONTS as readonly string[]).includes(row.font ?? "") ? (row.font as PortalFont) : null,
    memberAlias: row.memberAlias,
    teamAlias: row.teamAlias,
    welcomeMessage: row.welcomeMessage,
    aboutPage: row.aboutPage,
    aboutText: row.aboutText,
    welcomePopup: row.welcomePopup,
    welcomeTitle: row.welcomeTitle,
    welcomeText: row.welcomeText,
    guidelines: row.guidelines,
    guidelinesUpdatedAt: row.guidelinesUpdatedAt,
    checklist: row.checklist,
  };
}

const blank = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);
const optText = (max: number, label: string) =>
  z.preprocess(blank, z.string().trim().max(max, `${label} can be up to ${max} characters`).nullable().optional());
const image = (label: string) =>
  z.preprocess(
    blank,
    z
      .string()
      .trim()
      .max(1000, `${label}: that address is too long`)
      .regex(/^https:\/\/[^\s"<>]+$/, `${label} must be an https:// image address`)
      .nullable()
      .optional(),
  );
const color = (label: string) =>
  z.preprocess(
    (v) => (typeof v === "string" ? (v.trim() === "" ? null : v.trim().toLowerCase()) : v),
    z
      .string()
      .regex(/^#[0-9a-f]{6}$/, `${label} must be a colour like #4f46e5`)
      .nullable()
      .optional(),
  );

export const portalSettingsInput = z.object({
  portalName: optText(80, "The portal name"),
  tagline: optText(160, "The tagline"),
  logoUrl: image("Logo"),
  logoDarkUrl: image("Logo for dark mode"),
  iconUrl: image("App icon"),
  coverUrl: image("Cover"),
  welcomeBannerUrl: image("Welcome banner"),
  loginBackgroundUrl: image("Sign-in background"),
  ogImageUrl: image("Link preview image"),
  brandColor: color("Brand colour"),
  accentColor: color("Accent colour"),
  defaultTheme: z.preprocess(blank, z.enum(PORTAL_THEMES, { message: "Pick light, dark or system" }).nullable().optional()),
  font: z.preprocess(blank, z.enum(PORTAL_FONTS, { message: "Pick one of the listed fonts" }).nullable().optional()),
  memberAlias: optText(40, "What you call members"),
  teamAlias: optText(40, "What you call your team"),
  welcomeMessage: optText(2000, "The welcome message"),
  aboutPage: z.boolean().optional(),
  aboutText: optText(4000, "The About text"),
  welcomePopup: z.boolean().optional(),
  welcomeTitle: optText(120, "The welcome title"),
  welcomeText: optText(2000, "The welcome text"),
  guidelines: optText(4000, "The guidelines"),
  checklist: z.boolean().optional(),
});
export type PortalSettingsInput = z.input<typeof portalSettingsInput>;

/**
 * Saves the fields given (a field left out keeps its value; empty or null clears it). Account admins only (RLS: Courses
 * or Community, and app.can_manage_sub_account).
 */
export async function savePortalSettings(tx: UserTx, scope: Scope, input: PortalSettingsInput): Promise<PortalSettings> {
  const parsed = portalSettingsInput.safeParse(input);
  if (!parsed.success) throw new UserFacingError(parsed.error.issues[0]?.message ?? "Check the branding fields");
  const changes = Object.fromEntries(Object.entries(parsed.data).filter(([, v]) => v !== undefined)) as Partial<PortalSettings>;
  if (changes.defaultTheme === null) changes.defaultTheme = "light";
  try {
    await tx
      .insert(portalSettings)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, portalId: scope.portalId ?? scope.subAccountId, ...changes })
      .onConflictDoUpdate({ target: portalSettings.portalId, set: Object.keys(changes).length ? changes : { updatedAt: sql`now()` } });
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only account admins can change the portal's branding.");
    throw error;
  }
  return getPortalSettings(tx, scope.subAccountId, scope.portalId ?? scope.subAccountId);
}

/** The look the portal shows (app.portal_look): every field after its fallbacks. Null: no such account. */
export type PortalLook = {
  name: string;
  tagline: string | null;
  logoUrl: string | null;
  logoDarkUrl: string | null;
  iconUrl: string | null;
  coverUrl: string | null;
  welcomeBannerUrl: string | null;
  loginBackgroundUrl: string | null;
  ogImageUrl: string | null;
  brandColor: string | null;
  accentColor: string | null;
  defaultTheme: PortalTheme;
  font: PortalFont | null;
  /** The portal's one custom theme as stored (docs/PORTAL-THEME.md); null: drawn from the colours above. Use effectiveTheme. */
  theme: unknown;
  memberAlias: string | null;
  teamAlias: string | null;
  welcomeMessage: string | null;
  privacyUrl: string | null;
  termsUrl: string | null;
};

type LookRow = {
  name: string;
  tagline: string | null;
  logo_url: string | null;
  logo_dark_url: string | null;
  icon_url: string | null;
  cover_url: string | null;
  welcome_banner_url: string | null;
  login_background_url: string | null;
  og_image_url: string | null;
  brand_color: string | null;
  accent_color: string | null;
  default_theme: string | null;
  font: string | null;
  theme?: unknown;
  member_alias: string | null;
  team_alias: string | null;
  welcome_message: string | null;
  privacy_url: string | null;
  terms_url: string | null;
};

/**
 * For the portal, signed in or not: run withService (app.portal_look is app_service only). fallbackOnly: the look with
 * nothing set on the Branding tab (brand kit, then agency), for the tab's preview after the person's own access check.
 */
export async function portalLook(tx: UserTx, subAccountId: string, fallbackOnly = false): Promise<PortalLook | null> {
  if (!/^[0-9a-f-]{36}$/i.test(subAccountId)) return null;
  const [row] = await tx.execute<{ l: LookRow | null }>(sql`select app.portal_look(${subAccountId}::uuid, ${fallbackOnly}) as l`);
  const l = row?.l;
  if (!l) return null;
  return {
    name: l.name,
    tagline: l.tagline,
    logoUrl: l.logo_url,
    logoDarkUrl: l.logo_dark_url,
    iconUrl: l.icon_url,
    coverUrl: l.cover_url,
    welcomeBannerUrl: l.welcome_banner_url,
    loginBackgroundUrl: l.login_background_url,
    ogImageUrl: l.og_image_url,
    brandColor: l.brand_color,
    accentColor: l.accent_color,
    defaultTheme: (PORTAL_THEMES as readonly string[]).includes(l.default_theme ?? "") ? (l.default_theme as PortalTheme) : "light",
    font: (PORTAL_FONTS as readonly string[]).includes(l.font ?? "") ? (l.font as PortalFont) : null,
    theme: l.theme ?? null,
    memberAlias: l.member_alias,
    teamAlias: l.team_alias,
    welcomeMessage: l.welcome_message,
    privacyUrl: l.privacy_url,
    termsUrl: l.terms_url,
  };
}
