import { countryFromHeader } from "@asr/core/phone";
import { headers } from "next/headers";
import { getPublicForm } from "@asr/core";
import { decodeFields } from "@asr/core/tracking";
import { getDatabase, withAnon } from "@asr/db";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { EmbedHeight } from "@/components/forms/embed-height";
import { PublicForm } from "@/components/forms/public-form";
import { TrackerScript } from "@/components/tracker-script";
import { cn } from "@/components/ui/cn";
import { toClientForm } from "@/lib/page-forms";

const load = cache((formId: string) => withAnon(getDatabase(), (tx) => getPublicForm(tx, formId)));

export async function generateMetadata({ params }: { params: Promise<{ formId: string }> }): Promise<Metadata> {
  const form = await load((await params).formId);
  return form ? { title: { absolute: `${form.name} · ${form.businessName}` }, robots: { index: false } } : {};
}

/**
 * Hosted form (share the link) and embeddable form (?embed=1 in an iframe). From the forms script (pop-ups and
 * embeds, docs/CUSTOM-PAGES.md) it also gets `asr_parent=1` and the page's tracking in `asr_trk`: the page around it
 * fires the Pixel event and follows the redirect, and the form reports its height.
 */
export default async function HostedForm({ params, searchParams }: { params: Promise<{ formId: string }>; searchParams: Promise<{ embed?: string; asr_parent?: string; asr_trk?: string }> }) {
  const form = await load((await params).formId);
  if (!form) notFound();
  const sp = await searchParams;
  const embed = sp.embed === "1";
  const parent = embed && sp.asr_parent === "1";
  const parentTracking = parent && typeof sp.asr_trk === "string" ? decodeFields(sp.asr_trk) : undefined;
  return (
    <main className={cn("text-[#0b0b10]", embed ? "bg-transparent p-1" : "min-h-screen bg-[#f6f6f8] px-4 py-10 sm:py-16")}>
      <TrackerScript parent={parentTracking} />
      {embed ? <EmbedHeight formId={form.id} /> : null}
      <div className={cn("mx-auto w-full", !embed && "max-w-lg rounded-3xl bg-white p-6 shadow-sm ring-1 ring-black/5 sm:p-8")}>
        {!embed ? (
          <div className="mb-6">
            <p className="text-sm text-black/50">{form.businessName}</p>
            <h1 className="mt-1 text-2xl font-bold tracking-tight">{form.name}</h1>
          </div>
        ) : null}
        <PublicForm form={toClientForm(form)} color={form.branding.primaryColor} defaultCountry={countryFromHeader((await headers()).get("x-vercel-ip-country"))} parent={parent} />
      </div>
    </main>
  );
}
