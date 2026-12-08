import { countryFromHeader } from "@asr/core/phone";
import { formPhoneCountry } from "@/components/forms/hosted-form-view";
import { headers } from "next/headers";
import { getPublicForm } from "@asr/core";
import { decodeFields } from "@asr/core/tracking";
import { getDatabase, withAnon } from "@asr/db";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { HostedFormView } from "@/components/forms/hosted-form-view";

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
 * Pop-ups and embeds from forms.js (the tracking after #) come from the edge cache instead (/cdn/form, docs/FUNNELS.md "Speed").
 */
export default async function HostedForm({ params, searchParams }: { params: Promise<{ formId: string }>; searchParams: Promise<{ embed?: string; asr_parent?: string; asr_trk?: string; asr_popup?: string; asr_style?: string }> }) {
  const form = await load((await params).formId);
  if (!form) notFound();
  const sp = await searchParams;
  const embed = sp.embed === "1";
  const parent = embed && sp.asr_parent === "1";
  return (
    <HostedFormView
      form={form}
      embed={embed}
      parent={parent}
      popup={embed && sp.asr_popup === "1"}
      style={typeof sp.asr_style === "string" ? sp.asr_style : null}
      parentTracking={parent && typeof sp.asr_trk === "string" ? decodeFields(sp.asr_trk) : undefined}
      // The form's own country, else the client account's (its time zone), else the visitor's (docs/FORMS.md "Phone country").
      defaultCountry={(await formPhoneCountry(form)) ?? countryFromHeader((await headers()).get("x-vercel-ip-country"))}
    />
  );
}
