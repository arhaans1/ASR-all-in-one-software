"use client";

import { googleFontHref } from "@asr/core/form-theme";
import { isDarkTheme, legacyTheme, themeCssVars, type PortalThemeSpec } from "@asr/core/portal-theme";
import { PORTAL_FONTS, PORTAL_IMAGES, type PortalSettings } from "@asr/core/portal-look";
import { IntentLink as Link } from "@/components/intent-link";
import { useState, type CSSProperties, type FormEvent } from "react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { MediaUrlInput } from "@/components/library-picker";
import { Card, CardBody, CardHeader, Field, Label, Select, Textarea } from "@/components/ui";
import { savePortalBrandingAction } from "./actions";

type Fallback = { name: string; tagline: string | null; logoUrl: string | null; logoDarkUrl: string | null; brandColor: string | null; accentColor: string | null };

/** The form's values as text, for the live preview (empty: the brand kit's value). */
// The About page and onboarding are set on the main community's Settings (docs/COURSES.md "About page", "Onboarding").
type Values = Record<
  Exclude<keyof PortalSettings, "aboutPage" | "aboutText" | "welcomePopup" | "welcomeTitle" | "welcomeText" | "guidelines" | "guidelinesUpdatedAt" | "checklist"> | "useBrandColor" | "useAccentColor",
  string
>;

const LOGOS = new Set(["logoUrl", "logoDarkUrl", "iconUrl"]);
const DEFAULT_COLOR = "#4f46e5";

function initial(s: PortalSettings, f: Fallback): Values {
  const v = (x: string | null) => x ?? "";
  return {
    portalName: v(s.portalName),
    tagline: v(s.tagline),
    logoUrl: v(s.logoUrl),
    logoDarkUrl: v(s.logoDarkUrl),
    iconUrl: v(s.iconUrl),
    coverUrl: v(s.coverUrl),
    welcomeBannerUrl: v(s.welcomeBannerUrl),
    loginBackgroundUrl: v(s.loginBackgroundUrl),
    ogImageUrl: v(s.ogImageUrl),
    brandColor: s.brandColor ?? f.brandColor ?? DEFAULT_COLOR,
    accentColor: s.accentColor ?? f.accentColor ?? "#f59e0b",
    useBrandColor: s.brandColor ? "on" : "",
    useAccentColor: s.accentColor ? "on" : "",
    defaultTheme: s.defaultTheme,
    font: v(s.font),
    memberAlias: v(s.memberAlias),
    teamAlias: v(s.teamAlias),
    welcomeMessage: v(s.welcomeMessage),
  };
}

/**
 * The Branding tab's form (docs/COURSES.md "Portal branding"): one Save for every field, and a preview of the portal's
 * header, sign-in box and a course card in its one custom theme (docs/PORTAL-THEME.md) that follows the form as you type
 * or pick. With a custom theme set on the Design tab, the colours here no longer change the portal.
 */
export function BrandingForm({ subAccountId, settings, fallback, theme }: { subAccountId: string; settings: PortalSettings; fallback: Fallback; theme: PortalThemeSpec | null }) {
  const [values, setValues] = useState<Values>(() => initial(settings, fallback));
  // Reads the whole form on every change, so Library picks and uploads (which fill the box) show in the preview too.
  const sync = (e: FormEvent<HTMLDivElement>) => {
    const form = (e.currentTarget as HTMLElement).closest("form");
    if (!form) return;
    const data = new FormData(form);
    setValues((prev) => {
      const next = { ...prev };
      for (const key of Object.keys(prev) as (keyof Values)[]) next[key] = String(data.get(key) ?? "");
      return next;
    });
  };
  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_420px]">
      <ActionForm action={savePortalBrandingAction.bind(null, subAccountId)} className="min-w-0">
        <div className="grid gap-6" onInput={sync} onChange={sync}>
          <Card>
            <CardHeader title="Name" description="What members see in the portal, the browser tab and link previews. Empty: your brand kit's business name." />
            <CardBody className="grid gap-4 sm:grid-cols-2">
              <Field label="Portal name" name="portalName" defaultValue={settings.portalName ?? ""} placeholder={fallback.name} maxLength={80} />
              <Field label="Tagline" name="tagline" defaultValue={settings.tagline ?? ""} placeholder={fallback.tagline ?? "e.g. Learn, share and grow together"} maxLength={160} hint="Under the name when signing in" />
            </CardBody>
          </Card>
          <Card>
            <CardHeader title="Logos and images" description="Upload an image or pick one from your Library. Empty logos use the account's logo." />
            <CardBody className="grid gap-5">
              {PORTAL_IMAGES.map((img) => (
                <div key={img.key}>
                  <Label htmlFor={`brand-${img.key}`} hint={img.size}>{img.label}</Label>
                  <MediaUrlInput
                    kind="image"
                    upload={LOGOS.has(img.key) ? "brand" : "lms_banners"}
                    pickerLabel={`${img.label} from Library`}
                    id={`brand-${img.key}`}
                    name={img.key}
                    defaultValue={settings[img.key] ?? ""}
                    placeholder="https://…"
                  />
                </div>
              ))}
            </CardBody>
          </Card>
          <Card>
            <CardHeader
              title="Colours and font"
              description={
                theme ? (
                  <>The portal uses its custom theme. Change its colours, background and font on the <Link href={`/s/${subAccountId}/learning/design`} className="font-medium text-[var(--brand)] underline">Design</Link> tab.</>
                ) : (
                  <>One theme for everyone, from these colours. For presets, backgrounds and every colour, use the <Link href={`/s/${subAccountId}/learning/design`} className="font-medium text-[var(--brand)] underline">Design</Link> tab.</>
                )
              }
            />
            <CardBody className="grid gap-5 sm:grid-cols-2">
              {/* Kept as it was: members no longer switch between light and dark (one custom theme per portal). */}
              <input type="hidden" name="defaultTheme" value={settings.defaultTheme} />
              <ColorField name="brandColor" toggle="useBrandColor" label="Brand colour" hint="Buttons, tabs and highlights" values={values} fallback={fallback.brandColor} />
              <ColorField name="accentColor" toggle="useAccentColor" label="Accent colour" hint="Progress and small highlights" values={values} fallback={fallback.accentColor} />
              <div>
                <Label htmlFor="brand-font">Font</Label>
                <Select id="brand-font" name="font" defaultValue={settings.font ?? ""}>
                  <option value="">The app&apos;s own</option>
                  {PORTAL_FONTS.map((f) => (
                    <option key={f} value={f}>{f}</option>
                  ))}
                </Select>
              </div>
            </CardBody>
          </Card>
          <Card>
            <CardHeader title="Words" description="What the portal calls people, and the message at the top of the Community tab." />
            <CardBody className="grid gap-4 sm:grid-cols-2">
              <Field label="What you call members" name="memberAlias" defaultValue={settings.memberAlias ?? ""} placeholder="Members" maxLength={40} hint="e.g. Students" />
              <Field label="What you call your team" name="teamAlias" defaultValue={settings.teamAlias ?? ""} placeholder="Team" maxLength={40} hint="e.g. Coaches" />
              <div className="sm:col-span-2">
                <Label htmlFor="brand-welcome" hint="{first_name} becomes the member's first name">Welcome message</Label>
                <Textarea id="brand-welcome" name="welcomeMessage" defaultValue={settings.welcomeMessage ?? ""} maxLength={2000} rows={3} placeholder="Welcome, {first_name}! Start with the first lesson, then say hello in the community." />
              </div>
            </CardBody>
          </Card>
          <div className="flex justify-end">
            <SubmitButton>Save branding</SubmitButton>
          </div>
        </div>
      </ActionForm>
      <aside className="xl:sticky xl:top-4 xl:self-start" aria-label="Preview">
        <p className="mb-2 text-sm font-medium text-ink">Preview</p>
        <Preview values={values} fallback={fallback} theme={theme} />
      </aside>
    </div>
  );
}

function ColorField({ name, toggle, label, hint, values, fallback }: { name: "brandColor" | "accentColor"; toggle: "useBrandColor" | "useAccentColor"; label: string; hint: string; values: Values; fallback: string | null }) {
  const on = values[toggle] === "on";
  return (
    <div>
      <Label htmlFor={`brand-${name}`} hint={hint}>{label}</Label>
      <div className="flex items-center gap-3">
        <input id={`brand-${name}`} type="color" name={name} defaultValue={values[name]} aria-label={label} className={`h-9 w-14 cursor-pointer rounded-md border border-line bg-surface ${on ? "" : "opacity-50"}`} />
        <label className="flex items-center gap-2 text-sm text-ink">
          <input type="checkbox" name={toggle} defaultChecked={on} className="size-4 accent-[var(--brand)]" />
          Use my own colour
        </label>
      </div>
      {!on ? <p className="mt-1 text-xs text-muted">{fallback ? `Your brand kit's colour (${fallback}).` : "The portal's default colour."}</p> : null}
    </div>
  );
}

/** The portal in its theme: its header, the sign-in box and a course card, as members will see them. */
function Preview({ theme: custom, values, fallback }: { theme: PortalThemeSpec | null; values: Values; fallback: Fallback }) {
  const name = values.portalName.trim() || fallback.name;
  const tagline = values.tagline.trim() || fallback.tagline;
  const font = values.font && (PORTAL_FONTS as readonly string[]).includes(values.font) ? values.font : null;
  const spec = custom ?? legacyTheme({ brandColor: (values.useBrandColor === "on" && values.brandColor) || fallback.brandColor || DEFAULT_COLOR, accentColor: (values.useAccentColor === "on" && values.accentColor) || fallback.accentColor, font });
  const dark = isDarkTheme(spec);
  const theme = dark ? "dark" : "light";
  const brand = spec.colors.primary;
  const accent = spec.colors.link;
  const light = values.logoUrl.trim() || fallback.logoUrl;
  const darkLogo = values.logoDarkUrl.trim() || fallback.logoDarkUrl;
  const logo = dark && darkLogo ? darkLogo : light;
  const members = values.memberAlias.trim() || "Members";
  const cover = values.coverUrl.trim();
  const welcome = values.welcomeMessage.trim().replace(/\{\s*first_name\s*\}/gi, "Asha");
  const mark = logo ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={logo} alt="" className="h-7 max-w-[110px] object-contain" />
  ) : (
    <span className="flex size-7 items-center justify-center rounded-lg text-xs font-bold text-white" style={{ backgroundColor: brand }}>
      {name.charAt(0).toUpperCase()}
    </span>
  );
  return (
    <div
      data-portal-theme="custom"
      data-portal-dark={dark ? "" : undefined}
      data-testid="branding-preview"
      className="overflow-hidden rounded-xl bg-[var(--portal-canvas)] text-[var(--portal-ink)] ring-1 ring-line"
      style={{ ...themeCssVars(spec), fontFamily: "var(--font-portal)" } as CSSProperties}
    >
      <link rel="stylesheet" href={googleFontHref(spec.font)} />
      <p className="px-3 pt-2 text-[10px] font-semibold tracking-wide text-black/40 uppercase">{custom ? "Custom theme" : "Theme from these colours"}</p>
      {/* Portal header */}
      <div className="mx-3 mt-1 rounded-lg bg-white px-3 pt-2 shadow-sm ring-1 ring-black/5">
        <div className="flex items-center gap-2">
          {mark}
          <p className="truncate text-sm font-semibold" data-testid="preview-name">{name}</p>
        </div>
        <div className="mt-1 flex gap-3 text-[11px]">
          <span className="border-b-2 pb-1 font-semibold" style={{ borderColor: brand }}>Community</span>
          <span className="pb-1 text-black/55">Learning</span>
          <span className="pb-1 text-black/55">{members}</span>
        </div>
      </div>
      {welcome ? <p className="mx-3 mt-2 line-clamp-2 rounded-lg border-l-4 bg-white px-2.5 py-1.5 text-[11px] text-black/75" style={{ borderColor: brand }}>{welcome}</p> : null}
      <div className="grid grid-cols-2 gap-2 p-3">
        {/* Sign-in box */}
        <div className="overflow-hidden rounded-lg bg-white text-center shadow-sm ring-1 ring-black/5">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {cover ? <img src={cover} alt="" className="aspect-[16/5] w-full object-cover" /> : null}
          <div className="p-2.5">
            <div className="flex justify-center">{mark}</div>
            <p className="mt-1.5 text-[11px] font-bold">Sign in to {name}</p>
            {tagline ? <p className="truncate text-[10px] text-black/60">{tagline}</p> : null}
            <span className="mt-2 block rounded-md py-1 text-[10px] font-semibold text-white" style={{ backgroundColor: brand }}>Email me a link</span>
          </div>
        </div>
        {/* Course card */}
        <div className="overflow-hidden rounded-lg bg-white shadow-sm ring-1 ring-black/5">
          <div className="aspect-video" style={{ background: `linear-gradient(135deg, ${brand}, ${accent})` }} />
          <div className="p-2">
            <p className="text-[11px] font-semibold">Your first course</p>
            <div className="mt-1.5 flex items-center gap-1.5">
              <div className="h-1 flex-1 overflow-hidden rounded-full bg-black/10"><div className="h-full w-2/5 rounded-full" style={{ backgroundColor: accent }} /></div>
              <span className="text-[9px] text-black/50">40%</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
