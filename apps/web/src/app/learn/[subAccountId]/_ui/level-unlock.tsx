import { LEVEL_POINTS } from "@asr/core";
import { Trophy } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { unlockCourseAction } from "../actions";
import { portalBase } from "@/lib/portal-base";

/**
 * A locked course that members open themselves at a community level (docs/COURSES.md "Unlock at a level"): an Unlock
 * button once they're there, otherwise how far they have to go.
 */
export async function LevelUnlock({ sub, courseId, at, level, points, color }: { sub: string; courseId: string; at: number; level: number; points: number; color: string }) {
  const base = await portalBase(sub);
  const reached = level >= at;
  const toGo = Math.max(0, (LEVEL_POINTS[at - 1] ?? 0) - points);
  return (
    <section className="rounded-2xl bg-white p-6 text-center shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06] sm:p-8" aria-label="Unlock with your level">
      <span className="mx-auto flex size-12 items-center justify-center rounded-full" style={{ backgroundColor: `${color}1a`, color }}>
        <Trophy className="size-5" aria-hidden="true" />
      </span>
      {reached ? (
        <>
          <p className="mx-auto mt-4 max-w-sm text-[15px] text-[var(--text-soft)]">You&apos;ve reached level {at} in the community, so this course is yours for free.</p>
          <form action={unlockCourseAction.bind(null, sub, courseId)} className="mt-5">
            <button type="submit" className="rounded-xl px-5 py-3 text-[15px] font-semibold text-white shadow-sm hover:opacity-90" style={{ backgroundColor: color }}>
              Unlock this course
            </button>
          </form>
        </>
      ) : (
        <>
          <p className="mx-auto mt-4 max-w-sm text-[15px] text-[var(--text-soft)]">
            Reach level {at} in the community to open this course for free. You&apos;re level {level}: {toGo.toLocaleString("en-IN")} {toGo === 1 ? "point" : "points"} to go.
          </p>
          <p className="mt-2 text-sm text-[var(--muted)]">
            Posts, comments, likes on your posts and comments, and finished lessons earn points. <Link href={`${base}/leaderboard`} className="font-medium underline" style={{ color: "var(--primary-ink)" }}>See the leaderboard</Link>
          </p>
        </>
      )}
    </section>
  );
}
