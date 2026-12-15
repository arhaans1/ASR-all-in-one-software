/**
 * The member portal's Branding fields (docs/COURSES.md "Portal branding"), safe for the browser: the Branding tab's
 * form and preview use these. Reading and saving are in portal-settings.ts.
 */

export const PORTAL_THEMES = ["light", "dark", "system"] as const;
export type PortalTheme = (typeof PORTAL_THEMES)[number];
/** Fonts the portal can use (Google Fonts); null is the app's own. The same list as the portal_settings check (0945). */
export const PORTAL_FONTS = ["Inter", "Poppins", "Montserrat", "Lato", "Open Sans", "Roboto", "Nunito", "DM Sans", "Playfair Display", "Merriweather"] as const;
export type PortalFont = (typeof PORTAL_FONTS)[number];

/** The image fields, with the size each looks best at (printed under each picker). */
export const PORTAL_IMAGES = [
  { key: "logoUrl", label: "Logo", size: "Wide logo, about 480×120 (PNG or SVG with a clear background)" },
  { key: "logoDarkUrl", label: "Logo for dark mode", size: "Same size as the logo, light coloured" },
  { key: "iconUrl", label: "App icon", size: "Square, 512×512: the browser tab and the installed app" },
  { key: "coverUrl", label: "Cover", size: "1600×500: on the sign-in page and above the courses" },
  { key: "welcomeBannerUrl", label: "Welcome banner", size: "Shown whole at the top of the Community tab; 1680×600 suits it best" },
  { key: "loginBackgroundUrl", label: "Sign-in background", size: "1920×1080, behind the sign-in box" },
  { key: "ogImageUrl", label: "Link preview image", size: "1200×630, shown when the portal link is shared" },
] as const;
export type PortalImageKey = (typeof PORTAL_IMAGES)[number]["key"];

export type PortalSettings = {
  portalName: string | null;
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
  memberAlias: string | null;
  teamAlias: string | null;
  welcomeMessage: string | null;
  /** Signed-out visitors see the About page (docs/COURSES.md "About page"). */
  aboutPage: boolean;
  aboutText: string | null;
  /** Onboarding (docs/COURSES.md "Onboarding"): the welcome pop-up, guidelines (accepted again after they change) and first-week checklist. */
  welcomePopup: boolean;
  welcomeTitle: string | null;
  welcomeText: string | null;
  guidelines: string | null;
  /** Set by the database when the guidelines change; read only. */
  guidelinesUpdatedAt: Date | null;
  checklist: boolean;
};

export const EMPTY_PORTAL_SETTINGS: PortalSettings = {
  portalName: null,
  tagline: null,
  logoUrl: null,
  logoDarkUrl: null,
  iconUrl: null,
  coverUrl: null,
  welcomeBannerUrl: null,
  loginBackgroundUrl: null,
  ogImageUrl: null,
  brandColor: null,
  accentColor: null,
  defaultTheme: "light",
  font: null,
  memberAlias: null,
  teamAlias: null,
  welcomeMessage: null,
  aboutPage: false,
  aboutText: null,
  welcomePopup: false,
  welcomeTitle: null,
  welcomeText: null,
  guidelines: null,
  guidelinesUpdatedAt: null,
  checklist: false,
};

