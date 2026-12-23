import { ONBOARDING_LOCK_NOTE, type OnboardingItem } from "@asr/core";
import { CheckCircle2, Circle, ExternalLink, Lock, LockOpen } from "lucide-react";
import type { ActionState } from "@/lib/actions";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { ReplayOnboardingVideo } from "./onboarding-video";
import { StepTick, type TickAction } from "./step-tick";

/**
 * The client's note while the account is locked until onboarding is complete (docs/ONBOARDING-REVAMP.md "Onboarding
 * lock"): always the locked message, how many onboarding tasks are done (the checklist, not the form's sections), and
 * the agency's link and custom steps to tick (the form below covers the others).
 */
export function OnboardingLockNote({ checklist, onTick, video }: { checklist: OnboardingItem[]; onTick: TickAction; /** The agency has an onboarding video to replay. */ video?: boolean }) {
  const done = checklist.filter((c) => c.done).length;
  const own = checklist.filter((c) => !c.step);
  return (
    <div role="status" data-testid="onboarding-lock-note" className="mb-6 rounded-xl border border-brand/20 bg-brand-soft/60 p-4 text-sm text-ink">
      <div className="flex items-start gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-surface text-brand">
          <Lock className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-semibold text-ink">{ONBOARDING_LOCK_NOTE}</p>
          <p className="mt-0.5 text-muted">
            The rest of the app opens as soon as onboarding is complete: fill in the form below, do every required task and submit it.
            {checklist.length ? (
              <>
                {" "}
                <span data-testid="onboarding-lock-progress" className="font-medium text-ink">
                  {done} of {checklist.length} onboarding {checklist.length === 1 ? "task" : "tasks"} done.
                </span>
              </>
            ) : null}
          </p>
          {video ? (
            <p className="mt-2">
              <ReplayOnboardingVideo />
            </p>
          ) : null}
          {own.length ? (
            <ul className="mt-3 space-y-1">
              {own.map((c) => (
                <li key={c.key} className="flex flex-wrap items-center gap-2 rounded-lg bg-surface px-2 py-1.5" data-testid={`step-${c.key}`}>
                  {c.done ? <CheckCircle2 className="size-4 shrink-0 text-success" aria-label="Done" /> : <Circle className="size-4 shrink-0 text-subtle" aria-label="Not done yet" />}
                  <div className="min-w-0 flex-1">
                    <span className={c.done ? "text-muted line-through" : "text-ink"}>
                      {c.label}
                      {c.required ? null : <span className="ml-1.5 text-xs text-subtle">(optional)</span>}
                    </span>
                    {c.help ? <p className="text-xs text-muted">{c.help}</p> : null}
                  </div>
                  {c.url ? (
                    <a href={c.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs font-medium text-brand hover:underline">
                      Open <ExternalLink className="size-3" />
                    </a>
                  ) : null}
                  {c.taskId ? <StepTick taskId={c.taskId} done={c.done} onTick={onTick} /> : null}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** The team's view of a locked account: the client is held on this tab, Team Chat and the Library; open it by hand if needed. */
export function TeamLockBanner({ unlock }: { unlock: ((state: ActionState, form: FormData) => Promise<ActionState>) | null }) {
  return (
    <div role="status" data-testid="team-lock-banner" className="mb-4 flex flex-wrap items-center gap-3 rounded-xl border border-warning/30 bg-warning/10 px-4 py-3 text-sm text-ink">
      <Lock className="size-4 shrink-0 text-warning" aria-hidden />
      <span className="min-w-0 flex-1">
        The app is locked for your client until onboarding is complete: they only see Onboarding, Team Chat and the Library (to add their files). It opens by itself once they submit the form with every required step done.
      </span>
      {unlock ? (
        <ActionForm action={unlock} successMessage="Unlocked: your client has the whole app now">
          <SubmitButton variant="secondary" size="sm">
            <LockOpen className="size-4" /> Unlock now
          </SubmitButton>
        </ActionForm>
      ) : null}
    </div>
  );
}
