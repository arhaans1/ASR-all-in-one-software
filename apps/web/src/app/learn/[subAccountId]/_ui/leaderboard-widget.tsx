"use client";

import type { TierBadge } from "@asr/core";
import { Trophy } from "lucide-react";
import { useState, useTransition } from "react";
import { leaderboardWidgetAction } from "../actions";

type Row = { contact_id: string; name: string; points: number; rank: number; me: boolean; badge: TierBadge | null };
const PERIODS = [
  { key: "7d", label: "Week" },
  { key: "30d", label: "Month" },
  { key: "all", label: "All" },
] as const;
const MEDAL = ["var(--medal-gold, #d4a017)", "var(--medal-silver, #9ca3af)", "var(--medal-bronze, #b45309)"];

/** The right rail's leaderboard: the top 10 for the week, month or all time, medal colours for the first three. */
export function LeaderboardWidget({ sub, initial, href }: { sub: string; initial: Row[]; href: string }) {
  const [period, setPeriod] = useState<(typeof PERIODS)[number]["key"]>("7d");
  const [rows, setRows] = useState<Record<string, Row[]>>({ "7d": initial });
  const [pending, start] = useTransition();
  const pick = (key: (typeof PERIODS)[number]["key"]) => {
    setPeriod(key);
    if (rows[key]) return;
    start(async () => {
      const list = await leaderboardWidgetAction(sub, key);
      setRows((r) => ({ ...r, [key]: (list ?? []) as Row[] }));
    });
  };
  const list = rows[period];
  return (
    <section aria-labelledby="rail-leaderboard" data-rail-leaderboard className="rounded-[var(--radius-card,16px)] bg-white p-4 shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06]">
      <div className="flex items-center justify-between gap-2">
        <h2 id="rail-leaderboard" className="flex items-center gap-2 text-[15px] font-semibold">
          <Trophy className="size-4 text-[var(--primary)]" aria-hidden="true" /> Leaderboard
        </h2>
        <div role="tablist" aria-label="Period" className="flex rounded-full bg-black/[0.05] p-0.5 text-xs">
          {PERIODS.map((p) => (
            <button
              key={p.key}
              type="button"
              role="tab"
              aria-selected={period === p.key}
              onClick={() => pick(p.key)}
              className={`h-7 rounded-full px-2.5 font-medium transition ${period === p.key ? "bg-white shadow-sm" : "text-black/55 hover:text-black"}`}
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>
      {!list || pending ? (
        <ul className="mt-3 space-y-2" aria-busy="true">
          {Array.from({ length: 5 }, (_, i) => (
            <li key={i} className="h-8 animate-pulse rounded-lg bg-black/[0.05]" />
          ))}
        </ul>
      ) : list.length ? (
        <ol className="mt-2 space-y-0.5">
          {list.map((r) => (
            <li key={r.contact_id} className={`flex min-h-10 items-center gap-2.5 rounded-lg px-1.5 text-sm ${r.me ? "bg-[var(--primary-soft)]" : ""}`}>
              <span
                className="flex size-6 shrink-0 items-center justify-center rounded-full text-[11px] font-bold tabular-nums"
                style={r.rank <= 3 ? { backgroundColor: MEDAL[r.rank - 1], color: "#fff" } : undefined}
              >
                {r.rank}
              </span>
              <span className="min-w-0 flex-1 truncate font-medium">{r.name}</span>
              {r.badge ? (
                <span className="max-w-[5.5rem] truncate rounded-full px-1.5 text-[10px] font-semibold" style={{ color: r.badge.color ?? undefined, backgroundColor: r.badge.color ? `${r.badge.color}1f` : undefined }}>
                  {r.badge.label}
                </span>
              ) : null}
              <span className="shrink-0 text-xs text-black/50 tabular-nums">{r.points}</span>
            </li>
          ))}
        </ol>
      ) : (
        <p className="mt-3 text-sm text-black/55">No points yet. Post, comment and finish lessons to get on the board.</p>
      )}
      <a href={href} className="mt-2 -mb-1 flex h-10 items-center justify-center rounded-[var(--radius-control,12px)] text-[13px] font-medium text-[var(--link,#4f46e5)] hover:bg-black/[0.03]">
        View all
      </a>
    </section>
  );
}

