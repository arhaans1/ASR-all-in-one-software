import { funnels, funnelSteps, pages, type UserTx } from "@asr/db";
import { and, asc, eq, isNotNull, sql } from "drizzle-orm";
import { z } from "zod";
import { UserFacingError } from "./errors";
import { isFontName } from "./form-theme";
import { HEX_COLOR } from "./page-links";
import { isHtmlPage, parsePageContent, type PageTheme } from "./page-schema";

/**
 * A funnel's look (docs/FUNNELS.md "Funnel look"): the brand colour, light or dark, Modern / Classic and the Google
 * fonts, set on every section page of the funnel at once (their drafts; publishing the funnel makes them live).
 * Website (HTML) pages keep their own look. Nothing is stored on the funnel itself: each page keeps its theme.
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
export async function getFunnelLook(tx: UserTx, subAccountId: string, funnelId: string): Promise<{ theme: PageTheme | null; sectionPages: number; htmlPages: number }> {
  const unique = [...new Map((await stepPages(tx, subAccountId, funnelId)).map((r) => [r.id, parsePageContent(r.content)])).values()];
  const sections = unique.filter((c) => !isHtmlPage(c));
  return { theme: sections[0]?.theme ?? null, sectionPages: sections.length, htmlPages: unique.length - sections.length };
}

/** Sets the look on every section page of the funnel (each page once, even if two steps share it). Omitted fields are kept; a font of null or "" is cleared. */
export async function setFunnelLook(tx: UserTx, subAccountId: string, funnelId: string, input: FunnelLookInput): Promise<{ updated: number; skipped: number }> {
  const look = funnelLookSchema.parse(input);
  const rows = await stepPages(tx, subAccountId, funnelId);
  const seen = new Set<string>();
  let updated = 0;
  let skipped = 0;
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
    await tx
      .update(pages)
      .set({ content: sql`jsonb_set(${pages.content}, '{theme}', ${JSON.stringify(theme)}::jsonb)` })
      .where(and(eq(pages.subAccountId, subAccountId), eq(pages.id, row.id)));
    updated++;
  }
  return { updated, skipped };
}
