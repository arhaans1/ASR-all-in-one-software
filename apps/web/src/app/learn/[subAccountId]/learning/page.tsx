import { studentBundles, studentLevelUnlocks } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { Lock } from "lucide-react";
import Link from "next/link";
import { requirePortal } from "../_ui/load";
import { fromPrice } from "../_ui/locked";
import { PaidBanner, PortalShell } from "../_ui/shell";

export const dynamic = "force-dynamic";
export const metadata = { title: "Learning", robots: { index: false } };

/** Learning tab: every course as a thumbnail. Bought ones open; the rest show a lock and the price. */
export default async function Learning({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ paid?: string }> }) {
  const { subAccountId: sub } = await params;
  const { space, color, home, contactId } = await requirePortal(sub);
  const sp = await searchParams;
  const [bundles, levels] = await withService(getDatabase(), async (tx) => [await studentBundles(tx, sub), await studentLevelUnlocks(tx, sub, contactId)] as const);
  return (
    <PortalShell sub={sub} tab="learning" home={home}>
      <div className="mx-auto max-w-5xl space-y-4 px-4 py-5 sm:px-5">
        <PaidBanner show={sp.paid === "1"} what="your course" />
        <h1 className="text-xl font-bold">Learning</h1>
        {space.courses.length === 0 ? <p className="rounded-2xl bg-white p-8 text-center text-black/60 shadow-sm ring-1 ring-black/5">Courses will show here soon.</p> : null}
        <div className="grid grid-cols-1 gap-4 min-[420px]:grid-cols-2 lg:grid-cols-3">
          {space.courses.map((c) => {
            const pct = c.lessons ? Math.round((c.completed / c.lessons) * 100) : 0;
            const price = c.access ? null : fromPrice(c.offers);
            // Courses members open at a community level (docs/COURSES.md "Unlock at a level").
            const at = c.access ? null : (levels?.courses[c.id] ?? null);
            const levelText = at === null ? null : (levels?.level ?? 1) >= at ? "Unlock free: you've reached level " + at : `Free at level ${at}`;
            return (
              <Link key={c.id} href={`/learn/${sub}/c/${c.id}`} className="group overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-black/5 transition hover:shadow-md">
                <div
                  className="relative aspect-video bg-cover bg-center"
                  style={c.cover_image_url ? { backgroundImage: `url(${JSON.stringify(c.cover_image_url)})` } : { background: `linear-gradient(135deg, ${color}33, ${color}0d)` }}
                >
                  {c.access ? null : (
                    <span className="absolute inset-0 flex items-center justify-center bg-black/45">
                      <span className="flex size-11 items-center justify-center rounded-full bg-white/90"><Lock className="size-5 text-black/70" aria-label="Locked" /></span>
                    </span>
                  )}
                </div>
                <div className="p-4">
                  <p className="font-semibold">{c.title}</p>
                  {!c.access && bundles[c.id]?.length ? <p className="mt-1 text-xs text-black/50">Bundle · {bundles[c.id]!.length} courses</p> : null}
                  {c.access && bundles[c.id]?.length ? (
                    <p className="mt-2 text-xs text-black/50">Bundle · {bundles[c.id]!.length} courses</p>
                  ) : c.access ? (
                    <>
                      <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-black/5"><div className="h-full" style={{ width: `${pct}%`, backgroundColor: color }} /></div>
                      <p className="mt-1.5 text-xs text-black/50">{c.completed} of {c.lessons} lessons · {pct}%</p>
                    </>
                  ) : (
                    <>
                      {levelText ? <p className="mt-2 text-sm font-medium" style={{ color }} data-level-unlock={at}>{levelText}</p> : null}
                      {price || !levelText ? <p className={levelText ? "mt-0.5 text-xs text-black/50" : "mt-2 text-sm font-medium"} style={levelText ? undefined : { color }}>{levelText && price ? `or ${price}` : (price ?? "Locked")}</p> : null}
                    </>
                  )}
                </div>
              </Link>
            );
          })}
        </div>
      </div>
    </PortalShell>
  );
}
