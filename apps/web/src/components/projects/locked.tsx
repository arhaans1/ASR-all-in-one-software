import type { OnboardingItem } from "@asr/core";
import { ArrowRight, CheckCircle2, Circle, Lock } from "lucide-react";
import Link from "next/link";
import { buttonClass, Card } from "@/components/ui";

/**
 * The client's Project overview before onboarding is complete (docs/ONBOARDING-REVAMP.md §2): visible but gated, with
 * what's still missing and a link to the Onboarding step for each.
 */
export function ProjectLocked({ checklist, onboardingHref, projectName }: { checklist: OnboardingItem[]; onboardingHref: string; projectName?: string | null }) {
  const done = checklist.filter((c) => c.done).length;
  const next = checklist.find((c) => !c.done);
  return (
    <div className="relative min-h-[640px]" data-testid="project-locked">
      {/* A blurred stand-in for the board, so it's clear something is waiting here. */}
      <div aria-hidden className="pointer-events-none grid select-none gap-4 opacity-60 blur-[3px] md:grid-cols-4">
        {["To do", "In progress", "Waiting on you", "Done"].map((c, i) => (
          <div key={c} className="rounded-xl border border-line bg-surface-muted p-3">
            <p className="mb-3 text-sm font-semibold text-ink">{c}</p>
            {Array.from({ length: 4 - (i % 3) }, (_, j) => (
              <div key={j} className="mb-2 h-12 rounded-lg border border-line bg-surface" />
            ))}
          </div>
        ))}
      </div>
      <div className="absolute inset-0 flex items-start justify-center p-4 pt-8">
        <Card className="w-full max-w-lg p-6 shadow-lg">
          <div className="flex items-start gap-3">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-brand-soft text-brand">
              <Lock className="size-5" />
            </span>
            <div className="min-w-0">
              <h2 className="text-lg font-semibold text-ink">Your project overview unlocks after onboarding</h2>
              <p className="mt-1 text-sm text-muted">
                {projectName ? `${projectName}: ` : ""}our team starts work as soon as we have everything below. {done} of {checklist.length} done.
              </p>
            </div>
          </div>
          <div className="mt-4 h-1.5 overflow-hidden rounded-full bg-line" role="progressbar" aria-valuenow={done} aria-valuemin={0} aria-valuemax={checklist.length} aria-label="Onboarding done">
            <div className="h-full rounded-full bg-brand" style={{ width: `${(done / checklist.length) * 100}%` }} />
          </div>
          <ul className="mt-4 space-y-1.5 text-sm">
            {checklist.map((c) => (
              <li key={c.key}>
                <Link href={`${onboardingHref}?step=${c.step}`} className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-surface-muted">
                  {c.done ? <CheckCircle2 className="size-4 shrink-0 text-success" aria-label="Done" /> : <Circle className="size-4 shrink-0 text-subtle" aria-label="Not done yet" />}
                  <span className={c.done ? "text-muted line-through" : "text-ink"}>{c.label}</span>
                </Link>
              </li>
            ))}
          </ul>
          {next ? (
            <Link href={`${onboardingHref}?step=${next.step}`} className={buttonClass("primary", "md", "mt-5 w-full justify-center")}>
              Continue onboarding <ArrowRight className="size-4" />
            </Link>
          ) : null}
        </Card>
      </div>
    </div>
  );
}
