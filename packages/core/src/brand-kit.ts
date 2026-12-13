import { agencies, brandKits, subAccounts, taxProfiles, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { isPermissionDenied, UserFacingError } from "./errors";

/**
 * A client account's brand kit (docs/BRAND-KIT.md): colours (the first is the main one), the page font, a tagline and
 * the tone of voice for the AI writers. The logo is the one in Settings. Without a kit (or without colours), the
 * agency's colour is the main colour, as before.
 */
export type BrandKit = {
  colors: string[];
  font: "sans" | "serif";
  tagline: string | null;
  voice: string | null;
  /** The business's public name (student portal sign-in and tab); null = the client account's name. */
  businessName: string | null;
  logoUrl: string | null;
  /** Optional logo for dark backgrounds (emails in dark mode). */
  logoUrlDark: string | null;
  /** The business's own privacy policy and terms (https), linked from the student portal. */
  privacyUrl: string | null;
  termsUrl: string | null;
  /** The main colour: the kit's first, else the agency's, else null. */
  primaryColor: string | null;
  /** True once someone has saved the kit. */
  saved: boolean;
};

const HEX = /^#[0-9a-f]{6}$/;
const optionalText = (max: number, label: string) =>
  z
    .string()
    .trim()
    .max(max, `${label} can be up to ${max} characters.`)
    .transform((v) => v || null)
    .nullish()
    .transform((v) => v ?? null);

const legalUrl = (label: string) =>
  z
    .string()
    .trim()
    .max(500, `${label} can be up to 500 characters.`)
    .refine((v) => !v || /^https:\/\/[^\s/]+\.[^\s]+$/i.test(v), `${label} must be a full https:// address.`)
    .transform((v) => v || null)
    .nullable()
    .transform((v) => v ?? null);

export const brandKitInput = z.object({
  colors: z
    .array(z.string().trim().toLowerCase().regex(HEX, "Colours are written like #1f6feb."))
    .max(8, "Up to 8 colours.")
    .transform((list) => [...new Set(list)]),
  font: z.enum(["sans", "serif"]),
  tagline: optionalText(200, "The tagline"),
  voice: optionalText(1000, "The tone of voice"),
  /** Left out: unchanged. Empty: removed (the account's name is used). */
  businessName: z
    .string()
    .trim()
    .max(120, "The business name can be up to 120 characters.")
    .transform((v) => v || null)
    .nullable()
    .transform((v) => v ?? null)
    .optional(),
  /** Left out: unchanged. Empty: removed. */
  privacyUrl: legalUrl("The privacy policy link").optional(),
  termsUrl: legalUrl("The terms link").optional(),
});
export type BrandKitInput = z.input<typeof brandKitInput>;

export async function getAccountBrandKit(tx: UserTx, subAccountId: string): Promise<BrandKit> {
  const [row] = await tx
    .select({ kit: brandKits, branding: agencies.branding, logoUrl: taxProfiles.logoUrl, logoUrlDark: taxProfiles.logoUrlDark })
    .from(subAccounts)
    .innerJoin(agencies, eq(agencies.id, subAccounts.agencyId))
    .leftJoin(brandKits, eq(brandKits.subAccountId, subAccounts.id))
    .leftJoin(taxProfiles, eq(taxProfiles.subAccountId, subAccounts.id))
    .where(eq(subAccounts.id, subAccountId));
  const colors = (row?.kit?.colors ?? []).filter((c) => HEX.test(c));
  const agencyColor = (row?.branding?.primaryColor ?? "").toLowerCase();
  return {
    colors,
    font: row?.kit?.font === "serif" ? "serif" : "sans",
    tagline: row?.kit?.tagline ?? null,
    voice: row?.kit?.voice ?? null,
    businessName: row?.kit?.businessName ?? null,
    logoUrl: row?.logoUrl ?? null,
    logoUrlDark: row?.logoUrlDark ?? null,
    privacyUrl: row?.kit?.privacyUrl ?? null,
    termsUrl: row?.kit?.termsUrl ?? null,
    primaryColor: colors[0] ?? (HEX.test(agencyColor) ? agencyColor : null),
    saved: !!row?.kit,
  };
}

/**
 * The page look a new funnel page starts with (docs/FUNNELS.md "Funnel look"): the brand kit's main colour (else the
 * agency's) and font, light. Pages, their forms (Match page) and the booking calendar on them all follow it, so a
 * funnel built by the AI or from a template matches from the first step to the last.
 */
export async function brandPageTheme(tx: UserTx, subAccountId: string): Promise<{ primaryColor: string; style: "light"; font: "sans" | "serif" }> {
  const kit = await getAccountBrandKit(tx, subAccountId).catch(() => null);
  return { primaryColor: kit?.primaryColor ?? "#4f46e5", style: "light", font: kit?.font ?? "sans" };
}

/** Saves the whole kit (settings.edit, by row-level security). */
export async function saveBrandKit(tx: UserTx, scope: { agencyId: string; subAccountId: string }, input: BrandKitInput): Promise<void> {
  const v = brandKitInput.parse(input);
  const legal = {
    ...(v.privacyUrl !== undefined ? { privacyUrl: v.privacyUrl } : {}),
    ...(v.termsUrl !== undefined ? { termsUrl: v.termsUrl } : {}),
    ...(v.businessName !== undefined ? { businessName: v.businessName } : {}),
  };
  try {
    await tx
      .insert(brandKits)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, colors: v.colors, font: v.font, tagline: v.tagline, voice: v.voice, ...legal })
      .onConflictDoUpdate({ target: brandKits.subAccountId, set: { colors: v.colors, font: v.font, tagline: v.tagline, voice: v.voice, ...legal } });
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only people who can change this account's settings can change its brand kit.");
    throw error;
  }
}

/** The colours typed in one box: "#1F6FEB, #f97316 #111827" → ["#1f6feb", "#f97316", "#111827"]. */
export function parseColorList(text: string): string[] {
  return text
    .split(/[\s,;]+/)
    .map((c) => c.trim().toLowerCase())
    .filter(Boolean)
    .map((c) => (c.startsWith("#") ? c : `#${c}`));
}
