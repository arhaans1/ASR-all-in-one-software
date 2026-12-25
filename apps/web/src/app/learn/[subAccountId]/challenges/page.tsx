import { studentChallenges, type ChallengeSummary } from "@asr/core";
import { CalendarDays, CheckCircle2, Flag, Users } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { portalTx } from "@/lib/learn";
import { portalBase } from "@/lib/portal-base";
import { EngagementPulse } from "../_ui/engagement/pulse";
import { eCard, eChip, eMuted, ePrimary } from "../_ui/engagement/styles";
import { requirePortal } from "../_ui/load";
import { PortalShell } from "../_ui/shell";
import { PageTitle, PortalCanvas, sectionTitle } from "../_ui/ui";

export const dynamic = "force-dynamic";
export const metadata = { title: "Challenges", robots: { index: false } };

const day = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
/** A "YYYY-MM-DD" day (the account's calendar date) as "12 Jan". */
function onDay(d: string) {
  return day.format(new Date(`${d}T00:00:00Z`));
}

/**
 * Challenges (docs/COMMUNITY.md "Challenges"): the portal's live, upcoming and finished challenges. Each is a set of daily
 * tasks; joining and ticking tasks earn points, finishing earns the challenge bonus.
 */
export default async function Challenges({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId: sub } = await params;
  const base = await portalBase(sub);
  const { contactId, home } = await requirePortal(sub, "/challenges");
  const list = await portalTx((tx) => studentChallenges(tx, sub, contactId));
  const groups: [string, ChallengeSummary[]][] = [
    ["Happening now", list.filter((c) => c.state === "active")],
    ["Coming up", list.filter((c) => c.state === "upcoming")],
    ["Finished", list.filter((c) => c.state === "ended")],
  ];
  return (
    <PortalShell sub={sub} tab="challenges" home={home}>
      <PortalCanvas width="max-w-4xl" className="space-y-6">
        <PageTitle title="Challenges" sub="Do a little every day with everyone else, and earn points as you go." />
        {list.length === 0 ? (
          <div data-empty-state="challenges" className={`${eCard} px-6 py-10 text-center`}>
            <span className="mx-auto flex size-12 items-center justify-center rounded-2xl bg-[var(--primary-soft)]">
              <Flag className="size-6 text-[var(--primary-ink)]" aria-hidden="true" />
            </span>
            <p className="mt-4 text-lg font-semibold">No challenges yet</p>
            <p className={`mx-auto mt-1 max-w-sm text-[15px] ${eMuted}`}>When the team starts one, it shows here. Meanwhile, see where you stand.</p>
            <Link href={`${base}/leaderboard`} className={`${ePrimary} mt-5`}>
              Open the leaderboard
            </Link>
          </div>
        ) : (
          groups
            .filter(([, items]) => items.length)
            .map(([label, items]) => (
              <section key={label} aria-label={label} className="space-y-2.5">
                <h2 className={sectionTitle}>{label}</h2>
                <ul className="grid gap-3 sm:grid-cols-2">
                  {items.map((c) => (
                    <li key={c.id}>
                      <Link href={`${base}/challenges/${c.id}`} data-challenge={c.id} className={`${eCard} block h-full overflow-hidden transition duration-200 hover:border-[var(--primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--primary)] motion-reduce:transition-none`}>
                        {c.cover_url ? (
                          // eslint-disable-next-line @next/next/no-img-element -- the team's own image
                          <img src={c.cover_url} alt="" className="aspect-[16/6] w-full object-cover" />
                        ) : null}
                        <div className="space-y-2 p-4">
                          <p className="text-[17px] leading-snug font-semibold">{c.title}</p>
                          <div className="flex flex-wrap gap-1.5">
                            <span className={eChip}>
                              <CalendarDays className="size-3.5" aria-hidden="true" /> {onDay(c.starts_on)} – {onDay(c.ends_on)}
                            </span>
                            <span className={eChip}>
                              <Users className="size-3.5" aria-hidden="true" /> {c.participants} joined
                            </span>
                            {c.completed_at ? (
                              <span className={`${eChip} text-[var(--success)]`}>
                                <CheckCircle2 className="size-3.5" aria-hidden="true" /> Completed
                              </span>
                            ) : null}
                          </div>
                          {c.joined && c.tasks ? (
                            <div>
                              <div className="h-2 overflow-hidden rounded-full bg-[var(--surface-alt)]" role="progressbar" aria-valuemin={0} aria-valuemax={c.tasks} aria-valuenow={c.done} aria-label="Your progress">
                                <div className="h-full rounded-full bg-[var(--primary)]" style={{ width: `${Math.round((c.done / c.tasks) * 100)}%` }} />
                              </div>
                              <p className={`mt-1 text-[13px] ${eMuted}`}>
                                {c.done} of {c.tasks} tasks done
                              </p>
                            </div>
                          ) : c.state === "active" ? (
                            <p className={`text-[13px] ${eMuted}`}>Day {c.today} of {c.days}</p>
                          ) : null}
                        </div>
                      </Link>
                    </li>
                  ))}
                </ul>
              </section>
            ))
        )}
      </PortalCanvas>
      <EngagementPulse sub={sub} shareUrl={`${base}/leaderboard`} />
    </PortalShell>
  );
}
