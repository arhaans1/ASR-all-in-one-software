import type { StudentEngagement } from "@asr/core";
import { Award, CalendarCheck, CheckCircle2, ChevronRight, Flag, GraduationCap, Heart, MessageSquare, PenLine, Radio, Sparkles, type LucideIcon } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { ruleHref } from "./next-step";
import { eCard, eMuted } from "./styles";

const ICONS: Record<string, LucideIcon> = {
  post: PenLine,
  intro_post: PenLine,
  comment: MessageSquare,
  like_received: Heart,
  lesson_completed: GraduationCap,
  module_completed: GraduationCap,
  course_completed: GraduationCap,
  daily_check_in: CalendarCheck,
  event_rsvp: CalendarCheck,
  event_attended: Radio,
  replay_watched: Radio,
  challenge_task_done: CheckCircle2,
  challenge_completed: Flag,
};

/** "How to earn": the portal's points rules that are on, with their daily caps and where each is done. */
export function HowToEarn({ rules, base }: { rules: StudentEngagement["rules"]; base: string }) {
  return (
    <section aria-labelledby="how-to-earn" data-how-to-earn className={`${eCard} p-5`}>
      <h2 id="how-to-earn" className="flex items-center gap-2 text-lg font-bold tracking-tight">
        <Sparkles className="size-5 text-[var(--primary-ink)]" aria-hidden="true" /> How to earn points
      </h2>
      {rules.length ? (
        <ul className="mt-3 grid gap-x-6 sm:grid-cols-2 lg:grid-cols-3">
          {rules.map((r) => {
            const Icon = ICONS[r.key] ?? Award;
            const href = ruleHref(r.key, base);
            const row = (
              <>
                <span className="flex size-9 shrink-0 items-center justify-center rounded-[var(--radius-control,12px)] bg-[var(--primary-soft)] text-[var(--primary-ink)]">
                  <Icon className="size-4" aria-hidden="true" />
                </span>
                <span className="min-w-0 flex-1 leading-snug">
                  <span className="block">{r.label}</span>
                  {r.daily_cap ? <span className={`block text-[13px] ${eMuted}`}>Up to {r.daily_cap} a day</span> : null}
                </span>
                <span className="shrink-0 font-semibold text-[var(--primary-ink)] tabular-nums">+{r.points}</span>
              </>
            );
            const cls = "-mx-2 flex min-h-14 items-center gap-3 rounded-[var(--radius-control,12px)] px-2 text-sm";
            return (
              <li key={r.key} data-rule={r.key}>
                {href ? (
                  <Link href={href} className={`${cls} hover:bg-[var(--surface-alt)]`}>
                    {row}
                    <ChevronRight className={`size-4 shrink-0 ${eMuted}`} aria-hidden="true" />
                  </Link>
                ) : (
                  <div className={cls}>{row}</div>
                )}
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
