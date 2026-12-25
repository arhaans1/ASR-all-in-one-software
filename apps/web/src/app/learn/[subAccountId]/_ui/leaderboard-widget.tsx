"use client";

import type { NameBadge } from "@asr/core";
import type { LevelLook } from "@asr/core/level-badges";
import { Trophy } from "lucide-react";
import { useState, useTransition } from "react";
import { leaderboardWidgetAction } from "../actions";
import type { BoardCard, BoardPeriodKey } from "./board-data";
import { Avatar } from "./level";
import { MemberLevel } from "./level-badge";
import { Coin, RankMark } from "./medal";
import { MemberBadges, NameBadges } from "./member-badges";

const PERIODS: { key: BoardPeriodKey; label: string }[] = [
  { key: "all", label: "All time" },
  { key: "30d", label: "Month" },
  { key: "7d", label: "Week" },
];

/**
 * The right rail's leaderboard: the top 10 for all time, this month or this week (from Monday) on the account's clock
 * (docs/COMMUNITY.md "Leaderboard"), medals for the first three, and the member's own place under them when they aren't
 * in it.
 */
export function LeaderboardWidget({ sub, initial, earned, href, levels, color }: { sub: string; initial: BoardCard; /** The first list's earned badges, still being read. */ earned: Promise<Record<string, NameBadge[]>>; href: string; levels: LevelLook[]; color: string }) {
  const [period, setPeriod] = useState<BoardPeriodKey>("7d");
  const [loaded, setLoaded] = useState<Partial<Record<BoardPeriodKey, BoardCard>>>({});
  const [pending, start] = useTransition();
  const cards = { "7d": initial, ...loaded };
  const pick = (key: BoardPeriodKey) => {
    setPeriod(key);
    if (cards[key]) return;
    start(async () => {
      const card = await leaderboardWidgetAction(sub, key);
      setLoaded((c) => ({ ...c, [key]: card ?? { top: [], me: null } }));
    });
  };
  const card = cards[period];
  const me = card?.me && !card.top.some((r) => r.me) ? card.me : null;
  const points = (n: number) => (
    <span className="flex shrink-0 items-center gap-1 text-[13px] font-semibold tabular-nums">
      {n.toLocaleString("en-IN")} <Coin className="size-3.5" />
      <span className="sr-only">points</span>
    </span>
  );
  return (
    <section aria-labelledby="rail-leaderboard" data-rail-leaderboard className="rounded-[var(--radius-card,16px)] border border-[var(--border)] bg-[var(--surface)] p-4 text-[var(--text)]">
      <h2 id="rail-leaderboard" className="flex items-center gap-2 text-lg font-bold tracking-tight">
        <Trophy className="size-[18px] text-[var(--medal-gold,#d4a017)]" aria-hidden="true" /> Leaderboard
      </h2>
      <div role="tablist" aria-label="Period" className="mt-3 grid grid-cols-3 rounded-full bg-[var(--surface-alt)] p-0.5 text-[13px]">
        {PERIODS.map((p) => (
          <button
            key={p.key}
            type="button"
            role="tab"
            aria-selected={period === p.key}
            onClick={() => pick(p.key)}
            className={`h-8 rounded-full px-2 font-medium transition duration-150 motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-[var(--primary)] ${period === p.key ? "bg-[var(--surface)] text-[var(--text)] shadow-sm" : "text-[var(--muted)] hover:text-[var(--text)]"}`}
          >
            {p.label}
          </button>
        ))}
      </div>
      {!card || (pending && !cards[period]) ? (
        <ul className="mt-3 space-y-2" aria-busy="true">
          {Array.from({ length: 5 }, (_, i) => (
            <li key={i} className="h-9 animate-pulse rounded-lg bg-[var(--surface-alt)] motion-reduce:animate-none" />
          ))}
        </ul>
      ) : card.top.length ? (
        <ol className="mt-2 space-y-0.5">
          {card.top.map((r) => (
            <li key={r.contact_id ?? `rank-${r.rank}-${r.name}`} className={`-mx-1.5 flex min-h-12 items-center gap-2 rounded-lg px-1.5 text-sm ${r.me ? "bg-[var(--primary-soft)]" : ""}`}>
              <RankMark rank={r.rank} />
              <Avatar name={r.name} color={color} size="sm" src={r.avatar_url} />
              <span className="flex min-w-0 flex-1 items-center gap-1.5">
                <span className="truncate font-medium">{r.name}</span>
                <MemberLevel level={r.level} looks={levels} />
                {r.badges ? <MemberBadges badges={r.badges} most={1} /> : <NameBadges all={earned} id={r.contact_id} most={1} />}
              </span>
              {points(r.points)}
            </li>
          ))}
        </ol>
      ) : (
        <p className="mt-3 text-sm text-[var(--muted)]">No points {period === "7d" ? "this week" : period === "30d" ? "this month" : ""} yet. Post, comment or finish a lesson to be first on the board.</p>
      )}
      {me && card?.top.length ? (
        <p data-rail-me className="mt-1 -mx-1.5 flex min-h-12 items-center gap-2 rounded-lg border-t border-[var(--border)] bg-[var(--primary-soft)] px-1.5 text-sm">
          <RankMark rank={me.rank} />
          <span className="flex min-w-0 flex-1 items-center gap-1.5">
            <span className="font-semibold">You</span>
            <MemberLevel level={me.level} looks={levels} />
          </span>
          {points(me.points)}
        </p>
      ) : null}
      <a href={href} className="mt-2 -mb-1 flex h-10 items-center justify-center rounded-[var(--radius-control,12px)] text-[13px] font-medium text-[var(--link,#4f46e5)] hover:bg-[var(--surface-alt)]">
        View all
      </a>
    </section>
  );
}
