import type { StudentEngagement } from "@asr/core";
import { Award, CalendarCheck, CheckCircle2, Flag, GraduationCap, Heart, MessageSquare, PenLine, Radio, Sparkles, type LucideIcon } from "lucide-react";
import { eCard, eMuted } from "./styles";

const ICONS: Record<string, LucideIcon> = {
  post: PenLine,
  comment: MessageSquare,
  like_received: Heart,
  lesson_completed: GraduationCap,
  daily_check_in: CalendarCheck,
  event_rsvp: CalendarCheck,
  event_attended: Radio,
  challenge_task_done: CheckCircle2,
  challenge_completed: Flag,
};

/** "How to earn": the portal's points rules that are on, with their daily caps (docs/COMMUNITY.md "Points"). */
export function HowToEarn({ rules }: { rules: StudentEngagement["rules"] }) {
  return (
    <section aria-labelledby="how-to-earn" data-how-to-earn className={`${eCard} p-5`}>
      <h2 id="how-to-earn" className="flex items-center gap-2 text-[15px] font-semibold">
        <Sparkles className="size-4 text-[var(--primary)]" aria-hidden="true" /> How to earn points
      </h2>
      {rules.length ? (
        <ul className="mt-3 space-y-2">
          {rules.map((r) => {
            const Icon = ICONS[r.key] ?? Award;
            return (
              <li key={r.key} data-rule={r.key} className="flex items-center gap-3 text-sm">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-[var(--radius-control,12px)] bg-[var(--primary-soft)] text-[var(--primary)]">
                  <Icon className="size-4" aria-hidden="true" />
                </span>
                <span className="min-w-0 flex-1 leading-snug">
                  {r.label}
                  {r.daily_cap ? <span className={`block text-xs ${eMuted}`}>Up to {r.daily_cap} a day</span> : null}
                </span>
                <span className="shrink-0 font-semibold text-[var(--primary)] tabular-nums">+{r.points}</span>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className={`mt-2 text-sm ${eMuted}`}>Points are off in this community right now.</p>
      )}
    </section>
  );
}
