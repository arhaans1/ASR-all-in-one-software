import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache, type CSSProperties } from "react";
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

/**
 * Public booking page (share the link) and embed (?embed=1 in an iframe). A clean default in the business's brand
 * colour (docs/CALENDARS.md "Booking page"): its logo (else its name), the host's photo and name and the meeting's details
 * beside the month and times on a computer, one column on a phone; the card sits in the middle of the screen. Inside a funnel the booking section takes the funnel's look instead.
 */
export default async function BookingPage({ params, searchParams }: { params: Promise<{ calendarId: string }>; searchParams: Promise<{ embed?: string }> }) {
  const cal = await load((await params).calendarId);
  if (!cal) notFound();
  const embed = (await searchParams).embed === "1";
  const color = cal.branding.primaryColor && /^#[0-9a-f]{6}$/i.test(cal.branding.primaryColor) ? cal.branding.primaryColor : "#4f46e5";
  return (
    // Never in the app's dark mode; embedded, the page around the frame shows through (globals.css).
    <main
      data-light-page=""
      data-embed={embed ? "" : undefined}
      className={cn("text-[#0b0b10]", embed ? "bg-transparent p-1" : "flex min-h-dvh flex-col justify-center px-3 py-6 sm:px-6 sm:py-10")}
      style={{ "--p-text": color, ...(embed ? {} : { background: `linear-gradient(180deg, color-mix(in srgb, ${color} 7%, #f7f7f9) 0, #f7f7f9 22rem)` }) } as CSSProperties}
    >
      <TrackerScript />
      <div className={cn("mx-auto w-full", !embed && "max-w-5xl rounded-3xl bg-white p-5 shadow-[0_1px_2px_rgba(0,0,0,0.04),0_12px_40px_-12px_rgba(0,0,0,0.12)] ring-1 ring-black/5 sm:p-8")}>
        <BookingWidget calendar={cal} color={color} host={embed ? undefined : { name: cal.businessName, logoUrl: cal.branding.logoUrl }} titleAs="h1" surface="#ffffff" />
      </div>
    </main>
  );
}
