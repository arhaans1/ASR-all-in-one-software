"use client";

import type { StudentEngagement, StudentPointsLogEntry } from "@asr/core";
import { CalendarCheck, EyeOff, Flame, History } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { checkinAction, hideNameAction, pointsLogAction } from "./actions";
import { eCard, eChip, eMuted, ePrimary, eSecondary } from "./styles";

/**
 * "My points": total, level and progress to the next, streaks, today's check-in, "Hide my name on the leaderboard" and
 * a dated log of what earned (or took away) points, 25 at a time (docs/COMMUNITY.md "Points").
 */
export function MyPoints({ sub, e, log: first, timeZone }: { sub: string; e: StudentEngagement; log: StudentPointsLogEntry[]; timeZone: string }) {
  const router = useRouter();
  const [log, setLog] = useState(first);
  const [more, setMore] = useState(first.length >= 25);
  const [checked, setChecked] = useState(e.checked_in_today);
  const [streak, setStreak] = useState(e.streaks.checkin?.current ?? 0);
  const [hide, setHide] = useState(e.hide_name);
  const [note, setNote] = useState<string | null>(null);
  // The check-in's point shows in the total right away; the page's fresh numbers replace it after router.refresh().
  const [bonus, setBonus] = useState(0);
  const [fromServer, setFromServer] = useState(e);
  if (e !== fromServer) {
    setFromServer(e);
    setBonus(0);
    setChecked(e.checked_in_today);
    setStreak(e.streaks.checkin?.current ?? 0);
    setHide(e.hide_name);
  }
  const [pending, start] = useTransition();
  // "Hide my name" has its own busy state, so a check-in never leaves it disabled.
  const [hiding, startHiding] = useTransition();
  const points = e.points + bonus;
  const earns = e.earns !== false;
  const day = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone });
  const time = new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit", timeZone });
  const from = e.level_from ?? 0;
  const pct = e.next_level ? Math.min(100, Math.max(0, Math.round(((points - from) / Math.max(1, e.next_level.at - from)) * 100))) : 100;
  // A check-in that earned a point is activity too (until the page's fresh numbers arrive).
  const activity = Math.max(e.streaks.activity?.current ?? 0, bonus > 0 ? 1 : 0);

  const checkIn = () =>
    start(async () => {
      const r = await checkinAction(sub);
      if ("error" in r) return setNote(r.error ?? null);
      setChecked(true);
      setStreak(r.streak);
      if (r.new && r.points) setBonus(r.points);
      setNote(r.new ? (r.points ? `Checked in: +${r.points} ${r.points === 1 ? "point" : "points"}` : "Checked in") : "Already checked in today");
      if (r.new) setLog(await pointsLogAction(sub, null));
      // Total, level, streaks and the leaderboard around this panel.
      if (r.new) router.refresh();
    });
  const loadMore = () =>
    start(async () => {
      const next = await pointsLogAction(sub, log.at(-1)?.id ?? null);
      setLog((l) => [...l, ...next]);
      setMore(next.length >= 25);
    });
  const toggleHide = () =>
    startHiding(async () => {
      const r = await hideNameAction(sub, !hide);
      if (!("error" in r)) setHide(!hide);
    });

  // Team logins earn no points (docs/COMMUNITY.md "Points"): no total, level, check-in or leaderboard setting to offer.
  if (!earns)
    return (
      <section aria-labelledby="my-points" data-my-points data-team-points className={`${eCard} p-5`}>
        <h2 id="my-points" className="text-[15px] font-semibold">My points</h2>
        <p className={`mt-2 text-sm ${eMuted}`}>Team accounts don't earn points, so they aren't on the leaderboard.</p>
        {e.team ? (
          <div className="mt-4 flex flex-wrap gap-1.5">
            <span className={eChip} style={e.team.color ? { color: e.team.color } : undefined}>
              Team {e.team.name}
            </span>
          </div>
        ) : null}
      </section>
    );

  return (
    <section aria-labelledby="my-points" data-my-points className={`${eCard} p-5`}>
      <h2 id="my-points" className="text-[15px] font-semibold">My points</h2>
      {e.effort_only && e.effort_only_notice ? (
        <p data-effort-only className={`mt-1.5 text-sm whitespace-pre-line ${eMuted}`}>
          {e.effort_only_notice}
        </p>
      ) : null}
      <div className="mt-2 flex items-end justify-between gap-3">
        <p>
          <span data-my-total className="text-3xl font-bold tabular-nums">{points}</span>{" "}
          <span className={`ml-1 text-sm ${eMuted}`}>{points === 1 ? "point" : "points"}</span>
        </p>
        <p className={`text-right text-sm ${eMuted}`}>+{e.this_week} this week</p>
      </div>
      <p className="mt-3 text-sm font-semibold">
        Level {e.level}
        {e.level_name && e.level_name !== `Level ${e.level}` ? ` · ${e.level_name}` : ""}
      </p>
      <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-[var(--surface-alt)]" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Progress to the next level">
        <div className="h-full rounded-full bg-[var(--primary)] transition-[width] duration-200 motion-reduce:transition-none" style={{ width: `${pct}%` }} />
      </div>
      <p className={`mt-1.5 text-xs ${eMuted}`}>
        {e.next_level ? `${Math.max(0, e.next_level.at - points)} ${e.next_level.at - points === 1 ? "point" : "points"} to level ${e.next_level.level}${e.next_level.name && e.next_level.name !== `Level ${e.next_level.level}` ? ` (${e.next_level.name})` : ""}` : "Top level. Amazing!"}
      </p>
      <div className="mt-4 flex flex-wrap gap-1.5">
        <span className={eChip} title="Days in a row with a post, comment, lesson or check-in">
          <Flame className="size-3.5 text-[var(--warning)]" aria-hidden="true" /> {activity}-day streak
        </span>
        {e.checkins_enabled ? (
          <span className={eChip}>
            <CalendarCheck className="size-3.5 text-[var(--success)]" aria-hidden="true" /> {streak}-day check-in streak
          </span>
        ) : null}
        {e.team ? (
          <span className={eChip} style={e.team.color ? { color: e.team.color } : undefined}>
            Team {e.team.name}
          </span>
        ) : null}
      </div>
      {e.checkins_enabled ? (
        <button type="button" data-checkin onClick={checkIn} disabled={pending || checked} className={`mt-4 w-full ${checked ? eSecondary : ePrimary}`}>
          <CalendarCheck className="size-4" aria-hidden="true" /> {checked ? "Checked in today" : "Check in for today"}
        </button>
      ) : null}
      {note ? (
        <p role="status" className="mt-2 text-center text-sm text-[var(--success)]">
          {note}
        </p>
      ) : null}
      <label className="mt-4 flex min-h-11 cursor-pointer items-center gap-3 text-sm">
        <input type="checkbox" checked={hide} onChange={toggleHide} disabled={hiding} className="size-5 accent-[var(--primary)]" data-hide-name />
        <span className="flex items-center gap-1.5">
          <EyeOff className={`size-4 ${eMuted}`} aria-hidden="true" /> Hide my name on the leaderboard
        </span>
      </label>
      <h3 className="mt-4 flex items-center gap-1.5 text-sm font-semibold">
        <History className="size-4 text-[var(--muted)]" aria-hidden="true" /> Points log
      </h3>
      {log.length ? (
        <ol data-points-log className="mt-2 divide-y divide-[var(--border)]">
          {log.map((l) => (
            <li key={l.id} className="flex items-center gap-3 py-2 text-sm">
              <span className="min-w-0 flex-1">
                <span className="block truncate">{l.note || l.label}</span>
                <span className={`block text-xs ${eMuted}`}>
                  {day.format(new Date(l.at))} · {time.format(new Date(l.at))}
                </span>
              </span>
              <span className={`shrink-0 font-semibold tabular-nums ${l.points < 0 ? "text-[var(--danger)]" : "text-[var(--success)]"}`}>
                {l.points > 0 ? `+${l.points}` : l.points}
              </span>
            </li>
          ))}
        </ol>
      ) : (
        <p className={`mt-2 text-sm ${eMuted}`}>Nothing yet. Your points start counting from your next post, comment or lesson.</p>
      )}
      {more ? (
        <button type="button" onClick={loadMore} disabled={pending} className={`mt-2 w-full ${eSecondary}`}>
          Show more
        </button>
      ) : null}
    </section>
  );
}
