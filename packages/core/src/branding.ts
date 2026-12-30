import { agencies, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { textArray } from "./contacts";
import { isPermissionDenied, UserFacingError } from "./errors";

export const DEFAULT_BRAND_COLOR = "#2563eb";
export const LOGO_MAX_BYTES = 1024 * 1024;
export const LOGO_TYPES = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" } as const;

/** WCAG contrast ratio of a hex colour against white (buttons use white text on the brand colour). */
export function contrastWithWhite(hex: string): number {
  const n = Number.parseInt(hex.slice(1), 16);
  const channel = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const lum = 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
  return 1.05 / (lum + 0.05);
}

export const agencySettingsInput = z.object({
  name: z.string().trim().min(2, "Agency name is too short").max(100),
  primaryColor: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^#[0-9a-f]{6}$/, "Pick a colour like #2563eb")
    .refine((c) => contrastWithWhite(c) >= 3, "That colour is too light for white button text. Pick a darker shade."),
});

function rethrow(error: unknown): never {
  if (isPermissionDenied(error)) throw new UserFacingError("Only agency owners can change these settings.");
  throw error;
}

/** Update the agency's name and brand colour (owners and super admins only, enforced by RLS). */
export async function updateAgencySettings(tx: UserTx, agencyId: string, input: z.input<typeof agencySettingsInput>) {
  const { name, primaryColor } = agencySettingsInput.parse(input);
  try {
    const rows = await tx
      .update(agencies)
      .set({ name, branding: sql`${agencies.branding} || ${JSON.stringify({ primaryColor })}::jsonb` })
      .where(eq(agencies.id, agencyId))
      .returning({ id: agencies.id });
    if (rows.length === 0) throw new UserFacingError("Only agency owners can change these settings.");
  } catch (error) {
    rethrow(error);
  }
}

export const onboardingSettingsInput = z.object({
  metaBusinessId: z.string().trim().regex(/^(\d{6,20})?$/, "A Meta Business ID is a number, e.g. 510878439923195"),
  welcomeVideoUrl: z.string().trim().max(1000).refine((v) => v === "" || /^https:\/\//.test(v), "Use a full https:// link"),
  /** Optional extra Meta access instructions and a how-to video for the client's Meta step. */
  metaInstructions: z.string().trim().max(1000, "Meta instructions can be up to 1,000 characters").optional(),
  metaVideoUrl: z.string().trim().max(1000).refine((v) => v === "" || /^https:\/\//.test(v), "Use a full https:// link for the Meta video").optional(),
});

/** The agency's client-onboarding settings (owners only, enforced by RLS). Empty values are removed. */
export async function updateOnboardingSettings(tx: UserTx, agencyId: string, input: z.input<typeof onboardingSettingsInput>) {
  const v = onboardingSettingsInput.parse(input);
  const set = Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined && x !== ""));
  const unset = Object.keys(v).filter((k) => v[k as keyof typeof v] === "");
  try {
    const rows = await tx
      .update(agencies)
      .set({ branding: sql`(${agencies.branding} - ${textArray(unset)}) || ${JSON.stringify(set)}::jsonb` })
      .where(eq(agencies.id, agencyId))
      .returning({ id: agencies.id });
    if (rows.length === 0) throw new UserFacingError("Only agency owners can change these settings.");
  } catch (error) {
    rethrow(error);
  }
}

/** Client-onboarding values from an agency's branding settings. */
export function onboardingSettings(branding: Record<string, unknown> | null | undefined) {
  const id = typeof branding?.metaBusinessId === "string" && /^\d{6,20}$/.test(branding.metaBusinessId) ? branding.metaBusinessId : null;
  const video = typeof branding?.welcomeVideoUrl === "string" && /^https:\/\//.test(branding.welcomeVideoUrl) ? branding.welcomeVideoUrl : null;
  const instructions = typeof branding?.metaInstructions === "string" && branding.metaInstructions.trim() ? branding.metaInstructions.trim() : null;
  const metaVideo = typeof branding?.metaVideoUrl === "string" && /^https:\/\//.test(branding.metaVideoUrl) ? branding.metaVideoUrl : null;
  return { metaBusinessId: id, welcomeVideoUrl: video, metaInstructions: instructions, metaVideoUrl: metaVideo };
}

/**
 * Point the agency at an uploaded logo, or remove it (null). variant "dark": the optional version for dark
 * backgrounds (light text) that mail apps show in dark mode (branding.logoUrlDark). Returns the previous logo URL.
 */
export async function setAgencyLogo(tx: UserTx, agencyId: string, logoUrl: string | null, variant: "light" | "dark" = "light"): Promise<string | null> {
  // Same rule for both logos (http only for local Storage); emails use https logos only (agencyEmailBrand, auth_email_agency).
  if (logoUrl !== null) z.url({ protocol: /^https?$/ }).parse(logoUrl);
  const key = variant === "dark" ? "logoUrlDark" : "logoUrl";
  try {
    const [before] = await tx.select({ branding: agencies.branding }).from(agencies).where(eq(agencies.id, agencyId));
    const rows = await tx
      .update(agencies)
      .set({
        branding:
          logoUrl === null
            ? sql`${agencies.branding} - ${key}::text`
            : sql`${agencies.branding} || ${JSON.stringify({ [key]: logoUrl })}::jsonb`,
      })
      .where(eq(agencies.id, agencyId))
      .returning({ id: agencies.id });
    if (rows.length === 0) throw new UserFacingError("Only agency owners can change these settings.");
    return before?.branding[key] ?? null;
  } catch (error) {
    rethrow(error);
  }
}

/** Branding values safe to drop into the page (falls back to defaults). */
export function resolveBranding(branding: Record<string, unknown> | null | undefined) {
  const color = typeof branding?.primaryColor === "string" && /^#[0-9a-f]{6}$/i.test(branding.primaryColor)
    ? branding.primaryColor
    : null;
  const logoUrl = typeof branding?.logoUrl === "string" && /^https?:\/\//.test(branding.logoUrl) ? branding.logoUrl : null;
  const logoUrlDark = typeof branding?.logoUrlDark === "string" && /^https?:\/\//.test(branding.logoUrlDark) ? branding.logoUrlDark : null;
  return { primaryColor: color, logoUrl, logoUrlDark };
}

const INK = "#111318";
const DARK_SURFACE = "#121318";

function channels(hex: string) {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
}
function luminance(hex: string) {
  const [r, g, b] = channels(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
/** WCAG contrast ratio of two #rrggbb colours (1 to 21). */
export function contrastRatio(a: string, b: string) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}
function mixWithWhite(hex: string, amount: number) {
  return `#${channels(hex).map((v) => Math.round(v + (255 - v) * amount).toString(16).padStart(2, "0")).join("")}`;
}
/** White text on the colour when it reads well (4.5:1), else whichever of white and near-black reads better. */
function textOn(hex: string) {
  const white = contrastRatio("#ffffff", hex);
  return white >= 4.5 || white >= contrastRatio(INK, hex) ? "#ffffff" : INK;
}

/**
 * The brand colour and the text drawn on it, for light and dark mode. In dark mode a colour that almost disappears on
 * the dark sidebar (under 3:1, e.g. #333333) is lightened, in steps towards white, until it reads (4.5:1); others stay.
 */
export function brandTones(hex: string) {
  let dark = hex.toLowerCase();
  if (contrastRatio(dark, DARK_SURFACE) < 3) {
    for (let step = 1; contrastRatio(dark, DARK_SURFACE) < 4.5 && step <= 20; step++) dark = mixWithWhite(hex.toLowerCase(), step * 0.05);
  }
  return { light: hex.toLowerCase(), onLight: textOn(hex), dark, onDark: textOn(dark) };
}

/** The platform's own colour (--brand in globals.css), for chats of agencies whose colour is black, white or grey. */
const CHAT_FALLBACK = "#2563eb";
/**
 * The colour chats are tinted with (your own bubbles, links and names in them; docs/UI.md "Chat bubbles"), for light and dark
 * mode: the brand colour, unless it has almost no colour in it: a tint of black is grey, and your own bubbles would look
 * like everyone else's, only dirtier.
 */
export function chatAccent(hex: string) {
  const c = channels(hex);
  const { light, dark } = brandTones(Math.max(...c) - Math.min(...c) < 48 ? CHAT_FALLBACK : hex);
  return { light, dark };
}
