import { isCountryCode, type CountryCode } from "@asr/core/phone";
import { decodePageLook, fontStack, googleFontFamily, googleFontHref, hasFormTheme, resolveFormTheme } from "@asr/core/form-theme";
import { accountPhoneCountry, type PublicForm as PublicFormData, type TrackingValues } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { EmbedHeight } from "@/components/forms/embed-height";
import { PublicForm } from "@/components/forms/public-form";
import { TrackerScript } from "@/components/tracker-script";
import { cn } from "@/components/ui/cn";
import { toClientForm } from "@/lib/page-forms";

/** The form's own phone country, else the client account's (its time zone); null leaves it to the visitor's. */
export async function formPhoneCountry(form: PublicFormData): Promise<CountryCode | null> {
  if (isCountryCode(form.settings.phoneCountry)) return form.settings.phoneCountry as CountryCode;
  return (await accountPhoneCountry((fn) => withService(getDatabase(), fn), form.subAccountId)) ?? null;
}

/** The header above a pop-up form uses the form's font; without a theme font, a sans-serif like the form's own. */
const POPUP_DEFAULT_FONT = 'Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

/**
 * A hosted form (/f/<id>): shared by the per-visit page and the edge-cached copy pop-ups and embeds use (/cdn/form,
 * docs/FUNNELS.md "Speed"). `style` is the page's look (asr_style); `cached` leaves out everything about the visitor
 * (their tracking comes from #asr_trk and the proxy's cookie, their country from the browser).
 */
export async function HostedFormView({ form, embed, parent, popup, style, parentTracking, defaultCountry, cached = false }: { form: PublicFormData; embed: boolean; parent: boolean; popup: boolean; style: string | null; parentTracking?: TrackingValues; defaultCountry?: CountryCode; cached?: boolean }) {
  const theme = form.settings.theme;
  const primary = form.settings.primaryColor && /^#[0-9a-f]{6}$/i.test(form.settings.primaryColor) ? form.settings.primaryColor : (form.branding.primaryColor ?? "#4f46e5");
  const look = hasFormTheme(theme) ? resolveFormTheme(theme, primary, embed && style ? decodePageLook(style) : null) : null;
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
      <TrackerScript parent={parentTracking} cached={cached} />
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
          defaultCountry={defaultCountry}
          parent={parent}
          // The hosted page draws the card itself.
          theme={look ? (embed ? look : { ...look, card: "transparent" }) : null}
        />
      </div>
    </main>
  );
}
