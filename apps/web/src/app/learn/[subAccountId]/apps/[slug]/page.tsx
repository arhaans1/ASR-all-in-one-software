import { studentApp } from "@asr/core";
import { ArrowLeft, Lock } from "lucide-react";
import { notFound } from "next/navigation";
import { IntentLink as Link } from "@/components/intent-link";
import { portalTx } from "@/lib/learn";
import { portalBase } from "@/lib/portal-base";
import { AppFrame } from "../../_ui/apps/app-frame";
import { tierLine } from "../../_ui/apps/app-cards";
import { eCard, eMuted, ePrimary } from "../../_ui/engagement/styles";
import { requirePortal } from "../../_ui/load";
import { PortalShell } from "../../_ui/shell";
import { PortalCanvas } from "../../_ui/ui";

export const dynamic = "force-dynamic";
export const metadata = { title: "App", robots: { index: false } };

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * One mini app (docs/COMMUNITY.md "Mini apps"), the same in the community and inside a course (`?course=<id>` brings
 * the member back to it): the team's code in a sandboxed frame with the member's saved state, or, when a tier opens
 * it, who it's for. In a team member's "Preview as member" it runs, but nothing it saves is kept.
 */
export default async function MiniApp({ params, searchParams }: { params: Promise<{ subAccountId: string; slug: string }>; searchParams: Promise<{ course?: string }> }) {
  const { subAccountId: sub, slug } = await params;
  const { course } = await searchParams;
  if (!/^[A-Za-z0-9-]{2,60}$/.test(slug)) notFound();
  const fromCourse = course && uuid.test(course) ? course : null;
  const base = await portalBase(sub);
  const { contactId, home, preview, color } = await requirePortal(sub, `/apps/${slug}${fromCourse ? `?course=${fromCourse}` : ""}`);
  const app = await portalTx((tx) => studentApp(tx, sub, contactId, slug));
  const back = fromCourse ? { href: `${base}/c/${fromCourse}`, label: "Back to the course" } : { href: `${base}/apps`, label: "Apps" };
  return (
    <PortalShell sub={sub} tab={fromCourse ? "learning" : "apps"} home={home}>
      <PortalCanvas width="max-w-4xl" className="space-y-3" data-mini-app={app?.slug ?? slug}>
        <Link href={back.href} className="inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-[var(--link)] hover:underline">
          <ArrowLeft className="size-4" aria-hidden="true" /> {back.label}
        </Link>
        {!app ? (
          <div className={`${eCard} px-6 py-10 text-center`}>
            <p className="font-semibold">This app isn&apos;t available</p>
            <Link href={`${base}/apps`} className={`${ePrimary} mt-5`}>
              See all apps
            </Link>
          </div>
        ) : app.locked || app.html === undefined ? (
          <div className={`${eCard} px-6 py-10 text-center`} data-app-locked>
            <span className="mx-auto flex size-12 items-center justify-center rounded-full bg-[var(--surface-alt)]">
              <Lock className="size-5 text-[var(--muted)]" aria-hidden="true" />
            </span>
            <h1 className="mt-4 text-lg font-semibold">{app.name}</h1>
            {app.description ? <p className={`mx-auto mt-1 max-w-sm text-sm ${eMuted}`}>{app.description}</p> : null}
            <p className="mx-auto mt-3 max-w-sm text-[15px]">{tierLine(app.tiers)}. Upgrade your membership to open it.</p>
          </div>
        ) : (
          <>
            <div className="px-1">
              <h1 className="text-2xl leading-tight font-bold tracking-tight break-words sm:text-[28px]">{app.name}</h1>
              {app.description ? <p className={`mt-1 text-sm ${eMuted}`}>{app.description}</p> : null}
              {preview ? <p className={`mt-1 text-[13px] font-medium ${eMuted}`}>Preview: nothing this app saves is kept.</p> : null}
            </div>
            <AppFrame
              sub={sub}
              title={app.name}
              code={{ html: app.html ?? "", css: app.css ?? "", js: app.js ?? "" }}
              boot={{
                app: { id: app.id, slug: app.slug, name: app.name, version: app.version },
                member: { firstName: home.student.first_name?.trim() || null },
                state: app.state ?? {},
                allowedEvents: app.allowed_events ?? [],
                checkinsEnabled: !!app.checkins,
                placement: fromCourse ? "courses" : "community",
                brand: color,
                preview,
              }}
            />
          </>
        )}
      </PortalCanvas>
    </PortalShell>
  );
}
