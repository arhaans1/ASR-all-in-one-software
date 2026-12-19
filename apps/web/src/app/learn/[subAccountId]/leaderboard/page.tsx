import { boardPeriod, BOARD_FILTERS, studentBoard, studentEngagement, studentPointsLog, studentTierBadges, type BoardFilter, type TierBadge as TierBadgeData } from "@asr/core";
import { ChevronDown, Filter, Flag, Trophy } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { portalTx } from "@/lib/learn";
import { portalBase } from "@/lib/portal-base";
import { HowToEarn } from "../_ui/engagement/how-to-earn";
import { MyPoints } from "../_ui/engagement/my-points";
import { EngagementPulse } from "../_ui/engagement/pulse";
import { eCard, eMuted, eSegment, eSegments, MEDALS } from "../_ui/engagement/styles";
import { Avatar } from "../_ui/level";
import { requirePortal } from "../_ui/load";
import { PortalShell } from "../_ui/shell";
import { TierBadge } from "../_ui/tier-badge";
import { EmptyState, PageTitle } from "../_ui/ui";

export const dynamic = "force-dynamic";
export const metadata = { title: "Leaderboard", robots: { index: false } };

const PERIODS = [
  { key: "week", label: "This week", mine: "this week" },
  { key: "month", label: "This month", mine: "this month" },
  { key: "all", label: "All time", mine: "of all time" },
] as const;
const FILTER_LABELS: Record<BoardFilter, string> = { group: "Group", tier: "Tier", badge: "Badge", team: "Team" };

/**
 * Leaderboard tab (docs/COMMUNITY.md "Leaderboard"): a podium and the ranked table for this week (from Monday), this
 * month or all time on the account's clock, narrowed to a group, tier, badge or team; my rank, my points and how to
 * earn them, and the levels. The old ?p=7d / 30d links open this week / this month.
 */
export default async function Leaderboard({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ p?: string; f?: string }> }) {
  const { subAccountId: sub } = await params;
  const sp = await searchParams;
  const base = await portalBase(sub);
  const portal = await requirePortal(sub, "/leaderboard");
  const period = boardPeriod(sp.p);
  const [fk, fid] = typeof sp.f === "string" ? sp.f.split(":") : [];
  const filter = (BOARD_FILTERS as readonly string[]).includes(fk ?? "") && /^[0-9a-f-]{36}$/i.test(fid ?? "") ? (fk as BoardFilter) : null;
  const [board, engagement, log, tiers] = await portalTx(async (tx) => {
    const [b, e, l] = await Promise.all([
      studentBoard(tx, sub, portal.contactId, { period, filter, filterId: filter ? fid : null, limit: 50 }),
      studentEngagement(tx, sub, portal.contactId),
      studentPointsLog(tx, sub, portal.contactId, null, 25),
    ]);
    const ids = (b?.rows ?? []).map((r) => r.contact_id).filter((x): x is string => !!x);
    const t = ids.length ? await studentTierBadges(tx, sub, ids).catch(() => ({}) as Record<string, TierBadgeData>) : ({} as Record<string, TierBadgeData>);
    return [b, e, l, t] as const;
  });
  const { color, home } = portal;
  const timeZone = engagement?.timezone ?? "Asia/Kolkata";
  const me = board?.me ?? { points: 0, rank: null, in_board: true, total: 0, level: 1, hide_name: false };
  const p = PERIODS.find((x) => x.key === period)!;
  const rows = board?.rows ?? [];
  const podium = rows.filter((r) => r.rank <= 3).slice(0, 3);
  const options = board
    ? (
        [
          ["group", board.filters.groups],
          ["tier", board.filters.tiers],
          ["badge", board.filters.badges],
          ["team", board.filters.teams],
        ] as const
      ).flatMap(([k, list]) => list.map((o) => ({ key: `${k}:${o.id}`, label: `${FILTER_LABELS[k]}: ${o.name}` })))
    : [];
  const current = filter ? (options.find((o) => o.key === `${filter}:${fid}`)?.label ?? "Everyone") : "Everyone";
  const href = (next: { p?: string; f?: string | null }) => {
    const q = new URLSearchParams();
    q.set("p", next.p ?? period);
    const f = next.f === undefined ? (filter ? `${filter}:${fid}` : null) : next.f;
    if (f) q.set("f", f);
    return `${base}/leaderboard?${q}`;
  };
  const pointsWord = (n: number) => `${n} ${n === 1 ? "point" : "points"}`;
  const total = Math.max(board?.members ?? 0, 1);
  // "Level 2 · Explorer": the portal's own level names (docs/COMMUNITY.md "Levels").
  const levelName = new Map((board?.levels ?? []).map((l) => [l.level, l.name]));
  const levelLabel = (n: number) => {
    const name = levelName.get(n);
    return name && name !== `Level ${n}` ? `Level ${n} · ${name}` : `Level ${n}`;
  };

  return (
    <PortalShell sub={sub} tab="leaderboard" home={home}>
      <div className="mx-auto grid max-w-6xl items-start gap-5 px-4 pt-4 pb-6 text-[var(--text)] sm:px-6 sm:pt-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <section className="min-w-0 space-y-4" aria-label="Rankings">
          <PageTitle title="Leaderboard" sub={filter ? current : "Everyone in the community"}>
            <nav aria-label="Period" className={`${eSegments} grid grid-cols-3 sm:flex`}>
              {PERIODS.map((x) => (
                <Link key={x.key} href={href({ p: x.key })} aria-current={x.key === period ? "page" : undefined} className={eSegment(x.key === period)}>
                  {x.label}
                </Link>
              ))}
            </nav>
          </PageTitle>

          <div className="flex flex-wrap items-center justify-between gap-2">
            {engagement?.earns === false ? (
              <p data-my-rank className={`text-sm ${eMuted}`}>Team accounts don't earn points, so you're not ranked here.</p>
            ) : (
              <p data-my-rank className="text-sm font-semibold">
                {pointsWord(me.points)}
                {me.rank ? ` · #${me.rank} ${p.mine}` : ` ${p.mine}`}
                {me.hide_name ? <span className={`ml-1.5 font-normal ${eMuted}`}>(shown to others as Anonymous)</span> : null}
              </p>
            )}
            {options.length ? (
              <details className="group relative">
                <summary className={`${eSegment(!!filter)} cursor-pointer list-none border border-[var(--border)] [&::-webkit-details-marker]:hidden`}>
                  <Filter className="mr-1.5 size-4" aria-hidden="true" /> {current} <ChevronDown className="ml-1 size-4 transition group-open:rotate-180 motion-reduce:transition-none" aria-hidden="true" />
                </summary>
                <ul className={`${eCard} absolute right-0 z-20 mt-1 max-h-80 w-64 max-w-[calc(100vw-32px)] overflow-y-auto p-1 shadow-sm`}>
                  {[{ key: "", label: "Everyone" }, ...options].map((o) => (
                    <li key={o.key || "all"}>
                      <Link href={href({ f: o.key || null })} aria-current={(o.key || null) === (filter ? `${filter}:${fid}` : null) ? "true" : undefined} className="flex min-h-11 items-center rounded-[var(--radius-control,12px)] px-3 text-sm hover:bg-[var(--surface-alt)] aria-[current]:font-semibold aria-[current]:text-[var(--primary)]">
                        {o.label}
                      </Link>
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </div>

          {!rows.length ? (
            <EmptyState icon={Trophy} title="No points yet in this period" color={color}>
              Post, comment or finish a lesson to get on the board.
            </EmptyState>
          ) : (
            <>
              <div data-podium className="grid grid-cols-3 items-end gap-2 sm:gap-3">
                {[podium[1], podium[0], podium[2]].map((r, i) =>
                  r ? (
                    <div key={`${r.rank}-${r.contact_id ?? r.name}`} className={`${eCard} flex flex-col items-center px-2 pt-4 pb-3 text-center ${r.rank === 1 ? "sm:pb-6" : ""} ${r.me ? "ring-2 ring-[var(--primary)]" : ""}`}>
                      <span className="mb-2 flex size-7 items-center justify-center rounded-full text-xs font-bold text-white" style={{ backgroundColor: MEDALS[r.rank - 1] }} aria-label={`Rank ${r.rank}`}>
                        {r.rank}
                      </span>
                      <Avatar name={r.name} level={r.level} color={color} size={r.rank === 1 ? "lg" : "md"} src={r.avatar_url} />
                      <p className="mt-2 w-full truncate text-sm font-semibold">{r.name}</p>
                      <p className="text-xs font-semibold text-[var(--primary)] tabular-nums">{pointsWord(r.points)}</p>
                    </div>
                  ) : (
                    <div key={`empty-${i}`} aria-hidden="true" />
                  ),
                )}
              </div>
              <ol data-board className={`${eCard} overflow-hidden`}>
                {rows.map((r) => (
                  <li key={`${r.rank}-${r.contact_id ?? r.name}`} data-board-row className={`flex min-h-14 items-center gap-3 border-b border-[var(--border)] px-4 py-2.5 last:border-0 ${r.me ? "bg-[var(--primary-soft)]" : ""}`}>
                    <span className="w-7 shrink-0 text-center text-sm font-bold tabular-nums" style={r.rank <= 3 ? { color: MEDALS[r.rank - 1] } : { color: "var(--muted)" }}>
                      {r.rank}
                    </span>
                    {r.hidden ? (
                      <span className="flex size-11 shrink-0 items-center justify-center rounded-full bg-[var(--surface-alt)] text-sm font-semibold text-[var(--muted)]" aria-hidden="true">
                        ?
                      </span>
                    ) : (
                      <Avatar name={r.name} level={r.level} color={color} src={r.avatar_url} />
                    )}
                    <span className="min-w-0 flex-1 truncate font-medium">
                      {r.name}
                      {r.contact_id ? (
                        <span className="ml-1.5 align-middle">
                          <TierBadge badge={tiers[r.contact_id]} />
                        </span>
                      ) : null}
                      {r.me ? <span className={`ml-1.5 text-xs font-normal ${eMuted}`}>(you)</span> : null}
                      <span className={`block text-xs font-normal ${eMuted}`}>{levelLabel(r.level)}</span>
                    </span>
                    <span className="shrink-0 text-sm font-semibold text-[var(--primary)] tabular-nums">+{r.points}</span>
                  </li>
                ))}
              </ol>
              {me.rank && !rows.some((r) => r.me) ? (
                <p data-my-row className={`${eCard} flex min-h-14 items-center gap-3 bg-[var(--primary-soft)] px-4 text-sm`}>
                  <span className="w-7 text-center font-bold tabular-nums">{me.rank}</span>
                  <span className="flex-1 font-medium">You</span>
                  <span className="font-semibold text-[var(--primary)] tabular-nums">+{me.points}</span>
                </p>
              ) : null}
            </>
          )}
        </section>

        <aside className="space-y-4" aria-label="My progress">
          {engagement ? <MyPoints sub={sub} e={engagement} log={log ?? []} timeZone={timeZone} /> : null}
          {engagement ? <HowToEarn rules={engagement.rules} /> : null}
          <section aria-labelledby="levels" className={`${eCard} p-5`}>
            <h2 id="levels" className="text-[15px] font-semibold">Levels</h2>
            <ul className="mt-2 space-y-1.5 text-sm">
              {(board?.levels ?? []).map((l) => (
                <li key={l.level} className={`flex items-center justify-between gap-2 ${l.level === me.level ? "font-semibold" : ""}`}>
                  <span className="min-w-0 truncate">
                    Level {l.level}
                    {l.name && l.name !== `Level ${l.level}` ? ` · ${l.name}` : ""} <span className={`text-xs font-normal ${eMuted}`}>({l.min_points}+ points)</span>
                  </span>
                  <span className={`shrink-0 text-xs ${eMuted}`}>{Math.round((l.members / total) * 100)}% of members</span>
                </li>
              ))}
            </ul>
          </section>
          <Link href={`${base}/challenges`} className={`${eCard} flex min-h-14 items-center gap-3 p-4 text-sm font-semibold hover:bg-[var(--surface-alt)]`}>
            <Flag className="size-5 text-[var(--primary)]" aria-hidden="true" /> Challenges
            <span className={`ml-auto text-xs font-normal ${eMuted}`}>Earn more points</span>
          </Link>
        </aside>
      </div>
      <EngagementPulse sub={sub} shareUrl={`${base}/leaderboard`} />
    </PortalShell>
  );
}
