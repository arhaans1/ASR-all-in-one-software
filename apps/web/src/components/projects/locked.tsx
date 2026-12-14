import type { OnboardingItem } from "@asr/core";
import { ArrowRight, CheckCircle2, Circle, ExternalLink, Lock } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { buttonClass, Card } from "@/components/ui";
import { StepTick, type TickAction } from "./step-tick";

const Mark = ({ done }: { done: boolean }) =>
  done ? <CheckCircle2 className="size-4 shrink-0 text-success" aria-label="Done" /> : <Circle className="size-4 shrink-0 text-subtle" aria-label="Not done yet" />;

const Label = ({ item }: { item: OnboardingItem }) => (
  <span className={item.done ? "text-muted line-through" : "text-ink"}>
    {item.label}
    {item.required ? null : <span className="ml-1.5 text-xs text-subtle no-underline">(optional)</span>}
  </span>
);

/**
 * The client's Project overview before onboarding is complete (docs/ONBOARDING-REVAMP.md §2): visible but gated, with
 * what's still missing and a link to the Onboarding step for each. Link and custom steps (the agency's own) are ticked
 * here; only required steps hold the overview back.
 */
export function ProjectLocked({ checklist, onboardingHref, projectName, onTick }: { checklist: OnboardingItem[]; onboardingHref: string; projectName?: string | null; onTick?: TickAction }) {
  const done = checklist.filter((c) => c.done).length;
  const next = checklist.find((c) => !c.done && c.step);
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
                {c.step ? (
                  <Link href={`${onboardingHref}?step=${c.step}`} className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-surface-muted">
                    <Mark done={c.done} />
                    <Label item={c} />
                  </Link>
                ) : (
                  <div className="flex flex-wrap items-center gap-2 rounded-lg px-2 py-1.5" data-testid={`step-${c.key}`}>
                    <Mark done={c.done} />
                    <div className="min-w-0 flex-1">
                      <Label item={c} />
                      {c.help ? <p className="text-xs text-muted">{c.help}</p> : null}
                    </div>
                    {c.url ? (
                      <a href={c.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs font-medium text-brand hover:underline">
                        Open <ExternalLink className="size-3" />
                      </a>
                    ) : null}
                    {c.taskId && onTick ? <StepTick taskId={c.taskId} done={c.done} onTick={onTick} /> : null}
                  </div>
                )}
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
