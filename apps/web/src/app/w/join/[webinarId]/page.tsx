import { getPublicWebinar } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import type { Metadata } from "next";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { cache } from "react";
import { joinCookieName } from "@/lib/webinar-join";
import { TrackerScript } from "@/components/tracker-script";
import { JoinClient } from "./join-client";

export const dynamic = "force-dynamic";
const load = cache((id: string) => withService(getDatabase(), (tx) => getPublicWebinar(tx, id)));

export async function generateMetadata({ params }: { params: Promise<{ webinarId: string }> }): Promise<Metadata> {
  const w = await load((await params).webinarId);
  return { title: w ? { absolute: `Join: ${w.title} · ${w.business_name}` } : "Join the webinar", robots: { index: false } };
}

/**
 * The tracked join link. People with a signed link (or who joined before on this device) go straight
 * in; others type their email. Joining is done by the browser (not on page load), so link previews and
 * mail scanners don't count as attendance.
 */
export default async function JoinPage({ params, searchParams }: { params: Promise<{ webinarId: string }>; searchParams: Promise<{ t?: string | string[] }> }) {
  const { webinarId } = await params;
  const w = await load(webinarId);
  if (!w) notFound();
  const t = (await searchParams).t;
  const token = typeof t === "string" && t.length <= 200 ? t : null;
  const hasCookie = Boolean((await cookies()).get(joinCookieName(webinarId))?.value);
  const color = w.branding?.primaryColor && /^#[0-9a-f]{6}$/i.test(w.branding.primaryColor) ? w.branding.primaryColor : "#4f46e5";
  return (
    <main data-light-page="" className="flex min-h-screen items-center justify-center bg-[#f6f6f8] px-4 py-10 text-[#0b0b10]">
      <TrackerScript />
      <div className="w-full max-w-md rounded-3xl bg-white p-6 shadow-sm ring-1 ring-black/5 sm:p-8">
        <p className="text-sm font-semibold uppercase tracking-wide" style={{ color }}>
          {w.host ? `With ${w.host}` : w.business_name}
        </p>
        <h1 className="mt-1 text-2xl font-bold tracking-tight">{w.title}</h1>
        <JoinClient webinarId={w.id} token={token} hasCookie={hasCookie} color={color} hasPassword={w.hasPassword} startsAt={w.kind === "live" && w.startsAt ? new Date(w.startsAt).toISOString() : null} />
      </div>
    </main>
  );
}
