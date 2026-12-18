import { studentChallenge } from "@asr/core";
import { ArrowLeft, CalendarDays, CheckCircle2, Flag, Trophy, Users } from "lucide-react";
import { notFound } from "next/navigation";
import { IntentLink as Link } from "@/components/intent-link";
import { LinkedText } from "@/components/linked-text";
import { portalTx } from "@/lib/learn";
import { portalBase } from "@/lib/portal-base";
import { ChallengeJoin, ChallengeTasks } from "../../_ui/engagement/challenge-tasks";
import { EngagementPulse } from "../../_ui/engagement/pulse";
import { eCard, eChip, eMuted, ePrimary } from "../../_ui/engagement/styles";
import { requirePortal } from "../../_ui/load";
import { PortalShell } from "../../_ui/shell";

export const dynamic = "force-dynamic";
export const metadata = { title: "Challenge", robots: { index: false } };

const day = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "long", timeZone: "UTC" });
const onDay = (d: string) => day.format(new Date(`${d}T00:00:00Z`));

/**
 * One challenge (docs/COMMUNITY.md "Challenges"): what it is, join, the daily tasks to tick, and everyone's progress
 * (names and counts only; notes stay private to the member and the team).
 */
export default async function Challenge({ params }: { params: Promise<{ subAccountId: string; challengeId: string }> }) {
  const { subAccountId: sub, challengeId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(challengeId)) notFound();
  const base = await portalBase(sub);
  const { contactId, home } = await requirePortal(sub, `/challenges/${challengeId}`);
  const c = await portalTx((tx) => studentChallenge(tx, sub, contactId, challengeId));
  if (!c) {
    return (
      <PortalShell sub={sub} tab="leaderboard" home={home}>
        <div className="mx-auto max-w-3xl px-4 pt-4 pb-6 sm:px-6 sm:pt-6">
          <div className={`${eCard} px-6 py-10 text-center`}>
            <Flag className="mx-auto size-8 text-[var(--primary)]" aria-hidden="true" />
            <p className="mt-3 font-semibold">This challenge isn&apos;t available</p>
            <Link href={`${base}/challenges`} className={`${ePrimary} mt-5`}>
              See all challenges
            </Link>
          </div>
        </div>
      </PortalShell>
    );
  }
  const ended = c.state === "ended";
  const pct = c.tasks ? Math.round((c.done / c.tasks) * 100) : 0;
  return (
    <PortalShell sub={sub} tab="leaderboard" home={home}>
      <div className="mx-auto max-w-5xl space-y-4 px-4 pt-4 pb-6 text-[var(--text)] sm:px-6 sm:pt-6">
        <Link href={`${base}/challenges`} className="inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-[var(--link)] hover:underline">
          <ArrowLeft className="size-4" aria-hidden="true" /> Challenges
        </Link>
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
          <div className="space-y-4">
            <article data-challenge-page={c.id} className={`${eCard} overflow-hidden`}>
              {c.cover_url ? (
                // eslint-disable-next-line @next/next/no-img-element -- the team's own image
                <img src={c.cover_url} alt="" className="aspect-[16/6] w-full object-cover" />
              ) : null}
              <div className="space-y-3 p-5 sm:p-6">
                <h1 className="text-2xl leading-tight font-bold">{c.title}</h1>
                <div className="flex flex-wrap gap-1.5">
                  <span className={eChip}>
                    <CalendarDays className="size-3.5" aria-hidden="true" /> {onDay(c.starts_on)} – {onDay(c.ends_on)} · {c.days} {c.days === 1 ? "day" : "days"}
                  </span>
                  <span className={eChip}>
                    <Users className="size-3.5" aria-hidden="true" /> {c.participants} joined
                  </span>
                  {c.state === "active" ? <span className={eChip}>Day {c.today} of {c.days}</span> : null}
                  {c.state === "upcoming" ? <span className={eChip}>Starts {onDay(c.starts_on)}</span> : null}
                  {ended ? <span className={eChip}>Finished</span> : null}
                </div>
                {c.description ? <LinkedText text={c.description} className="text-[15px] leading-relaxed break-words whitespace-pre-wrap" /> : null}
                <ChallengeJoin sub={sub} challengeId={c.id} joined={c.joined} ended={ended} />
              </div>
            </article>
            {c.joined ? (
              <div className={`${eCard} p-4`} aria-live="polite">
                {c.completed_at ? (
                  <p className="flex items-center gap-2 font-semibold text-[var(--success)]">
                    <CheckCircle2 className="size-5" aria-hidden="true" /> You completed this challenge
                  </p>
                ) : (
                  <>
                    <p className="text-sm font-semibold">
                      Your progress: {c.done} of {c.tasks} tasks
                    </p>
                    <div className="mt-2 h-2 overflow-hidden rounded-full bg-[var(--surface-alt)]" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Your progress">
                      <div className="h-full rounded-full bg-[var(--primary)]" style={{ width: `${pct}%` }} />
                    </div>
                  </>
                )}
              </div>
            ) : null}
            {c.task_list.length ? (
              <ChallengeTasks sub={sub} challengeId={c.id} tasks={c.task_list} joined={c.joined && !ended} allowNotes={c.allow_notes} />
            ) : (
              <p className={`text-sm ${eMuted}`}>The team hasn&apos;t added tasks yet.</p>
            )}
          </div>
          <aside className={`${eCard} p-5`} aria-labelledby="progress-board">
            <h2 id="progress-board" className="flex items-center gap-2 text-sm font-semibold">
              <Trophy className="size-4 text-[var(--primary)]" aria-hidden="true" /> Everyone&apos;s progress
            </h2>
            {c.progress.length ? (
              <ol className="mt-3 space-y-2">
                {c.progress.map((p, i) => (
                  <li key={i} className={`flex items-center justify-between gap-2 text-sm ${p.me ? "font-semibold" : ""}`}>
                    <span className="min-w-0 truncate">
                      {p.name}
                      {p.me ? " (you)" : ""}
                    </span>
                    <span className={`shrink-0 tabular-nums ${p.completed ? "text-[var(--success)]" : eMuted}`}>
                      {p.completed ? "Done" : `${p.done}/${c.tasks}`}
                    </span>
                  </li>
                ))}
              </ol>
            ) : (
              <p className={`mt-2 text-sm ${eMuted}`}>No one has joined yet. Be the first.</p>
            )}
          </aside>
        </div>
      </div>
      <EngagementPulse sub={sub} shareUrl={`${base}/leaderboard`} />
    </PortalShell>
  );
}
