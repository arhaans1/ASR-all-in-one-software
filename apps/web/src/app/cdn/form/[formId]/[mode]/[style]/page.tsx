import { getPublicForm, PUBLIC_PAGE_REVALIDATE, siteCacheTag } from "@asr/core";
import { getDatabase, withAnon } from "@asr/db";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { formPhoneCountry, HostedFormView } from "@/components/forms/hosted-form-view";
import { tagPublicRender } from "@/lib/public-cache";

// The edge-cached pop-up / embedded form (docs/FUNNELS.md "Speed"): the same for every visitor of a page.
export const dynamic = "force-static";
export const revalidate = 3600;
export const dynamicParams = true;
export function generateStaticParams() {
  return [];
}

type Params = Promise<{ formId: string; mode: string; style: string }>;

const load = cache((formId: string) => (/^[0-9a-f-]{36}$/i.test(formId) ? withAnon(getDatabase(), (tx) => getPublicForm(tx, formId)) : Promise.resolve(null)));

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const form = await load((await params).formId);
  return form ? { title: { absolute: `${form.name} · ${form.businessName}` }, robots: { index: false } } : {};
}

/**
 * A form in a pop-up or embed from forms.js (/f/<id>?embed=1&asr_parent=1[&asr_popup=1]&asr_style=…, the visitor's
 * tracking after #), rewritten here by the proxy: mode "popup" or "embed", style the page's look ("-" for none).
 * Refreshed when the form (or anything of its account's) changes.
 */
export default async function CachedForm({ params }: { params: Params }) {
  const p = await params;
  const form = await load(p.formId);
  if (form) await tagPublicRender([siteCacheTag(form.subAccountId)], PUBLIC_PAGE_REVALIDATE);
  if (!form || (p.mode !== "popup" && p.mode !== "embed") || !/^(-|[A-Za-z0-9_-]{1,3000})$/.test(p.style)) notFound();
  return <HostedFormView form={form} embed parent popup={p.mode === "popup"} style={p.style === "-" ? null : p.style} defaultCountry={(await formPhoneCountry(form)) ?? undefined} cached />;
}
