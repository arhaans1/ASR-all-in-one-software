import { z } from "zod";
import { cleanFont, fontStack, googleFontFamily, googleFontHref, isFontName } from "./fonts";
import { cleanShadow, isThemeColor } from "./form-theme-look";

export { cleanFont, fontStack, googleFontFamily, googleFontHref, isFontName };
// The look itself (resolving and CSS) has no zod, so the light form page can ship it to the browser.
export * from "./form-theme-look";

/**
 * Browser-safe: a form's look (docs/FORMS.md "Design"). Stored in `forms.settings.theme`. Every value is checked here,
 * so the CSS built from it (formThemeCss) can't carry anything but colours, a font name, a radius and a shadow.
 *
 * - `preset`: light (default) or dark: the starting colours. Forms never follow the app's own dark mode.
 * - `matchPage`: take the page's look. On an outside page, forms.js reads the page's colours, font and main button and
 *   sends them with the pop-up or embed; on our own funnel pages, the page's theme. Colours set here still win.
 */

/** Curated Google fonts for the builder. Any Google font name works (MCP, templates); these are the quick picks. */
export const FORM_FONTS = [
  "Inter",
  "Poppins",
  "Montserrat",
  "DM Sans",
  "Plus Jakarta Sans",
  "Manrope",
  "Outfit",
  "Roboto",
  "Open Sans",
  "Lato",
  "Nunito",
  "Raleway",
  "Work Sans",
  "Rubik",
  "Mukta",
  "Hind",
  "Playfair Display",
  "Merriweather",
  "Lora",
  "Libre Baskerville",
] as const;

const color = z
  .string()
  .trim()
  .toLowerCase()
  .refine(isThemeColor, "Use a colour like #1f2937 (or transparent)");



const shadow = z.string().transform((v, ctx) => cleanShadow(v) ?? (ctx.addIssue({ code: "custom", message: "Use a shadow like 0 4px 12px #00000033, or none" }), z.NEVER));
const font = z.string().transform((v, ctx) => (v.trim() === "" ? "" : (cleanFont(v) ?? (ctx.addIssue({ code: "custom", message: "Use a Google font name like Poppins" }), z.NEVER))));

/** Each setting, strict (AI tools and templates get a clear error for a bad value). */
const THEME_FIELDS = {
  preset: z.enum(["light", "dark"]),
  matchPage: z.boolean(),
  /** Behind the form: the hosted page, a pop-up's box, an embed's frame. */
  background: color,
  /** The form's own card (padding and rounded corners when set). */
  card: color,
  /** Labels and text. */
  text: color,
  inputBg: color,
  inputBorder: color,
  inputText: color,
  buttonBg: color,
  buttonText: color,
  buttonBorder: color,
  /** A second button colour: the button becomes a gradient from buttonBg to it. */
  buttonGradient: color,
  /** "none", or a box-shadow of lengths and colours. */
  buttonShadow: shadow,
  /** A Google font name ("Poppins"); empty for the default font. */
  font,
  /** A Google font for the pop-up's title and the form's headings; empty for the form's font. */
  headingFont: font,
  /** Corner radius in px for inputs and the button (0–40). */
  radius: z.number().int().min(0).max(40),
};

/** A theme as an AI tool, template or the builder writes it: every key optional, bad values rejected with a message. */
export const formThemeInputSchema = z.object(THEME_FIELDS).partial();

/** As stored: a bad value (an older or hand-edited theme) is dropped instead of breaking the form. */
export const formThemeSchema = z.object({
  preset: THEME_FIELDS.preset.catch("light").default("light"),
  matchPage: THEME_FIELDS.matchPage.catch(false).default(false),
  background: color.optional().catch(undefined),
  card: color.optional().catch(undefined),
  text: color.optional().catch(undefined),
  inputBg: color.optional().catch(undefined),
  inputBorder: color.optional().catch(undefined),
  inputText: color.optional().catch(undefined),
  buttonBg: color.optional().catch(undefined),
  buttonText: color.optional().catch(undefined),
  buttonBorder: color.optional().catch(undefined),
  buttonGradient: color.optional().catch(undefined),
  buttonShadow: shadow.optional().catch(undefined),
  font: font.optional().catch(undefined),
  headingFont: font.optional().catch(undefined),
  radius: THEME_FIELDS.radius.optional().catch(undefined),
});
export type FormTheme = z.infer<typeof formThemeSchema>;
export type FormThemeInput = z.infer<typeof formThemeInputSchema>;
export const DEFAULT_FORM_THEME: FormTheme = { preset: "light", matchPage: false };

/** A stored theme with changes applied (MCP update_form): keys set to null are cleared. */
export function mergeFormTheme(current: Partial<FormTheme> | null | undefined, changes: Record<string, unknown>): FormTheme {
  const next: Record<string, unknown> = { ...(current ?? {}) };
  for (const [k, v] of Object.entries(changes)) {
    if (!(k in THEME_FIELDS)) continue;
    if (v === null) delete next[k];
    else next[k] = v;
  }
  return formThemeSchema.parse(next);
}
