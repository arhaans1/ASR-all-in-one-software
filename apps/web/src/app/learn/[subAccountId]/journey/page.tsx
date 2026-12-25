import { journeyPhases, studentJourney } from "@asr/core";
import { CheckCircle2, Circle, Route, Sparkles } from "lucide-react";
import { portalTx } from "@/lib/learn";
import { journeyTickAction } from "../actions";
import { eCard, eChip, eMuted } from "../_ui/engagement/styles";
import { requirePortal } from "../_ui/load";
import { PortalShell } from "../_ui/shell";
import { PageTitle, PortalCanvas, sectionTitle } from "../_ui/ui";

export const dynamic = "force-dynamic";
export const metadata = { title: "My journey", robots: { index: false } };

const day = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" });

/**
 * My journey (docs/COMMUNITY.md "Member journey"): the steps the team set out, phase by phase. Automatic steps tick
 * themselves when the member does the thing; the rest the member ticks (or the team ticks for them).
 */
export default async function Journey({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId: sub } = await params;
  const { contactId, home } = await requirePortal(sub, "/journey");
  const journey = await portalTx((tx) => studentJourney(tx, sub, contactId));
  const steps = journey?.steps ?? [];
  const done = steps.filter((s) => s.completed_at).length;
  const pct = steps.length ? Math.round((done / steps.length) * 100) : 0;
  const next = steps.find((s) => !s.completed_at);
  return (
    <PortalShell sub={sub} tab="journey" home={home}>
      <PortalCanvas width="max-w-3xl" className="space-y-5">
        <PageTitle title="My journey" sub="Step by step, at your own pace." />
        {steps.length === 0 ? (
          <div data-empty-state="journey" className={`${eCard} px-6 py-10 text-center`}>
            <span className="mx-auto flex size-12 items-center justify-center rounded-2xl bg-[var(--primary-soft)]">
              <Route className="size-6 text-[var(--primary-ink)]" aria-hidden="true" />
            </span>
            <p className="mt-4 text-lg font-semibold">No steps yet</p>
            <p className={`mx-auto mt-1 max-w-sm text-[15px] ${eMuted}`}>When the team sets out your journey, the steps show here.</p>
          </div>
        ) : (
          <>
            <div className={`${eCard} p-4`} data-journey-progress={pct}>
              <div className="flex items-center justify-between gap-3 text-[15px]">
                <p className="font-semibold">
                  {done} of {steps.length} steps done
                </p>
                <p className={eMuted}>{pct}%</p>
              </div>
              <div className="mt-2 h-2 overflow-hidden rounded-full bg-[var(--surface-alt)]" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Journey progress">
                <div className="h-full rounded-full bg-[var(--primary)] transition-all motion-reduce:transition-none" style={{ width: `${pct}%` }} />
              </div>
              {next ? (
                <p className={`mt-3 text-sm ${eMuted}`}>
                  Next: <span className="font-medium text-[var(--text)]">{next.title}</span>
                </p>
              ) : (
                <p className="mt-3 flex items-center gap-1.5 text-sm font-medium text-[var(--primary-ink)]">
                  <Sparkles className="size-4" aria-hidden="true" /> You've done every step. Well done!
                </p>
              )}
            </div>
            {journeyPhases(steps).map((p) => (
              <section key={p.phase} aria-label={p.phase} className="space-y-2.5">
                <h2 className={sectionTitle}>{p.phase}</h2>
                <ol className="space-y-2">
                  {p.steps.map((s) => {
                    const isDone = !!s.completed_at;
                    const canTick = s.completion === "manual" && (!isDone || s.ticked_by === "self");
                    return (
                      <li key={s.id} data-journey-step={s.title} data-done={isDone ? "true" : "false"} className={`${eCard} flex items-start gap-3 p-4`}>
                        {canTick ? (
                          <form action={journeyTickAction.bind(null, sub, s.id, !isDone)}>
                            <button
                              type="submit"
                              aria-label={isDone ? `Untick ${s.title}` : `Mark ${s.title} done`}
                              className="flex size-11 -m-2.5 items-center justify-center rounded-full focus-visible:outline-2 focus-visible:outline-[var(--primary)]"
                            >
                              {isDone ? <CheckCircle2 className="size-6 text-[var(--primary-ink)]" aria-hidden="true" /> : <Circle className={`size-6 ${eMuted}`} aria-hidden="true" />}
                            </button>
                          </form>
                        ) : isDone ? (
                          <CheckCircle2 className="mt-0.5 size-6 shrink-0 text-[var(--primary-ink)]" aria-hidden="true" />
                        ) : (
                          <Circle className={`mt-0.5 size-6 shrink-0 ${eMuted}`} aria-hidden="true" />
                        )}
                        <div className="min-w-0 flex-1">
                          <p className={`font-medium ${isDone ? "line-through decoration-[var(--muted)]/60" : ""}`}>{s.title}</p>
                          {s.description ? <p className={`mt-0.5 text-sm whitespace-pre-line ${eMuted}`}>{s.description}</p> : null}
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            {s.completion === "auto" && !isDone ? <span className={eChip}>Ticks itself when you do it</span> : null}
                            {isDone && s.completed_at ? (
                              <span className={eChip}>
                                Done {day.format(new Date(s.completed_at))}
                                {s.ticked_by === "team" ? " · ticked by the team" : ""}
                              </span>
                            ) : null}
                            {s.tier ? <span className={eChip}>{s.tier.name}</span> : null}
                          </div>
                          {s.note ? <p className="mt-2 text-sm italic">“{s.note}”</p> : null}
                        </div>
                      </li>
                    );
                  })}
                </ol>
              </section>
            ))}
          </>
        )}
      </PortalCanvas>
    </PortalShell>
  );
}
