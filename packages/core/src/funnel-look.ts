import { forms, funnels, funnelSteps, pages, type UserTx } from "@asr/db";
import { and, asc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { z } from "zod";
import { UserFacingError } from "./errors";
import { isDark, isFontName, mergeFormTheme, type FormTheme } from "./form-theme";
import { HEX_COLOR } from "./page-links";
import { isHtmlPage, pageTokensPatchSchema, parsePageContent, type PageTheme } from "./page-schema";
import { cleanPageTokens, type PageTokens } from "./page-tokens";

/**
 * A funnel's look (docs/FUNNELS.md "Funnel look"): the brand colour, light or dark, Modern / Classic and the Google
 * fonts, set on every section page of the funnel at once (their drafts; publishing the funnel makes them live).
 * Website (HTML) pages keep their own look. Nothing is stored on the funnel itself: each page keeps its theme.
 *
 * Theme tokens (docs/FUNNELS.md "Funnel theme") go further: background, cards, text, headings, secondary text, lines,
 * a gradient partner for buttons, button text and corner radii, so the watch, booking and thank-you pages match a
 * design such as the client's own HTML landing page. The funnel's forms take the same look (their pop-up included),
 * unless `forms: false`.
 */
const font = z
  .string()
  .trim()
  .max(40)
  .refine((v) => v === "" || isFontName(v), "Use a Google font name like Poppins")
  .nullable();
export const funnelLookSchema = z.object({
  primaryColor: z.string().trim().regex(HEX_COLOR, "Use a colour like #4f46e5").optional(),
  style: z.enum(["light", "dark"]).optional(),
  font: z.enum(["sans", "serif"]).optional(),
  headingFont: font.optional(),
  bodyFont: font.optional(),
  /** Tokens to set; a token set to null is cleared, and `tokens: null` clears them all. */
  tokens: pageTokensPatchSchema.nullable().optional(),
  /** Also give the funnel's forms this look (default true). */
  forms: z.boolean().optional(),
});
export type FunnelLookInput = z.input<typeof funnelLookSchema>;

async function stepPages(tx: UserTx, subAccountId: string, funnelId: string) {
  const [funnel] = await tx.select({ id: funnels.id }).from(funnels).where(and(eq(funnels.subAccountId, subAccountId), eq(funnels.id, funnelId)));
  if (!funnel) throw new UserFacingError("That funnel no longer exists.");
  return tx
    .select({ id: pages.id, content: pages.content })
    .from(funnelSteps)
    .innerJoin(pages, eq(pages.id, funnelSteps.pageId))
    .where(and(eq(funnelSteps.subAccountId, subAccountId), eq(funnelSteps.funnelId, funnelId), isNotNull(funnelSteps.pageId)))
    .orderBy(asc(funnelSteps.position));
}

/** The look of the funnel's first section page (what the form starts from), and how many pages it would change. */
export async function getFunnelLook(tx: UserTx, subAccountId: string, funnelId: string): Promise<{ theme: PageTheme | null; sectionPages: number; htmlPages: number; forms: number }> {
  const unique = [...new Map((await stepPages(tx, subAccountId, funnelId)).map((r) => [r.id, parsePageContent(r.content)])).values()];
  const sections = unique.filter((c) => !isHtmlPage(c));
  const formIds = await funnelFormIds(tx, subAccountId, funnelId);
  return { theme: sections[0]?.theme ?? null, sectionPages: sections.length, htmlPages: unique.length - sections.length, forms: formIds.length };
}

async function funnelFormIds(tx: UserTx, subAccountId: string, funnelId: string): Promise<string[]> {
  const [f] = await tx.select({ assets: funnels.assets }).from(funnels).where(and(eq(funnels.subAccountId, subAccountId), eq(funnels.id, funnelId)));
  return [...new Set(f?.assets?.formIds ?? [])];
}

/**
 * The form look that matches a page theme: the cards' (or page's) background and text, lines for input borders, the
 * brand colour (and its gradient partner) on the button, the button's text and corners, and the page's fonts.
 * Only what the theme sets; the rest of the form's own look is kept.
 */
export function formThemeForPage(theme: PageTheme): Partial<Record<keyof FormTheme, unknown>> {
  const t: PageTokens = cleanPageTokens(theme.tokens) ?? {};
  const bg = t.surface ?? t.background;
  const dark = bg ? isDark(bg) : theme.style === "dark";
  const out: Partial<Record<keyof FormTheme, unknown>> = { preset: dark ? "dark" : "light", buttonBg: theme.primaryColor.toLowerCase(), buttonGradient: t.accent2 ?? null };
  if (bg) out.background = bg;
  if (t.text) {
    out.text = t.text;
    out.inputText = t.text;
  }
  if (t.border) out.inputBorder = t.border;
  if (t.buttonText) out.buttonText = t.buttonText;
  if (t.buttonRadius !== undefined) out.radius = t.buttonRadius;
  if (theme.bodyFont !== undefined) out.font = theme.bodyFont || null;
  if (theme.headingFont !== undefined) out.headingFont = theme.headingFont || null;
  return out;
}

/** Sets the look on every section page of the funnel (each page once, even if two steps share it). Omitted fields are kept; a font of null or "" is cleared. */
export async function setFunnelLook(tx: UserTx, subAccountId: string, funnelId: string, input: FunnelLookInput): Promise<{ updated: number; skipped: number; forms: number }> {
  const look = funnelLookSchema.parse(input);
  const rows = await stepPages(tx, subAccountId, funnelId);
  const seen = new Set<string>();
  let updated = 0;
  let skipped = 0;
  let lastTheme: PageTheme | null = null;
  for (const row of rows) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    const content = parsePageContent(row.content);
    if (isHtmlPage(content)) {
      skipped++;
      continue;
    }
    const theme: PageTheme = { ...content.theme };
    if (look.primaryColor) theme.primaryColor = look.primaryColor.toLowerCase();
    if (look.style) theme.style = look.style;
    if (look.font) theme.font = look.font;
    for (const key of ["headingFont", "bodyFont"] as const) {
      const v = look[key];
      if (v === undefined) continue;
      if (v) theme[key] = v;
      else delete theme[key];
    }
    if (look.tokens === null) delete theme.tokens;
    else if (look.tokens) {
      const next: Record<string, unknown> = { ...(theme.tokens ?? {}) };
      for (const [k, v] of Object.entries(look.tokens)) {
        if (v === undefined) continue;
        if (v === null) delete next[k];
        else next[k] = v;
      }
      const clean = cleanPageTokens(next);
      if (clean) theme.tokens = clean;
      else delete theme.tokens;
    }
    lastTheme = theme;
    await tx
      .update(pages)
      .set({ content: sql`jsonb_set(${pages.content}, '{theme}', ${JSON.stringify(theme)}::jsonb)` })
      .where(and(eq(pages.subAccountId, subAccountId), eq(pages.id, row.id)));
    updated++;
  }
  // The funnel's forms (their pop-ups and embeds) take the same look.
  let formsUpdated = 0;
  if (look.forms !== false && lastTheme) {
    const ids = await funnelFormIds(tx, subAccountId, funnelId);
    if (ids.length) {
      const changes = formThemeForPage(lastTheme);
      const rowsF = await tx.select({ id: forms.id, settings: forms.settings }).from(forms).where(and(eq(forms.subAccountId, subAccountId), inArray(forms.id, ids)));
      for (const r of rowsF) {
        const current = ((r.settings ?? {}) as { theme?: Partial<FormTheme> }).theme;
        const theme = mergeFormTheme({ ...current, matchPage: false }, changes);
        const done = await tx
          .update(forms)
          .set({ settings: sql`jsonb_set(${forms.settings}, '{theme}', ${JSON.stringify(theme)}::jsonb)` })
          .where(and(eq(forms.subAccountId, subAccountId), eq(forms.id, r.id)))
          .returning({ id: forms.id });
        formsUpdated += done.length;
      }
    }
  }
  return { updated, skipped, forms: formsUpdated };
}
