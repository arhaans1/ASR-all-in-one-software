"use client";

import type { ChecklistKey, MemberOnboarding } from "@asr/core";
import { Check, X } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { onboardingDoneAction } from "../actions";

/**
 * The welcome pop-up and the guidelines to accept (docs/COURSES.md "Onboarding"), over every portal page until the
 * member has seen them: first the welcome (once), then the guidelines (once, and again after they change). The
 * guidelines can't be skipped; the welcome closes with its button, the cross or Escape.
 */
export function OnboardingDialog({ sub, onboarding, firstName, businessName, color }: { sub: string; onboarding: MemberOnboarding; firstName: string | null; businessName: string; color: string }) {
  const router = useRouter();
  const [step, setStep] = useState<"welcome" | "guidelines" | null>(onboarding.welcome ? "welcome" : onboarding.guidelines ? "guidelines" : null);
  const [agreed, setAgreed] = useState(false);
  const [pending, start] = useTransition();
  const button = useRef<HTMLButtonElement>(null);

  const finish = (what: "welcome" | "guidelines") =>
    start(async () => {
      await onboardingDoneAction(sub, what);
      const next = what === "welcome" && onboarding.guidelines ? "guidelines" : null;
      setStep(next);
      if (!next) router.refresh();
    });

  useEffect(() => {
    if (!step) return;
    button.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && step === "welcome" && !pending) finish("welcome");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, pending]);

  if (!step) return null;
  const name = firstName?.trim() || "there";
  const welcomeText = onboarding.welcome?.text?.replace(/\{\s*first_name\s*\}/gi, name);
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4">
      <div role="dialog" aria-modal="true" aria-labelledby="onboarding-title" data-testid={`onboarding-${step}`} className="relative max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-white p-6 shadow-xl sm:rounded-3xl sm:p-8">
        {step === "welcome" ? (
          <>
            <button type="button" onClick={() => finish("welcome")} disabled={pending} aria-label="Close" className="absolute top-4 right-4 rounded-full p-1.5 text-[var(--muted)] hover:bg-black/5 hover:text-black">
              <X className="size-5" aria-hidden="true" />
            </button>
            <h2 id="onboarding-title" className="pr-8 text-2xl font-bold tracking-tight">
              {onboarding.welcome?.title?.replace(/\{\s*first_name\s*\}/gi, name) || `Welcome to ${businessName}, ${name}!`}
            </h2>
            {welcomeText ? <p className="mt-3 text-[15px] leading-relaxed whitespace-pre-line text-[var(--text-soft)]">{welcomeText}</p> : null}
            <button ref={button} type="button" onClick={() => finish("welcome")} disabled={pending} className="mt-6 w-full rounded-xl px-5 py-3 text-[15px] font-semibold text-white shadow-sm disabled:opacity-60" style={{ backgroundColor: color }}>
              {onboarding.guidelines ? "Next" : "Let's go"}
            </button>
          </>
        ) : (
          <>
            <h2 id="onboarding-title" className="text-2xl font-bold tracking-tight">
              {onboarding.guidelines?.changed ? "Our community guidelines have changed" : "Community guidelines"}
            </h2>
            <p className="mt-1 text-sm text-[var(--muted)]">{onboarding.guidelines?.changed ? "Please read them again and accept them to carry on." : "Please read them and accept them to join in."}</p>
            <div data-testid="guidelines-text" className="mt-4 max-h-[45vh] overflow-y-auto rounded-xl bg-black/[0.03] p-4 text-[15px] leading-relaxed whitespace-pre-line text-[var(--text-soft)]">
              {onboarding.guidelines?.text}
            </div>
            <label className="mt-4 flex items-start gap-2 text-sm">
              <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="mt-0.5 size-4" style={{ accentColor: color }} />
              <span>I&apos;ve read the guidelines and agree to follow them</span>
            </label>
            <button ref={button} type="button" onClick={() => finish("guidelines")} disabled={!agreed || pending} className="mt-5 w-full rounded-xl px-5 py-3 text-[15px] font-semibold text-white shadow-sm disabled:opacity-50" style={{ backgroundColor: color }}>
              Accept and continue
            </button>
          </>
        )}
      </div>
    </div>
  );
}

const LABELS: Record<ChecklistKey, string> = {
  guidelines: "Accept the community guidelines",
  profile: "Finish your profile",
  post: "Introduce yourself",
  course: "Start your first course",
  live_call: "Join a live call",
};

/** The first-week checklist on the Community tab (docs/COURSES.md "Onboarding"): gone once every item is done or hidden. */
export function OnboardingChecklist({ sub, items, base, home, color }: { sub: string; items: NonNullable<MemberOnboarding["checklist"]>; base: string; home: string; color: string }) {
  const router = useRouter();
  const [hidden, setHidden] = useState(false);
  const [pending, start] = useTransition();
  if (hidden) return null;
  const done = items.filter((i) => i.done).length;
  const href: Record<ChecklistKey, string | null> = { guidelines: null, profile: `${base}/account`, post: home, course: `${base}/learning`, live_call: `${base}/calendar` };
  return (
    <section data-testid="onboarding-checklist" aria-labelledby="checklist-title" className="rounded-2xl bg-white p-4 shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06]">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 id="checklist-title" className="text-lg font-bold tracking-tight">Your first week</h2>
          <p className="text-[13px] text-[var(--muted)]">{done} of {items.length} done</p>
        </div>
        <button
          type="button"
          disabled={pending}
          onClick={() =>
            start(async () => {
              await onboardingDoneAction(sub, "checklist");
              setHidden(true);
              router.refresh();
            })
          }
          className="text-[13px] text-[var(--muted)] hover:text-black"
        >
          Hide
        </button>
      </div>
      <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-black/5" aria-hidden="true">
        <div className="h-full rounded-full" style={{ width: `${Math.round((done / items.length) * 100)}%`, backgroundColor: color }} />
      </div>
      <ul className="mt-3 space-y-1.5 text-sm">
        {items.map((i) => {
          const label = LABELS[i.key];
          const link = href[i.key];
          return (
            <li key={i.key} data-checklist={i.key} data-done={i.done ? "true" : "false"} className="flex items-center gap-2">
              <span className="flex size-5 shrink-0 items-center justify-center rounded-full ring-1 ring-black/10" style={i.done ? { backgroundColor: color, boxShadow: "none" } : undefined}>
                {i.done ? <Check className="size-3.5 text-white" aria-hidden="true" /> : null}
              </span>
              {i.done || !link ? (
                <span className={i.done ? "text-[var(--muted)] line-through" : ""}>{label}</span>
              ) : (
                <Link href={link} className="hover:underline">{label}</Link>
              )}
              <span className="sr-only">{i.done ? "(done)" : "(to do)"}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
