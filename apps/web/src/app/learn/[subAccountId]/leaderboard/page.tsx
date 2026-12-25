import { boardPeriod, BOARD_FILTERS, BOARD_PAGE_SIZE, studentAllBadges, studentBoardPage, studentEngagement, studentLevelBoard, studentPointsLog, studentTierBadges, type BoardFilter, type TierBadge as TierBadgeData } from "@asr/core";
import { levelLabel } from "@asr/core/level-badges";
import { ChevronDown, ChevronLeft, ChevronRight, Filter, Flag, Trophy } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { portalTx } from "@/lib/learn";
import { portalBase } from "@/lib/portal-base";
import { sampleFor } from "@/lib/sample-member";
import { BadgeShelf } from "../_ui/engagement/badge-shelf";
import { HowToEarn } from "../_ui/engagement/how-to-earn";
import { LevelsGrid } from "../_ui/engagement/levels-grid";
import { MyPoints } from "../_ui/engagement/my-points";
import { nextStep, ruleHref } from "../_ui/engagement/next-step";
import { EngagementPulse } from "../_ui/engagement/pulse";
import { eCard, eMuted, eSecondary, eSegment, eSegments } from "../_ui/engagement/styles";
import { Avatar } from "../_ui/level";
import { levelLooksFor, requirePortal } from "../_ui/load";
import { Coin, RankMark } from "../_ui/medal";
import { NameBadges } from "../_ui/member-badges";
import { nameBadgesFor } from "../_ui/name-badges";
import { PortalShell } from "../_ui/shell";
import { TierBadge } from "../_ui/tier-badge";
import { PageTitle, PortalCanvas } from "../_ui/ui";
import { MemberSearch } from "../members/search";

export const dynamic = "force-dynamic";
export const metadata = { title: "Leaderboard", robots: { index: false } };

const PERIODS = [
  { key: "all", label: "All time", mine: "of all time", none: "yet" },
  { key: "month", label: "Month", mine: "this month", none: "this month yet" },
  { key: "week", label: "Week", mine: "this week", none: "this week yet" },
] as const;
const FILTER_LABELS: Record<BoardFilter, string> = { group: "Group", tier: "Tier", badge: "Badge", team: "Team" };
const num = (n: number) => n.toLocaleString("en-IN");
const pointsWord = (n: number) => `${num(n)} ${n === 1 ? "point" : "points"}`;

/**
 * Leaderboard tab (docs/COMMUNITY.md "Leaderboard page"), top to bottom: my progress and the one next thing to do, every
 * level with its real unlock rule and who's on it, every badge with how to earn it and which are theirs, the whole member list ranked for all time, this month or this week
 * (from Monday, on the account's clock; the period changes the ranking only, never anyone's level), and how to earn
 * points. The old ?p=7d / 30d links open this week / this month.
 */
export default async function Leaderboard({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ p?: string; f?: string; q?: string; page?: string }> }) {
  const { subAccountId: sub } = await params;
  const sp = await searchParams;
  const base = await portalBase(sub);
  const portal = await requirePortal(sub, "/leaderboard");
  const period = boardPeriod(sp.p);
  const [fk, fid] = typeof sp.f === "string" ? sp.f.split(":") : [];
  const filter = (BOARD_FILTERS as readonly string[]).includes(fk ?? "") && /^[0-9a-f-]{36}$/i.test(fid ?? "") ? (fk as BoardFilter) : null;
  const q = (typeof sp.q === "string" ? sp.q : "").trim().slice(0, 60);
  const page = Math.min(Math.max(Number.parseInt(sp.page ?? "1", 10) || 1, 1), 10_000);
  // A portal without members yet: the made-up sample member's own numbers; in the list below it's the only one, as a first buyer would be.
  const sample = await sampleFor(sub, portal);
  const [[board, levelBoard, engagement, log, tiers, badges], { levels }] = await Promise.all([
    portalTx(async (tx) => {
      const [b, l, e, g] = await Promise.all([
        studentBoardPage(tx, sub, portal.contactId, { period, filter, filterId: filter ? fid : null, q, page }),
        sample ? sample.levelBoard : studentLevelBoard(tx, sub, portal.contactId),
        sample ? sample.engagement : studentEngagement(tx, sub, portal.contactId),
        sample ? sample.log : studentPointsLog(tx, sub, portal.contactId, null, 25),
      ]);
      const ids = (b?.rows ?? []).map((r) => r.contact_id).filter((x): x is string => !!x);
      const t = ids.length ? await studentTierBadges(tx, sub, ids).catch(() => ({}) as Record<string, TierBadgeData>) : ({} as Record<string, TierBadgeData>);
      // Every badge, earned or not; never blocks the page.
      const s = sample ? sample.badges : b && e ? await studentAllBadges(tx, sub, portal.contactId, { enabled: b.filters.badges, earned: e.badges }).catch(() => null) : null;
      return [b, l, e, g, t, s] as const;
    }),
    levelLooksFor(sub),
  ]);
  const { color, home } = portal;
  const timeZone = engagement?.timezone ?? "Asia/Kolkata";
  const earns = engagement ? engagement.earns !== false : false;
  const me = board?.me ?? null;
  const p = PERIODS.find((x) => x.key === period)!;
  const rows = board?.rows ?? [];
  const nobody = sample ? !rows.length : !levelBoard?.any_points;
  const earned = nameBadgesFor(sub, nobody ? [] : rows.map((r) => r.contact_id));
  const pages = Math.max(1, Math.ceil((board?.total ?? 0) / BOARD_PAGE_SIZE));
  const myPage = me?.position && !q ? Math.ceil(me.position / BOARD_PAGE_SIZE) : null;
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
  const href = (next: { p?: string; f?: string | null; page?: number }) => {
    const s = new URLSearchParams();
    s.set("p", next.p ?? period);
    const f = next.f === undefined ? (filter ? `${filter}:${fid}` : null) : next.f;
    if (f) s.set("f", f);
    if (q) s.set("q", q);
    if (next.page && next.page > 1) s.set("page", String(next.page));
    return `${base}/leaderboard?${s}`;
  };
  const nameOf = new Map(levels.map((l) => [l.level, l.name]));
  const easy = (engagement?.rules ?? []).filter((r) => r.key !== "daily_check_in" && ruleHref(r.key, base)).slice(0, 3);
  const rank = me ? (
    <p data-my-rank className="mt-2 text-sm font-semibold">
      {pointsWord(me.points)}
      {me.rank ? ` · #${num(me.rank)} ${p.mine}` : ` ${p.mine}`}
      {me.hide_name ? <span className={`ml-1.5 font-normal ${eMuted}`}>(shown to others as Anonymous)</span> : null}
    </p>
  ) : null;

  return (
    <PortalShell sub={sub} tab="leaderboard" home={home}>
      <PortalCanvas width="max-w-5xl" className="space-y-6">
        <PageTitle title="Leaderboard" sub="Your progress, every level and badge, and where everyone stands" />

        {engagement ? (
          <MyPoints
            sub={sub}
            e={engagement}
            log={log ?? []}
            timeZone={timeZone}
            me={{ name: me?.name ?? home.student.first_name ?? "You", avatar: me?.avatar_url ?? null }}
            levels={levels}
            next={nextStep(engagement, base, home.courses)}
            color={color}
            rank={rank}
          />
        ) : null}

        {levelBoard ? <LevelsGrid board={levelBoard} base={base} color={color} earns={earns} /> : null}

        {badges ? <BadgeShelf badges={badges} earns={earns} /> : null}

        <section aria-labelledby="everyone" className="scroll-mt-20">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h2 id="everyone" className="text-lg font-bold tracking-tight">Members</h2>
              <p className={`mt-0.5 text-[15px] ${eMuted}`}>{board ? `${num(board.members)} ${board.members === 1 ? "member" : "members"}${filter ? ` · ${current}` : ""}` : "Nobody here yet"}</p>
            </div>
            <nav aria-label="Period" className={`${eSegments} grid grid-cols-3 sm:flex`}>
              {PERIODS.map((x) => (
                <Link key={x.key} href={href({ p: x.key })} scroll={false} aria-current={x.key === period ? "page" : undefined} className={eSegment(x.key === period)}>
                  {x.label}
                </Link>
              ))}
            </nav>
          </div>

          {nobody ? (
            <div data-board-empty className={`${eCard} mt-3 p-5`}>
              <p className="flex items-center gap-2 font-semibold">
                <Trophy className="size-5 text-[var(--medal-gold,#d4a017)]" aria-hidden="true" /> Be the first on the board
              </p>
              <p className={`mt-1 text-sm ${eMuted}`}>{earns && easy.length ? "Nobody has points yet. Any of these puts you at number one today:" : "Nobody has points yet."}</p>
              {earns && easy.length ? (
                <div className="mt-3 flex flex-wrap gap-2">
                  {easy.map((r) => (
                    <Link key={r.key} href={ruleHref(r.key, base)!} className={eSecondary}>
                      {r.label} <span className="text-[var(--primary-ink)] tabular-nums">+{r.points}</span>
                    </Link>
                  ))}
                </div>
              ) : null}
            </div>
          ) : (
            <>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <MemberSearch value={q} placeholder="Search by name" />
                {options.length ? (
                  <details className="group relative">
                    <summary className={`${eSegment(!!filter)} cursor-pointer list-none border border-[var(--border)] [&::-webkit-details-marker]:hidden`}>
                      <Filter className="mr-1.5 size-4" aria-hidden="true" /> <span className="max-w-40 truncate">{current}</span> <ChevronDown className="ml-1 size-4 transition group-open:rotate-180 motion-reduce:transition-none" aria-hidden="true" />
                    </summary>
                    <ul className={`${eCard} absolute right-0 z-20 mt-1 max-h-80 w-64 max-w-[calc(100vw-32px)] overflow-y-auto p-1 shadow-sm`}>
                      {[{ key: "", label: "Everyone" }, ...options].map((o) => (
                        <li key={o.key || "all"}>
                          <Link href={href({ f: o.key || null })} scroll={false} aria-current={(o.key || null) === (filter ? `${filter}:${fid}` : null) ? "true" : undefined} className="flex min-h-11 items-center rounded-[var(--radius-control,12px)] px-3 text-sm hover:bg-[var(--surface-alt)] aria-[current]:font-semibold aria-[current]:text-[var(--primary-ink)]">
                            {o.label}
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </details>
                ) : null}
              </div>
              {board && !board.ranked && !q ? <p className={`mt-3 text-sm ${eMuted}`}>No points {p.none}. The next one takes first place.</p> : null}
              {rows.length ? (
                <ol data-board className={`${eCard} mt-3 overflow-hidden`}>
                  {rows.map((r, i) => (
                    <li key={r.contact_id ?? `hidden-${page}-${i}`} data-board-row className={`flex min-h-16 items-center gap-3 border-b border-[var(--border)] px-3 py-2.5 last:border-0 sm:px-4 ${r.me ? "bg-[var(--primary-soft)]" : ""}`}>
                      <RankMark rank={r.rank} />
                      {r.hidden ? (
                        <span className="flex size-11 shrink-0 items-center justify-center rounded-full bg-[var(--surface-alt)] text-sm font-semibold text-[var(--muted)]" aria-hidden="true">
                          ?
                        </span>
                      ) : (
                        <Avatar name={r.name} level={r.level} levels={levels} color={color} src={r.avatar_url} />
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
                          <span className="max-w-full truncate font-medium">{r.name}</span>
                          <NameBadges all={earned} id={r.contact_id} />
                          {r.contact_id ? <TierBadge badge={tiers[r.contact_id]} /> : null}
                          {r.me ? <span className={`text-[13px] ${eMuted}`}>(you)</span> : null}
                        </span>
                        <span className={`block truncate text-[13px] ${eMuted}`}>{levelLabel(r.level, nameOf.get(r.level))}</span>
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5 text-sm font-semibold tabular-nums">
                        {r.points ? `+${num(r.points)}` : "0"} <Coin />
                        <span className="sr-only">points</span>
                      </span>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className={`${eCard} mt-3 p-5 text-sm ${eMuted}`}>{q ? `Nobody called "${q}" here.` : "Nobody here yet."}</p>
              )}
              {earns && me && !rows.some((r) => r.me) ? (
                <p data-my-row className={`${eCard} mt-2 flex min-h-16 items-center gap-3 !bg-[var(--primary-soft)] px-3 text-sm sm:px-4`}>
                  <RankMark rank={me.rank} />
                  <Avatar name={me.name} level={me.level} levels={levels} color={color} src={me.avatar_url} />
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold">You</span>
                    {me.in_board && myPage ? (
                      <Link href={href({ page: myPage })} className="text-[13px] text-[var(--link)] hover:underline">
                        Show me in the list
                      </Link>
                    ) : filter && !me.in_board ? (
                      <span className={`text-[13px] ${eMuted}`}>Not in this list</span>
                    ) : null}
                  </span>
                  <span className="flex shrink-0 items-center gap-1.5 font-semibold tabular-nums">
                    {me.points ? `+${num(me.points)}` : "0"} <Coin />
                    <span className="sr-only">points</span>
                  </span>
                </p>
              ) : null}
              {pages > 1 ? (
                <nav aria-label="Pages" className="mt-3 flex items-center justify-between gap-3 text-sm">
                  <span className={`tabular-nums ${eMuted}`}>
                    Page {num(Math.min(page, pages))} of {num(pages)}
                  </span>
                  <span className="flex gap-2">
                    {page > 1 ? (
                      <Link href={href({ page: Math.min(page - 1, pages) })} scroll={false} className={eSecondary}>
                        <ChevronLeft className="size-4" aria-hidden="true" /> Previous
                      </Link>
                    ) : null}
                    {page < pages ? (
                      <Link href={href({ page: page + 1 })} scroll={false} className={eSecondary}>
                        Next <ChevronRight className="size-4" aria-hidden="true" />
                      </Link>
                    ) : null}
                  </span>
                </nav>
              ) : null}
            </>
          )}
        </section>

        {engagement ? <HowToEarn rules={engagement.rules} base={base} /> : null}
        <Link href={`${base}/challenges`} className={`${eCard} flex min-h-14 items-center gap-3 p-4 text-sm font-semibold hover:bg-[var(--surface-alt)]`}>
          <Flag className="size-5 text-[var(--primary-ink)]" aria-hidden="true" /> Challenges
          <span className={`ml-auto text-[13px] font-normal ${eMuted}`}>Earn more points</span>
        </Link>
      </PortalCanvas>
      <EngagementPulse sub={sub} shareUrl={`${base}/leaderboard`} />
    </PortalShell>
  );
}
