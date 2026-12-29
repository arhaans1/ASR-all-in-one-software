import type { OnboardingItem } from "@asr/core";
import { ArrowRight, CheckCircle2, Circle, ExternalLink } from "lucide-react";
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
 * The client's onboarding steps on top of the Project overview while some required ones are missing
 * (docs/ONBOARDING-REVAMP.md §2), with a link to the Onboarding step for each. Link and custom steps (the agency's own)
 * are ticked here. Nothing below it waits for them.
 */
export function OnboardingMissing({ checklist, onboardingHref, onTick }: { checklist: OnboardingItem[]; onboardingHref: string; onTick: TickAction }) {
  const done = checklist.filter((c) => c.done).length;
  const next = checklist.find((c) => !c.done && c.step);
  return (
    <Card className="mb-4 p-4 sm:p-5" data-testid="onboarding-missing">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1 basis-60">
          <h3 className="text-base font-semibold text-ink">Finish your onboarding</h3>
          <p className="mt-0.5 text-sm text-muted">
            {done} of {checklist.length} done. You can tick your other tasks below at any time.
          </p>
        </div>
        {next ? (
          <Link href={`${onboardingHref}?step=${next.step}`} className={buttonClass("primary", "sm")}>
            Continue onboarding <ArrowRight className="size-4" />
          </Link>
        ) : null}
      </div>
      <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-line" role="progressbar" aria-valuenow={done} aria-valuemin={0} aria-valuemax={checklist.length} aria-label="Onboarding done">
        <div className="h-full rounded-full bg-brand" style={{ width: `${(done / checklist.length) * 100}%` }} />
      </div>
      <ul className="mt-3 grid gap-x-4 gap-y-1 text-sm md:grid-cols-2">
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
                {c.taskId ? <StepTick taskId={c.taskId} done={c.done} onTick={onTick} /> : null}
              </div>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}
