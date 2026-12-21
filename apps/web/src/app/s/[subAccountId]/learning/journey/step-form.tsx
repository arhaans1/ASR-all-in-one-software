"use client";

import { useState } from "react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Checkbox, Field, SelectField, Textarea } from "@/components/ui";
import type { ActionState } from "@/lib/actions";

type Option = { id: string; name: string };
export type StepPickers = { courses: Option[]; modules: Option[]; lessons: Option[]; channels: Option[]; challenges: Option[]; tiers: Option[] };
type Step = {
  id: string;
  phaseName: string;
  title: string;
  description: string | null;
  completionType: "auto" | "manual";
  ruleKind: string | null;
  ruleConfig: Record<string, unknown>;
  requiredTierId: string | null;
  isEffortOnly: boolean;
  enabled: boolean;
};

const KINDS: [string, string][] = [
  ["lesson_completed", "Finishes a lesson"],
  ["module_completed", "Finishes a module"],
  ["course_completed", "Finishes a course"],
  ["channel_post_count", "Posts in a channel"],
  ["checkin_streak", "Check-in streak (days)"],
  ["activity_streak", "Activity streak (days)"],
  ["events_attended", "Attends live events"],
  ["challenge_completed", "Completes challenges"],
  ["custom_action", "Does a custom action"],
  ["app_event", "Does something in a mini app"],
];

/** Add or change a journey step; the rule's fields follow the kind picked. */
export function StepForm({
  action,
  step,
  pickers,
  effortOnly,
  phases,
}: {
  action: (state: ActionState, form: FormData) => Promise<ActionState>;
  step?: Step;
  pickers: StepPickers;
  effortOnly: boolean;
  phases: string[];
}) {
  const [completion, setCompletion] = useState<string>(step?.completionType ?? "manual");
  const [kind, setKind] = useState<string>(step?.ruleKind ?? "lesson_completed");
  const key = step?.id ?? "new";
  const cfg = (k: string) => (step?.ruleKind === kind ? String(step?.ruleConfig?.[k] ?? "") : "");
  const pick = (label: string, name: string, options: Option[]) => (
    <SelectField label={label} name={`cfg_${name}`} required defaultValue={cfg(name)} id={`step-${name}-${key}`} key={`${kind}-${name}`}>
      <option value="" disabled>
        {options.length ? "Pick one" : "None yet"}
      </option>
      {options.map((o) => (
        <option key={o.id} value={o.id}>
          {o.name}
        </option>
      ))}
    </SelectField>
  );
  const number = (label: string, name: string, placeholder: string) => (
    <Field label={label} name={`cfg_${name}`} type="number" min={1} defaultValue={cfg(name)} placeholder={placeholder} id={`step-${name}-${key}`} key={`${kind}-${name}`} />
  );
  return (
    <ActionForm action={action} resetOnSuccess={!step} className="grid gap-3 sm:grid-cols-2">
      {step ? <input type="hidden" name="id" value={step.id} /> : null}
      <Field label="Phase" name="phaseName" required maxLength={60} defaultValue={step?.phaseName ?? phases.at(-1) ?? ""} placeholder="Week 1: Get started" list={`phases-${key}`} id={`step-phase-${key}`} />
      <datalist id={`phases-${key}`}>
        {phases.map((p) => (
          <option key={p} value={p} />
        ))}
      </datalist>
      <Field label="Step" name="title" required maxLength={120} defaultValue={step?.title ?? ""} placeholder="Introduce yourself" id={`step-title-${key}`} />
      <div className="sm:col-span-2">
        <label htmlFor={`step-desc-${key}`} className="mb-1.5 block text-sm font-medium text-ink">
          What to do
        </label>
        <Textarea id={`step-desc-${key}`} name="description" maxLength={2000} rows={2} defaultValue={step?.description ?? ""} />
      </div>
      <SelectField label="How it's done" name="completionType" value={completion} onChange={(e) => setCompletion(e.target.value)} id={`step-completion-${key}`}>
        <option value="manual">The member or the team ticks it</option>
        <option value="auto">Automatically, when the member…</option>
      </SelectField>
      {completion === "auto" ? (
        <SelectField label="Done when the member" name="ruleKind" value={kind} onChange={(e) => setKind(e.target.value)} id={`step-kind-${key}`}>
          {KINDS.map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </SelectField>
      ) : (
        <span />
      )}
      {completion === "auto" ? (
        <>
          {kind === "lesson_completed" ? pick("Lesson", "lesson_id", pickers.lessons) : null}
          {kind === "module_completed" ? pick("Module", "module_id", pickers.modules) : null}
          {kind === "course_completed" ? pick("Course", "course_id", pickers.courses) : null}
          {kind === "channel_post_count" ? (
            <>
              {pick("Channel", "channel_id", pickers.channels)}
              {number("Posts", "count", "1")}
            </>
          ) : null}
          {kind === "checkin_streak" || kind === "activity_streak" ? number("Days in a row", "days", "7") : null}
          {kind === "events_attended" ? number("Events", "count", "3") : null}
          {kind === "challenge_completed" ? (
            <>
              <SelectField label="Challenge" name="cfg_challenge_id" defaultValue={cfg("challenge_id")} id={`step-challenge-${key}`} key={`${kind}-challenge`}>
                <option value="">Any challenge</option>
                {pickers.challenges.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </SelectField>
              {number("How many", "count", "1")}
            </>
          ) : null}
          {kind === "custom_action" ? (
            <>
              <Field label="Action key" name="cfg_action_key" required pattern="[a-z0-9][a-z0-9_]{1,39}" defaultValue={cfg("action_key")} placeholder="submitted_workbook" id={`step-action-${key}`} />
              {number("How many times", "count", "1")}
            </>
          ) : null}
          {kind === "app_event" ? (
            <>
              <Field label="Event key" name="cfg_event_key" required pattern="[a-z0-9_.:\-]{1,60}" defaultValue={cfg("event_key")} placeholder="habit.logged" id={`step-event-${key}`} />
              {number("How many times", "count", "1")}
            </>
          ) : null}
        </>
      ) : null}
      {pickers.tiers.length ? (
        <SelectField label="Only for" name="requiredTierId" defaultValue={step?.requiredTierId ?? ""} id={`step-tier-${key}`}>
          <option value="">Every member</option>
          {pickers.tiers.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name} members (or higher)
            </option>
          ))}
        </SelectField>
      ) : null}
      <fieldset className="grid gap-1.5 sm:col-span-2">
        <legend className="mb-1 text-sm font-medium text-ink">What it tracks</legend>
        <label className="inline-flex items-center gap-2 text-sm text-ink">
          <input type="radio" name="tracks" value="effort" defaultChecked={step ? step.isEffortOnly : true} className="accent-[var(--brand)]" /> Effort (showing up, posting, finishing lessons)
        </label>
        <label className={`inline-flex items-center gap-2 text-sm ${effortOnly ? "text-muted" : "text-ink"}`}>
          <input type="radio" name="tracks" value="result" defaultChecked={step ? !step.isEffortOnly : false} disabled={effortOnly} className="accent-[var(--brand)]" /> A result (a
          health number, money)
          {effortOnly ? <span className="text-xs">· off while effort-only mode is on</span> : null}
        </label>
      </fieldset>
      {step ? <Checkbox name="enabled" defaultChecked={step.enabled} label="Shown to members" /> : null}
      <div className="sm:col-span-2">
        <SubmitButton variant={step ? "secondary" : "primary"}>{step ? "Save step" : "Add step"}</SubmitButton>
      </div>
    </ActionForm>
  );
}
