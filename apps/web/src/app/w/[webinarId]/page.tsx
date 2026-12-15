import { getPublicWebinar, pixelSnippet, sessionOptions, webinarMetaPixel } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { CalendarClock } from "lucide-react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { TrackerScript } from "@/components/tracker-script";
import { RegisterForm } from "./register-form";

export const dynamic = "force-dynamic";
const load = cache((id: string) => withService(getDatabase(), (tx) => getPublicWebinar(tx, id)));

export async function generateMetadata({ params }: { params: Promise<{ webinarId: string }> }): Promise<Metadata> {
  const w = await load((await params).webinarId);
  return w ? { title: { absolute: `${w.title} · ${w.business_name}` } } : {};
}

/** Public webinar registration page. */
export default async function WebinarRegistration({ params }: { params: Promise<{ webinarId: string }> }) {
  const w = await load((await params).webinarId);
  if (!w || w.status !== "published") notFound();
  const color = w.branding?.primaryColor && /^#[0-9a-f]{6}$/i.test(w.branding.primaryColor) ? w.branding.primaryColor : "#4f46e5";
  const now = new Date();
  const sessions = sessionOptions(w, now).map((s) => ({ iso: s.at.toISOString(), kind: s.kind }));
  // The Meta Pixel when the webinar sends CompleteRegistration: PageView here, and the sign-up's browser copy.
  const pixel = await webinarMetaPixel((fn) => withService(getDatabase(), fn), w.id).catch(() => null);
  return (
    <main data-light-page="" className="min-h-screen bg-[#f6f6f8] px-4 py-10 text-[#0b0b10] sm:py-16">
      <TrackerScript />
      {pixel ? <div hidden suppressHydrationWarning dangerouslySetInnerHTML={{ __html: pixelSnippet(pixel.pixelId) }} /> : null}
      <div className="mx-auto grid max-w-4xl gap-8 md:grid-cols-[1fr_380px]">
        <div>
          <p className="text-sm font-semibold uppercase tracking-wide" style={{ color }}>Free {w.kind === "live" ? "live " : ""}masterclass</p>
          <h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">{w.title}</h1>
          {w.description ? <p className="mt-4 text-lg whitespace-pre-line text-black/70">{w.description}</p> : null}
          <p className="mt-6 inline-flex items-center gap-2 text-sm text-black/60"><CalendarClock className="size-4" /> {w.durationMinutes} minutes · {w.host ? `with ${w.host}` : `by ${w.business_name}`}</p>
        </div>
        <div className="rounded-3xl bg-white p-6 shadow-sm ring-1 ring-black/5">
          {sessions.length ? <RegisterForm webinarId={w.id} sessions={sessions} color={color} hasPassword={w.hasPassword} serverNow={now.getTime()} timeZone={w.timezone} metaEvent={pixel?.event ?? null} /> : <p className="text-center text-black/60">Registration is closed for now.</p>}
        </div>
      </div>
    </main>
  );
}
