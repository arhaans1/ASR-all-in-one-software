import { studentBundles, studentLevelUnlocks } from "@asr/core";
import { BookOpen, Lock } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { requirePortal } from "../_ui/load";
import { fromPrice } from "../_ui/locked";
import { PaidBanner, PortalShell } from "../_ui/shell";
import { DraftBadge } from "../_ui/draft-badge";
import { portalTx } from "@/lib/learn";
import { portalBase } from "@/lib/portal-base";

export const dynamic = "force-dynamic";
export const metadata = { title: "Learning", robots: { index: false } };

/** Learning tab: every course as a thumbnail. Bought ones open; the rest show a lock and the price. */
export default async function Learning({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ paid?: string }> }) {
  const { subAccountId: sub } = await params;
  const base = await portalBase(sub);
  const { space, color, home, contactId } = await requirePortal(sub, "/learning");
  const sp = await searchParams;
  const [bundles, levels] = await portalTx(async (tx) => [await studentBundles(tx, sub), await studentLevelUnlocks(tx, sub, contactId)] as const);
  const mine = space.courses.filter((c) => c.access).length;
  return (
    <PortalShell sub={sub} tab="learning" home={home}>
      <div className="mx-auto max-w-5xl space-y-5 px-4 py-6 sm:px-5">
        <PaidBanner show={sp.paid === "1"} what="your course" />
        {home.branding?.coverUrl ? (
          // Branding → Cover (1600×500), across the top of the courses.
          // eslint-disable-next-line @next/next/no-img-element
          <img src={home.branding.coverUrl} alt="" data-testid="portal-cover" className="aspect-[16/5] w-full rounded-2xl object-cover shadow-sm ring-1 ring-black/5" />
        ) : null}
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Learning</h1>
          <p className="mt-0.5 text-sm text-black/55">
            {space.courses.length ? `${mine} of ${space.courses.length} ${space.courses.length === 1 ? "course" : "courses"} unlocked` : "Your courses"}
          </p>
        </div>
        {space.courses.length === 0 ? (
          <div className="rounded-2xl bg-white px-6 py-12 text-center shadow-sm ring-1 ring-black/5">
            <BookOpen className="mx-auto size-8 text-black/20" aria-hidden="true" />
            <p className="mt-3 font-semibold">No courses yet</p>
            <p className="mt-1 text-sm text-black/50">Courses will show here soon.</p>
          </div>
        ) : null}
        <div className="grid grid-cols-1 gap-5 min-[420px]:grid-cols-2 lg:grid-cols-3">
          {space.courses.map((c) => {
            const pct = c.lessons ? Math.round((c.completed / c.lessons) * 100) : 0;
            const price = c.access ? null : fromPrice(c.offers);
            // Courses members open at a community level (docs/COURSES.md "Unlock at a level").
            const at = c.access ? null : (levels?.courses[c.id] ?? null);
            const levelText = at === null ? null : (levels?.level ?? 1) >= at ? "Unlock free: you've reached level " + at : `Free at level ${at}`;
            const bundle = bundles[c.id]?.length ?? 0;
            const cta = !c.access ? null : bundle ? "Open bundle" : pct === 100 ? "Review" : pct > 0 ? "Continue" : "Start";
            return (
              <Link key={c.id} href={`${base}/c/${c.id}`} className="group flex flex-col overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-black/5 transition hover:-translate-y-0.5 hover:shadow-md">
                <div
                  className="relative aspect-video bg-cover bg-center"
                  style={c.cover_image_url ? { backgroundImage: `url(${JSON.stringify(c.cover_image_url)})` } : { background: `linear-gradient(135deg, ${color}40, ${color}10)` }}
                >
                  {c.cover_image_url ? null : <BookOpen className="absolute inset-0 m-auto size-10 opacity-40" style={{ color }} aria-hidden="true" />}
                  {c.access ? (
                    pct === 100 && !bundle ? <span className="absolute top-3 right-3 rounded-full bg-emerald-600 px-2 py-0.5 text-[11px] font-semibold text-white shadow-sm">Completed</span> : null
                  ) : (
                    <span className="absolute inset-0 flex items-center justify-center bg-black/40">
                      <span className="flex size-11 items-center justify-center rounded-full bg-white/95 shadow"><Lock className="size-5 text-black/70" aria-label="Locked" /></span>
                    </span>
                  )}
                  {bundle ? <span className="absolute top-3 left-3 rounded-full bg-black/70 px-2 py-0.5 text-[11px] font-semibold text-white">Bundle · {bundle} courses</span> : null}
                  {c.status === "draft" ? <DraftBadge className={`absolute left-3 ${bundle ? "top-10" : "top-3"}`} /> : null}
                </div>
                <div className="flex flex-1 flex-col p-4">
                  <p className="leading-snug font-semibold">{c.title}</p>
                  {c.description ? <p className="mt-1 line-clamp-2 text-sm text-black/55">{c.description}</p> : null}
                  <div className="mt-auto pt-4">
                    {c.access && !bundle ? (
                      <>
                        <div className="flex items-center gap-2">
                          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-black/5"><div className="h-full rounded-full" style={{ width: `${pct}%`, backgroundColor: home.branding?.accentColor ?? color }} /></div>
                          <span className="text-xs font-semibold text-black/60 tabular-nums">{pct}%</span>
                        </div>
                        <p className="mt-1.5 flex items-center justify-between text-xs text-black/50">
                          <span>{c.completed} of {c.lessons} lessons</span>
                          <span className="font-semibold group-hover:underline" style={{ color }}>{cta} →</span>
                        </p>
                      </>
                    ) : c.access ? (
                      <p className="text-xs font-semibold group-hover:underline" style={{ color }}>{cta} →</p>
                    ) : (
                      <>
                        {levelText ? <p className="text-sm font-medium" style={{ color }} data-level-unlock={at}>{levelText}</p> : null}
                        {price || !levelText ? <p className={levelText ? "mt-0.5 text-xs text-black/50" : "text-sm font-semibold"} style={levelText ? undefined : { color }}>{levelText && price ? `or ${price}` : (price ?? "Locked")}</p> : null}
                      </>
                    )}
                  </div>
                </div>
              </Link>
            );
          })}
        </div>
      </div>
    </PortalShell>
  );
}
