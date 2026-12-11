import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { BookingWidget } from "@/components/booking/booking-widget";
import { TrackerScript } from "@/components/tracker-script";
import { cn } from "@/components/ui/cn";
import { loadBookingCalendar } from "@/lib/page-forms";

export const dynamic = "force-dynamic";
const load = cache((id: string) => loadBookingCalendar(id));

export async function generateMetadata({ params }: { params: Promise<{ calendarId: string }> }): Promise<Metadata> {
  const cal = await load((await params).calendarId);
  return cal ? { title: { absolute: `${cal.name} · ${cal.businessName}` } } : {};
}

/** Public booking page (share the link) and embed (?embed=1 in an iframe). */
export default async function BookingPage({ params, searchParams }: { params: Promise<{ calendarId: string }>; searchParams: Promise<{ embed?: string }> }) {
  const cal = await load((await params).calendarId);
  if (!cal) notFound();
  const embed = (await searchParams).embed === "1";
  const color = cal.branding.primaryColor && /^#[0-9a-f]{6}$/i.test(cal.branding.primaryColor) ? cal.branding.primaryColor : "#4f46e5";
  return (
    // Never in the app's dark mode; embedded, the page around the frame shows through (globals.css).
    <main data-light-page="" data-embed={embed ? "" : undefined} className={cn("text-[#0b0b10]", embed ? "bg-transparent p-1" : "min-h-screen bg-[#f6f6f8] px-4 py-10 sm:py-16")}>
      <TrackerScript />
      <div className={cn("mx-auto w-full", !embed && "max-w-xl rounded-3xl bg-white p-6 shadow-sm ring-1 ring-black/5 sm:p-8")}>
        {!embed ? (
          <div className="mb-4">
            <div className="flex items-center gap-3">
              {cal.branding.logoUrl ? (
                // The business's own logo (Settings › Business profile); its name sits beside it.
                <img src={cal.branding.logoUrl} alt="" className="h-10 w-auto max-w-40 object-contain" decoding="async" />
              ) : (
                <span aria-hidden className="grid size-10 place-items-center rounded-xl text-base font-semibold text-white" style={{ background: color }}>
                  {cal.businessName.trim().charAt(0).toUpperCase() || "•"}
                </span>
              )}
              <p className="text-sm font-medium text-black/60">{cal.businessName}</p>
            </div>
            <h1 className="mt-4 text-2xl font-bold tracking-tight">{cal.name}</h1>
            {cal.description ? <p className="mt-2 text-[15px] whitespace-pre-line text-black/70">{cal.description}</p> : null}
          </div>
        ) : null}
        <BookingWidget calendar={cal} color={color} />
      </div>
    </main>
  );
}
