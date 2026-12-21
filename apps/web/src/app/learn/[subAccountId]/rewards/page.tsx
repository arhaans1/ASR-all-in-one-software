import { studentRewards } from "@asr/core";
import { Award, BookOpen, Gift, Hash, Lock, Sparkles } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { portalTx } from "@/lib/learn";
import { portalBase } from "@/lib/portal-base";
import { eCard, eChip, eMuted } from "../_ui/engagement/styles";
import { requirePortal } from "../_ui/load";
import { PortalShell } from "../_ui/shell";
import { PageTitle } from "../_ui/ui";

export const dynamic = "force-dynamic";
export const metadata = { title: "Rewards", robots: { index: false } };

const day = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });

/**
 * Rewards (docs/COMMUNITY.md "Points rewards"): what members get as their points grow (a badge, a channel, a lesson or
 * a surprise from the team), what they already earned and how far the next one is.
 */
export default async function Rewards({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId: sub } = await params;
  const base = await portalBase(sub);
  const { contactId, home } = await requirePortal(sub, "/rewards");
  const data = await portalTx((tx) => studentRewards(tx, sub, contactId));
  const points = data?.points ?? 0;
  const rewards = data?.rewards ?? [];
  const next = rewards.find((r) => !r.earned_at);
  const pointsWord = (n: number) => `${n.toLocaleString("en-IN")} ${n === 1 ? "point" : "points"}`;
  return (
    <PortalShell sub={sub} tab="rewards" home={home}>
      <div className="mx-auto max-w-3xl space-y-5 px-4 pt-4 pb-6 text-[var(--text)] sm:px-6 sm:pt-6">
        <PageTitle title="Rewards" sub={`You have ${pointsWord(points)}.`} />
        {rewards.length === 0 ? (
          <div data-empty-state="rewards" className={`${eCard} px-6 py-10 text-center`}>
            <span className="mx-auto flex size-12 items-center justify-center rounded-2xl bg-[var(--primary-soft)]">
              <Gift className="size-6 text-[var(--primary)]" aria-hidden="true" />
            </span>
            <p className="mt-4 font-semibold">No rewards yet</p>
            <p className={`mx-auto mt-1 max-w-xs text-sm ${eMuted}`}>Keep earning points: when the team adds rewards, they show here.</p>
          </div>
        ) : (
          <>
            {next ? (
              <div className={`${eCard} p-4`} data-next-reward={next.name}>
                <p className="text-sm font-semibold">
                  {pointsWord(Math.max(next.min_points - points, 0))} to go for {next.name}
                </p>
                <div
                  className="mt-2 h-2 overflow-hidden rounded-full bg-[var(--surface-alt)]"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={next.min_points}
                  aria-valuenow={Math.min(points, next.min_points)}
                  aria-label={`Progress to ${next.name}`}
                >
                  <div className="h-full rounded-full bg-[var(--primary)]" style={{ width: `${Math.min(100, Math.round((points / Math.max(next.min_points, 1)) * 100))}%` }} />
                </div>
              </div>
            ) : (
              <p className="flex items-center gap-1.5 text-sm font-medium text-[var(--primary)]">
                <Sparkles className="size-4" aria-hidden="true" /> You've earned every reward. Well done!
              </p>
            )}
            <ul className="grid gap-3 sm:grid-cols-2" data-testid="member-rewards">
              {rewards.map((r) => {
                const earned = !!r.earned_at;
                const Icon = r.type === "badge" ? Award : r.type === "unlock_channel" ? Hash : r.type === "unlock_lesson" ? BookOpen : Gift;
                const href = earned && r.channel ? `${base}/community/${r.channel.community_id}?c=${r.channel.id}` : earned && r.lesson ? `${base}/c/${r.lesson.course_id}?l=${r.lesson.id}` : null;
                return (
                  <li key={r.id} data-reward={r.name} data-earned={earned ? "true" : "false"} className={`${eCard} flex gap-3 p-4 ${earned ? "" : "opacity-80"}`}>
                    <span className={`flex size-10 shrink-0 items-center justify-center rounded-xl ${earned ? "bg-[var(--primary-soft)]" : "bg-[var(--surface-alt)]"}`}>
                      {earned ? <Icon className="size-5 text-[var(--primary)]" aria-hidden="true" /> : <Lock className={`size-5 ${eMuted}`} aria-hidden="true" />}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold">{r.name}</p>
                      <p className={`text-sm ${eMuted}`}>
                        {r.type === "badge" && r.badge ? `The “${r.badge.name}” badge` : null}
                        {r.type === "unlock_channel" && r.channel ? `Opens #${r.channel.name}` : null}
                        {r.type === "unlock_lesson" && r.lesson ? `Opens the lesson “${r.lesson.title}”` : null}
                        {r.type === "notify_team" ? (r.description ?? "A reward from the team: they hear when you reach it") : null}
                      </p>
                      {r.type !== "notify_team" && r.description ? <p className={`mt-1 text-sm ${eMuted}`}>{r.description}</p> : null}
                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        <span className={eChip}>{pointsWord(r.min_points)}</span>
                        {earned && r.earned_at ? <span className={eChip}>Earned {day.format(new Date(r.earned_at))}</span> : null}
                        {href ? (
                          <Link href={href} className="text-sm font-medium text-[var(--link)] hover:underline">
                            Open
                          </Link>
                        ) : null}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
    </PortalShell>
  );
}
