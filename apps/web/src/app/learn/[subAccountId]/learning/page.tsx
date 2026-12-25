import { studentBundles, studentLevelUnlocks } from "@asr/core";
import { BookOpen, Lock } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { requirePortal } from "../_ui/load";
import { fromPrice } from "../_ui/locked";
import { PaidBanner, PortalShell } from "../_ui/shell";
import { DraftBadge } from "../_ui/draft-badge";
import { EmptyState, PageTitle, PortalCanvas } from "../_ui/ui";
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
      <PortalCanvas width="max-w-5xl" className="space-y-6">
        <PaidBanner show={sp.paid === "1"} what="your course" />
        {home.branding?.coverUrl ? (
          // Branding → Cover (1600×500), across the top of the courses.
          // eslint-disable-next-line @next/next/no-img-element
          <img src={home.branding.coverUrl} alt="" data-testid="portal-cover" className="aspect-[16/5] w-full rounded-2xl object-cover shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06]" />
        ) : null}
        <PageTitle title="Learning" sub="Your courses">
          {space.courses.length ? (
            <p data-courses-unlocked className="inline-flex items-center gap-2 self-start rounded-full bg-[var(--primary-soft)] px-4 py-2 text-[15px] font-semibold text-[var(--primary-ink)] tabular-nums sm:self-auto">
              <BookOpen className="size-4 shrink-0" aria-hidden="true" /> {mine} of {space.courses.length} {space.courses.length === 1 ? "course" : "courses"} unlocked
            </p>
          ) : null}
        </PageTitle>
        {space.courses.length === 0 ? (
          <EmptyState icon={BookOpen} title="No courses yet" color={color}>
            Courses will show here soon.
          </EmptyState>
        ) : null}
        <div className="grid grid-cols-1 gap-4 min-[520px]:grid-cols-2 sm:gap-5 lg:grid-cols-3">
          {space.courses.map((c) => {
            const pct = c.lessons ? Math.round((c.completed / c.lessons) * 100) : 0;
            const price = c.access ? null : fromPrice(c.offers);
            // Courses members open at a community level (docs/COURSES.md "Unlock at a level").
            const at = c.access ? null : (levels?.courses[c.id] ?? null);
            const levelText = at === null ? null : (levels?.level ?? 1) >= at ? "Unlock free: you've reached level " + at : `Free at level ${at}`;
            const bundle = bundles[c.id]?.length ?? 0;
            const cta = !c.access ? null : bundle ? "Open bundle" : pct === 100 ? "Review" : pct > 0 ? "Continue" : "Start";
            return (
              <Link key={c.id} href={`${base}/c/${c.id}`} className="group flex flex-col overflow-hidden rounded-2xl bg-white shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06] transition hover:-translate-y-0.5 hover:shadow-md active:scale-[0.99]">
                <div
                  className="relative aspect-video bg-cover bg-center"
                  style={c.cover_image_url ? { backgroundImage: `url(${JSON.stringify(c.cover_image_url)})` } : { background: `linear-gradient(135deg, ${color}40, ${color}10)` }}
                >
                  {c.cover_image_url ? null : <BookOpen className="absolute inset-0 m-auto size-10 opacity-40" style={{ color: "var(--primary-ink)" }} aria-hidden="true" />}
                  {c.access ? (
                    pct === 100 && !bundle ? <span className="absolute top-3 right-3 rounded-full bg-emerald-700 px-2.5 py-0.5 text-[13px] font-semibold text-[#fff] shadow-sm">Completed</span> : null
                  ) : (
                    <span className="absolute inset-0 flex items-center justify-center bg-black/40">
                      <span className="flex size-11 items-center justify-center rounded-full bg-white/95 shadow"><Lock className="size-5 text-[var(--text-soft)]" aria-label="Locked" /></span>
                    </span>
                  )}
                  {bundle ? <span className="absolute top-3 left-3 rounded-full bg-black/70 px-2 py-0.5 text-[13px] font-semibold text-white">Bundle · {bundle} courses</span> : null}
                  {c.status === "draft" ? <DraftBadge className={`absolute left-3 ${bundle ? "top-10" : "top-3"}`} /> : null}
                </div>
                <div className="flex flex-1 flex-col p-4">
                  <p className="text-lg leading-snug font-semibold text-[var(--text)]">{c.title}</p>
                  {c.description ? <p className="mt-1.5 line-clamp-2 text-[15px] text-[var(--text-soft)]">{c.description}</p> : null}
                  <div className="mt-auto pt-4">
                    {c.access && !bundle ? (
                      <>
                        <div className="flex items-center gap-2">
                          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-black/5"><div className="h-full rounded-full" style={{ width: `${pct}%`, backgroundColor: home.branding?.accentColor ?? color }} /></div>
                          <span className="text-sm font-semibold text-[var(--text)] tabular-nums">{pct}%</span>
                        </div>
                        <p className="mt-2 flex items-center justify-between gap-2 text-sm text-[var(--muted)]">
                          <span>{c.completed} of {c.lessons} lessons</span>
                          <span className="font-semibold group-hover:underline" style={{ color: "var(--primary-ink)" }}>{cta} →</span>
                        </p>
                      </>
                    ) : c.access ? (
                      <p className="text-sm font-semibold group-hover:underline" style={{ color: "var(--primary-ink)" }}>{cta} →</p>
                    ) : (
                      <>
                        {levelText ? <p className="text-sm font-medium" style={{ color: "var(--primary-ink)" }} data-level-unlock={at}>{levelText}</p> : null}
                        {price || !levelText ? <p className={levelText ? "mt-0.5 text-[13px] text-[var(--muted)]" : "text-[15px] font-semibold"} style={levelText ? undefined : { color: "var(--primary-ink)" }}>{levelText && price ? `or ${price}` : (price ?? "Locked")}</p> : null}
                      </>
                    )}
                  </div>
                </div>
              </Link>
            );
          })}
        </div>
      </PortalCanvas>
    </PortalShell>
  );
}
