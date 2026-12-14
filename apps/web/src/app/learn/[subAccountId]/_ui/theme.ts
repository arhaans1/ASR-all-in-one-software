/**
 * The member's own theme for a portal (avatar menu → Theme, docs/COURSES.md "Portal on phones"): Light, Dark or Match
 * device, kept in a cookie per portal so the server draws the page in it from the first byte. Without one, the
 * business's Branding → Theme applies.
 */
export const PORTAL_THEME_CHOICES = ["light", "dark", "system"] as const;
export type PortalThemeChoice = (typeof PORTAL_THEME_CHOICES)[number];

export const portalThemeCookie = (subAccountId: string) => `asr_pt_${subAccountId.replace(/[^0-9a-z]/gi, "").slice(0, 40)}`;

export const isPortalTheme = (v: unknown): v is PortalThemeChoice => typeof v === "string" && (PORTAL_THEME_CHOICES as readonly string[]).includes(v);
