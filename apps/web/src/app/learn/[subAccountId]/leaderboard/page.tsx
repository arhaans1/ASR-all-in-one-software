import { leaderboardPeriod, LEVEL_POINTS, levelFor, POINTS_FOR, studentLeaderboard } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { requirePortal } from "../_ui/load";
import { Avatar } from "../_ui/level";
import { PortalShell } from "../_ui/shell";
import { portalTx } from "@/lib/learn";
import { portalBase } from "@/lib/portal-base";

export const dynamic = "force-dynamic";
export const metadata = { title: "Leaderboard", robots: { index: false } };

const PERIODS = [
  { key: "7d", label: "7 days" },
  { key: "30d", label: "30 days" },
  { key: "all", label: "All time" },
] as const;

/** Leaderboard tab: your level and progress, the top members for a period, and members per level. */
export default async function Leaderboard({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ p?: string }> }) {
  const { subAccountId: sub } = await params;
  const base = await portalBase(sub);
  const portal = await requirePortal(sub, "/leaderboard");
  const period = leaderboardPeriod((await searchParams).p);
  const board = await portalTx((tx) => studentLeaderboard(tx, sub, portal.contactId, period));
  const { color, home } = portal;
  const me = board?.me ?? { points: 0, level: 1, period_points: 0, rank: null };
  const lv = levelFor(me.points);
  const pct = lv.nextAt === null ? 100 : Math.round(((me.points - lv.from) / (lv.nextAt - lv.from)) * 100);
  const total = Math.max(board?.members ?? 0, 1);
  return (
    <PortalShell sub={sub} tab="leaderboard" home={home}>
      <div className="mx-auto grid max-w-5xl items-start gap-5 px-4 py-5 sm:px-5 lg:grid-cols-[320px_minmax(0,1fr)]">
          <section className="rounded-2xl bg-white p-5 shadow-sm ring-1 ring-black/5 lg:col-start-1 lg:row-start-1">
            <div className="flex items-center gap-4">
              <Avatar name={home.student.first_name ?? home.student.email ?? "?"} level={lv.level} color={color} size="lg" />
              <div>
                <p className="text-lg font-bold">Level {lv.level}</p>
                <p className="text-sm text-black/60">
                  {me.points} {me.points === 1 ? "point" : "points"}
                  {me.rank ? ` · #${me.rank} ${PERIODS.find((x) => x.key === period)!.label.toLowerCase()}` : ""}
                </p>
              </div>
            </div>
            <div className="mt-4 h-2 overflow-hidden rounded-full bg-black/5">
              <div className="h-full rounded-full" style={{ width: `${pct}%`, backgroundColor: color }} />
            </div>
            <p className="mt-1.5 text-xs text-black/55">{lv.toNext === null ? "Top level. Amazing!" : `${lv.toNext} ${lv.toNext === 1 ? "point" : "points"} to level ${lv.level + 1}`}</p>
          </section>
        <section className="min-w-0 space-y-3 lg:col-start-2 lg:row-span-2 lg:row-start-1">
          <div className="flex items-center justify-between gap-3">
            <h1 className="text-xl font-bold">Leaderboard</h1>
            <nav aria-label="Period" className="flex rounded-full bg-black/5 p-0.5 text-sm">
              {PERIODS.map((x) => (
                <Link
                  key={x.key}
                  href={`${base}/leaderboard?p=${x.key}`}
                  aria-current={x.key === period ? "page" : undefined}
                  className={`rounded-full px-3 py-1 whitespace-nowrap ${x.key === period ? "bg-white font-semibold shadow-sm" : "text-black/60"}`}
                >
                  {x.label}
                </Link>
              ))}
            </nav>
          </div>
          {!board?.top.length ? (
            <p className="rounded-2xl bg-white p-8 text-center text-black/60 shadow-sm ring-1 ring-black/5">No points yet in this period. Post, comment or finish a lesson to get on the board.</p>
          ) : (
            <ol className="overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-black/5">
              {board.top.map((r) => (
                <li key={r.contact_id} className={`flex items-center gap-3 border-b border-black/5 px-4 py-3 last:border-0 ${r.me ? "bg-black/[0.03]" : ""}`}>
                  <span className={`w-7 text-center text-sm font-bold ${r.rank <= 3 ? "" : "text-black/40"}`}>{r.rank <= 3 ? ["🥇", "🥈", "🥉"][r.rank - 1] : r.rank}</span>
                  <Avatar name={r.name} level={r.level} color={color} />
                  <span className="min-w-0 flex-1 truncate font-medium">
                    {r.name}
                    {r.me ? <span className="ml-1.5 text-xs font-normal text-black/45">(you)</span> : null}
                  </span>
                  <span className="shrink-0 text-sm font-semibold" style={{ color }}>
                    +{r.points}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </section>
        <div className="space-y-4 lg:col-start-1 lg:row-start-2">
          <section className="rounded-2xl bg-white p-5 shadow-sm ring-1 ring-black/5">
            <h2 className="text-sm font-semibold">Levels</h2>
            <ul className="mt-2 space-y-1.5 text-sm">
              {(board?.levels ?? []).map((l) => (
                <li key={l.level} className={`flex items-center justify-between gap-2 ${l.level === lv.level ? "font-semibold" : "text-black/70"}`}>
                  <span>
                    Level {l.level} <span className="text-xs font-normal text-black/40">({LEVEL_POINTS[l.level - 1]}+ points)</span>
                  </span>
                  <span className="text-xs text-black/50">{Math.round((l.members / total) * 100)}% of members</span>
                </li>
              ))}
            </ul>
          </section>
          <p className="px-1 text-xs leading-relaxed text-black/50">
            How to earn points: a post {POINTS_FOR.post}, a comment {POINTS_FOR.comment}, each like on your posts and comments {POINTS_FOR.likeReceived}, each lesson you finish {POINTS_FOR.lesson}.
          </p>
        </div>
      </div>
    </PortalShell>
  );
}
