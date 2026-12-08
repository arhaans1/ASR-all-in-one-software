import { getPublicForm, PUBLIC_PAGE_REVALIDATE, siteCacheTag, type PublicForm } from "@asr/core";
import { fontStack, googleFontFamily, googleFontHref } from "@asr/core/fonts";
import { LATIN_LETTERS, selfHostPageFonts } from "@asr/core/html-fonts";
import { decodePageLook, hasFormTheme, resolveFormTheme } from "@asr/core/form-theme-look";
import { trackerCode } from "@asr/core/tracking";
import { getDatabase, withAnon } from "@asr/db";
import { formPhoneCountry } from "@/components/forms/hosted-form-view";
import type { LiteFormData } from "@/form-lite/app";
import { FORM_LITE_CSS, FORM_LITE_SCRIPT, renderLiteForm } from "@/form-lite/generated";
import { toClientForm } from "@/lib/page-forms";
import { tagPublicRender } from "@/lib/public-cache";

// The edge-cached pop-up / embedded form (docs/FUNNELS.md "Speed"): the same for every visitor of a page. A light page,
// not the Next.js app: the form rendered to HTML with its stylesheet inline, and one small script (src/form-lite).
export const dynamic = "force-static";
export const revalidate = 3600;
export const dynamicParams = true;
export function generateStaticParams() {
  return [];
}

type Params = Promise<{ formId: string; mode: string; style: string }>;

/** The header above a pop-up form uses the form's font; without a theme font, a sans-serif like the form's own. */
const POPUP_DEFAULT_FONT = 'Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** JSON safe inside <script> (no "</script>", no HTML comment openers, no line separators). */
const scriptJson = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");

/** Everything the light form renders with, worked out once here (the browser gets it as JSON). */
export function liteFormData(form: PublicForm, popup: boolean, style: string | null, defaultCountry: LiteFormData["defaultCountry"]) {
  const theme = form.settings.theme;
  const primary = form.settings.primaryColor && /^#[0-9a-f]{6}$/i.test(form.settings.primaryColor) ? form.settings.primaryColor : (form.branding.primaryColor ?? "#4f46e5");
  const look = hasFormTheme(theme) ? resolveFormTheme(theme, primary, style ? decodePageLook(style) : null) : null;
  const solid = (c: string | undefined) => (c && c !== "transparent" ? c : undefined);
  // An inline embed shows the page through it unless the form has a background of its own (or is dark).
  const embedBg = look ? (solid(theme?.background) ?? (theme?.preset === "dark" ? solid(look.background) : undefined)) : undefined;
  // The pop-up's box (forms.js) takes this colour.
  const shellBg = look ? (solid(look.background) ?? (look.dark ? "#0b0b10" : "#ffffff")) : "#ffffff";
  const fontHref = (font: string | null | undefined) => (font && googleFontFamily(font) ? googleFontHref(googleFontFamily(font)!) : null);
  const data: LiteFormData = {
    form: toClientForm(form),
    color: form.branding.primaryColor ?? undefined,
    defaultCountry,
    theme: look,
    embed: {
      formId: form.id,
      background: popup ? shellBg : (embedBg ?? null),
      text: look?.text ?? "#0b0b10",
      // The pop-up's header (forms.js draws it above the frame) in the form's font; the button's attributes win.
      popupHeader: popup ? (form.settings.popup ?? {}) : null,
      font: popup ? (look?.font ? fontStack(look.font) : POPUP_DEFAULT_FONT) : null,
      fontHref: popup ? fontHref(look?.font) : null,
      headingFont: popup && look?.headingFont ? fontStack(look.headingFont) : null,
      headingFontHref: popup ? fontHref(look?.headingFont) : null,
      radius: popup && look?.radius != null ? Math.min(32, look.radius + 8) : null,
    },
  };
  return { data, fonts: [fontHref(look?.font), fontHref(look?.headingFont)].filter((h): h is string => !!h), text: look?.text ?? "#0b0b10", background: embedBg };
}

/** The whole document. */
export function liteFormDocument(form: PublicForm, popup: boolean, style: string | null, defaultCountry: LiteFormData["defaultCountry"]): string {
  const { data, fonts, text, background } = liteFormData(form, popup, style, defaultCountry);
  const fontLinks = fonts.length
    ? `<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>${[...new Set(fonts)].map((h) => `<link rel="stylesheet" href="${esc(h)}">`).join("")}`
    : "";
  const mainClass = background ? "rounded-2xl p-4" : "p-1";
  const mainStyle = `color:${text};background-color:${background ?? "transparent"}`;
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${esc(`${form.name} · ${form.businessName}`)}</title>${fontLinks}<style>${FORM_LITE_CSS}</style><script data-asr-tracker>${trackerCode({}, {})}</script><script src="${FORM_LITE_SCRIPT}" defer></script></head><body class="min-h-screen font-sans antialiased"><main data-light-page data-embed class="${mainClass}" style="${esc(mainStyle)}"><div class="mx-auto w-full" id="asr-form">${renderLiteForm(data)}</div></main><script id="asr-form-data" type="application/json">${scriptJson(data)}</script></body></html>`;
}

/**
 * A form in a pop-up or embed from forms.js (/f/<id>?embed=1&asr_parent=1[&asr_popup=1]&asr_style=…, the visitor's
 * tracking after #), rewritten here by the proxy: mode "popup" or "embed", style the page's look ("-" for none).
 * Refreshed when the form (or anything of its account's) changes.
 */
export async function GET(_request: Request, { params }: { params: Params }) {
  const p = await params;
  const form = /^[0-9a-f-]{36}$/i.test(p.formId) ? await withAnon(getDatabase(), (tx) => getPublicForm(tx, p.formId)) : null;
  if (form) await tagPublicRender([siteCacheTag(form.subAccountId)], PUBLIC_PAGE_REVALIDATE);
  if (!form || (p.mode !== "popup" && p.mode !== "embed") || !/^(-|[A-Za-z0-9_-]{1,3000})$/.test(p.style)) {
    return new Response("Not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  }
  const doc = liteFormDocument(form, p.mode === "popup", p.style === "-" ? null : p.style, (await formPhoneCountry(form)) ?? undefined);
  // The form's fonts from this site, cut to its characters (and the letters its messages use), like HTML pages.
  const html = await selfHostPageFonts(doc, fetch, LATIN_LETTERS);
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "x-content-type-options": "nosniff" } });
}
