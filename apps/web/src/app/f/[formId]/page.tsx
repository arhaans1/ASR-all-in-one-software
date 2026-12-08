import { countryFromHeader, isCountryCode, type CountryCode } from "@asr/core/phone";
import { headers } from "next/headers";
import { accountPhoneCountry, getPublicForm } from "@asr/core";
import { decodePageLook, fontStack, googleFontFamily, googleFontHref, hasFormTheme, resolveFormTheme } from "@asr/core/form-theme";
import { decodeFields } from "@asr/core/tracking";
import { getDatabase, withAnon, withService } from "@asr/db";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { EmbedHeight } from "@/components/forms/embed-height";
import { PublicForm } from "@/components/forms/public-form";
import { TrackerScript } from "@/components/tracker-script";
import { cn } from "@/components/ui/cn";
import { toClientForm } from "@/lib/page-forms";

/** The header above a pop-up form uses the form's font; without a theme font, a sans-serif like the form's own. */
const POPUP_DEFAULT_FONT = 'Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

const load = cache((formId: string) => withAnon(getDatabase(), (tx) => getPublicForm(tx, formId)));

export async function generateMetadata({ params }: { params: Promise<{ formId: string }> }): Promise<Metadata> {
  const form = await load((await params).formId);
  return form ? { title: { absolute: `${form.name} · ${form.businessName}` }, robots: { index: false } } : {};
}

/**
 * Hosted form (share the link) and embeddable form (?embed=1 in an iframe). From the forms script (pop-ups and
 * embeds, docs/CUSTOM-PAGES.md) it also gets `asr_parent=1` and the page's tracking in `asr_trk`: the page around it
 * fires the Pixel event and follows the redirect, and the form reports its height and background (the pop-up's box takes
 * it). `asr_style` is the page's look (colours, font, main button), used when the form's theme has "Match page" on.
 * In a pop-up it also sends the form's pop-up header defaults and font (forms.js draws the header).
 * Never in the app's dark mode (data-light-page): the form shows its own theme, light unless it says dark.
 */
export default async function HostedForm({ params, searchParams }: { params: Promise<{ formId: string }>; searchParams: Promise<{ embed?: string; asr_parent?: string; asr_trk?: string; asr_popup?: string; asr_style?: string }> }) {
  const form = await load((await params).formId);
  if (!form) notFound();
  const sp = await searchParams;
  const embed = sp.embed === "1";
  const parent = embed && sp.asr_parent === "1";
  const parentTracking = parent && typeof sp.asr_trk === "string" ? decodeFields(sp.asr_trk) : undefined;
  const popup = embed && sp.asr_popup === "1";
  const theme = form.settings.theme;
  const primary = form.settings.primaryColor && /^#[0-9a-f]{6}$/i.test(form.settings.primaryColor) ? form.settings.primaryColor : (form.branding.primaryColor ?? "#4f46e5");
  const look = hasFormTheme(theme) ? resolveFormTheme(theme, primary, embed && typeof sp.asr_style === "string" ? decodePageLook(sp.asr_style) : null) : null;
  const solid = (c: string | undefined) => (c && c !== "transparent" ? c : undefined);
  // An inline embed shows the page through it unless the form has a background of its own (or is dark).
  const embedBg = look ? (solid(theme.background) ?? (theme.preset === "dark" ? solid(look.background) : undefined)) : undefined;
  // The pop-up's box (forms.js) takes this colour.
  const shellBg = look ? (solid(look.background) ?? (look.dark ? "#0b0b10" : "#ffffff")) : "#ffffff";
  const pageBg = look ? (solid(theme.background) ?? (look.dark ? "#0b0b10" : "#f6f6f8")) : "#f6f6f8";
  const cardBg = look ? (solid(look.card) ?? (look.dark ? "#16161a" : "#ffffff")) : "#ffffff";
  return (
    <main
      data-light-page=""
      data-embed={embed ? "" : undefined}
      className={cn(embed ? (embedBg ? "rounded-2xl p-4" : "p-1") : "min-h-screen px-4 py-10 sm:py-16")}
      style={{ color: look?.text ?? "#0b0b10", backgroundColor: embed ? (embedBg ?? "transparent") : pageBg }}
    >
      <TrackerScript parent={parentTracking} />
      {embed ? (
        <EmbedHeight
          formId={form.id}
          background={popup ? shellBg : (embedBg ?? null)}
          text={look?.text ?? "#0b0b10"}
          // The pop-up's header (forms.js draws it above the frame) in the form's font; the button's attributes win.
          popupHeader={popup ? (form.settings.popup ?? {}) : null}
          font={popup ? (look?.font ? fontStack(look.font) : POPUP_DEFAULT_FONT) : null}
          fontHref={popup && look?.font && googleFontFamily(look.font) ? googleFontHref(googleFontFamily(look.font)!) : null}
          headingFont={popup && look?.headingFont ? fontStack(look.headingFont) : null}
          headingFontHref={popup && look?.headingFont && googleFontFamily(look.headingFont) ? googleFontHref(googleFontFamily(look.headingFont)!) : null}
          radius={popup && look?.radius != null ? Math.min(32, look.radius + 8) : null}
        />
      ) : null}
      <div className={cn("mx-auto w-full", !embed && "max-w-lg rounded-3xl p-6 shadow-sm ring-1 ring-black/5 sm:p-8")} style={embed ? undefined : { backgroundColor: cardBg }}>
        {!embed ? (
          <div className="mb-6">
            <p className="text-sm opacity-60">{form.businessName}</p>
            <h1 className="mt-1 text-2xl font-bold tracking-tight">{form.name}</h1>
          </div>
        ) : null}
        <PublicForm
          form={toClientForm(form)}
          color={form.branding.primaryColor}
          // The form's own country, else the client account's (its time zone), else the visitor's (docs/FORMS.md "Phone country").
          defaultCountry={
            (isCountryCode(form.settings.phoneCountry) ? (form.settings.phoneCountry as CountryCode) : null) ??
            (await accountPhoneCountry((fn) => withService(getDatabase(), fn), form.subAccountId)) ??
            countryFromHeader((await headers()).get("x-vercel-ip-country"))
          }
          parent={parent}
          // The hosted page draws the card itself.
          theme={look ? (embed ? look : { ...look, card: "transparent" }) : null}
        />
      </div>
    </main>
  );
}
