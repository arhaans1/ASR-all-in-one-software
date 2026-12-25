"use client";

import type { StudentEngagement, StudentPointsLogEntry } from "@asr/core";
import { inkOf } from "../ink";
import { levelLabel, type LevelLook } from "@asr/core/level-badges";
import { ArrowRight, CalendarCheck, ChevronDown, EyeOff, Flame, History } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { checkinAction, hideNameAction, pointsLogAction } from "./actions";
import { Avatar } from "../level";
import { levelProgress } from "./progress";
import { eCard, eChip, eMuted, ePrimary, eSecondary } from "./styles";
import type { NextStep } from "./next-step";

/**
 * "My progress" at the top of the Leaderboard: the member's photo with their level's badge, how far the next level is and
 * the one best next thing to do, their streaks and today's check-in, "Hide my name on the leaderboard" and a dated log of
 * what earned (or took away) points, 25 at a time (docs/COMMUNITY.md "Leaderboard page").
 */
export function MyPoints({
  sub,
  e,
  log: first,
  timeZone,
  me,
  levels,
  next,
  color,
  rank,
}: {
  sub: string;
  e: StudentEngagement;
  log: StudentPointsLogEntry[];
  timeZone: string;
  me: { name: string; avatar: string | null };
  levels: LevelLook[];
  next: NextStep | null;
  color: string;
  /** Their place on the board below, in words. */
  rank: React.ReactNode;
}) {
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
  const { pct, text } = levelProgress(e, points);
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
        <h2 id="my-points" className="text-lg font-bold tracking-tight">My progress</h2>
        <p data-my-rank className={`mt-2 text-sm ${eMuted}`}>Team accounts don't earn points, so they aren't on the leaderboard. To see this page as a member does, use Preview as member at the top.</p>
        {e.team ? (
          <div className="mt-4 flex flex-wrap gap-1.5">
            <span className={eChip} style={e.team.color ? { color: inkOf(e.team.color) } : undefined}>
              Team {e.team.name}
            </span>
          </div>
        ) : null}
      </section>
    );

  const checkInButton = e.checkins_enabled ? (
    <button type="button" data-checkin onClick={checkIn} disabled={pending || checked} className={`w-full sm:w-auto ${!checked && next?.kind === "checkin" ? ePrimary : eSecondary}`}>
      <CalendarCheck className="size-4" aria-hidden="true" /> {checked ? "Checked in today" : "Check in for today"}
    </button>
  ) : null;

  return (
    <section aria-labelledby="my-points" data-my-points className={`${eCard} p-5 sm:p-6`}>
      <h2 id="my-points" className="sr-only">My progress</h2>
      <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:gap-7">
        <span className="shrink-0 self-center py-1 pr-4">
          <Avatar name={me.name} src={me.avatar} level={e.level} levels={levels} color={color} size="xl" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
            <p className="min-w-0 text-xl leading-tight font-bold break-words">{levelLabel(e.level, e.level_name)}</p>
            <p>
              <span data-my-total className="text-2xl font-bold tabular-nums">{points}</span> <span className={`text-sm ${eMuted}`}>{points === 1 ? "point" : "points"}</span>
            </p>
          </div>
          <div className="mt-3 h-3 overflow-hidden rounded-full bg-[var(--surface-alt)]" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Progress to the next level">
            <div className="h-full rounded-full bg-[var(--primary)] transition-[width] duration-200 motion-reduce:transition-none" style={{ width: `${pct}%` }} />
          </div>
          <p className={`mt-1.5 text-sm ${eMuted}`}>{text}</p>
          {rank}
        </div>
      </div>

      {next && !(next.kind === "checkin" && checked) ? (
        <div data-next-step className="mt-5 flex flex-col gap-3 rounded-[var(--radius-control,12px)] bg-[var(--primary-soft)] p-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="min-w-0 text-sm break-words">
            <span className="block text-[13px] font-semibold text-[var(--primary-ink)]">Do this next</span>
            <span className="font-medium">{next.text}</span>
          </p>
          {next.kind === "checkin" ? (
            checkInButton
          ) : next.href ? (
            <Link href={next.href} className={`shrink-0 ${ePrimary}`}>
              {next.label} <ArrowRight className="size-4" aria-hidden="true" />
            </Link>
          ) : null}
        </div>
      ) : null}
      {note ? (
        <p role="status" className="mt-3 text-sm font-medium text-[var(--success)]">
          {note}
        </p>
      ) : null}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <span className={eChip} title="Days in a row with a post, comment, lesson or check-in">
          <Flame className="size-3.5 text-[var(--warning)]" aria-hidden="true" /> {activity}-day streak
        </span>
        {e.checkins_enabled ? (
          <span className={eChip}>
            <CalendarCheck className="size-3.5 text-[var(--success)]" aria-hidden="true" /> {streak}-day check-in streak
          </span>
        ) : null}
        <span className={eChip}>+{e.this_week} this week</span>
        {e.team ? (
          <span className={eChip} style={e.team.color ? { color: inkOf(e.team.color) } : undefined}>
            Team {e.team.name}
          </span>
        ) : null}
        {next?.kind === "checkin" && !checked ? null : <span className="w-full sm:ml-auto sm:w-auto">{checkInButton}</span>}
      </div>
      {e.effort_only && e.effort_only_notice ? (
        <p data-effort-only className={`mt-3 text-sm whitespace-pre-line ${eMuted}`}>
          {e.effort_only_notice}
        </p>
      ) : null}

      <div className="mt-3 border-t border-[var(--border)] pt-1">
        <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm">
          <input type="checkbox" checked={hide} onChange={toggleHide} disabled={hiding} className="size-5 accent-[var(--primary)]" data-hide-name />
          <span className="flex items-center gap-1.5">
            <EyeOff className={`size-4 ${eMuted}`} aria-hidden="true" /> Hide my name on the leaderboard
          </span>
        </label>
        <details className="group">
          <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1.5 text-sm font-semibold [&::-webkit-details-marker]:hidden">
            <History className="size-4 text-[var(--muted)]" aria-hidden="true" /> Points log
            <ChevronDown className="ml-auto size-4 text-[var(--muted)] transition group-open:rotate-180 motion-reduce:transition-none" aria-hidden="true" />
          </summary>
          {log.length ? (
            <ol data-points-log className="mt-2 divide-y divide-[var(--border)]">
              {log.map((l) => (
                <li key={l.id} className="flex items-center gap-3 py-2 text-sm">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{l.note || l.label}</span>
                    <span className={`block text-[13px] ${eMuted}`}>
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
        </details>
      </div>
    </section>
  );
}
