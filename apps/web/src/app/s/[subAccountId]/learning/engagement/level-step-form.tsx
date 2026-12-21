"use client";

import { useState } from "react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Checkbox, Field, SelectField } from "@/components/ui";
import type { ActionState } from "@/lib/actions";

type Option = { id: string; name: string };
type Kind =
  | "module_completed"
  | "course_completed"
  | "lesson_completed"
  | "channel_post_count"
  | "checkin_streak"
  | "activity_streak"
  | "events_attended"
  | "challenge_completed"
  | "custom_action"
  | "app_event";

/**
 * Adds a step to a level that unlocks by steps (docs/COMMUNITY.md "Level steps"): what it counts, its target (a
 * module, a channel, a custom action…) and how many. The target list follows the kind picked.
 */
export function LevelStepForm({
  action,
  levels,
  kinds,
  options,
  effortOnly,
}: {
  action: (state: ActionState, form: FormData) => Promise<ActionState>;
  levels: { level: number; name: string }[];
  kinds: { key: Kind; label: string }[];
  options: { modules: Option[]; courses: Option[]; lessons: Option[]; channels: Option[]; challenges: Option[]; actions: (Option & { effort: boolean })[]; apps: Option[] };
  effortOnly: boolean;
}) {
  const [kind, setKind] = useState<Kind>("checkin_streak");
  const targets: Partial<Record<Kind, { label: string; list: Option[]; optional?: boolean }>> = {
    module_completed: { label: "Module", list: options.modules },
    course_completed: { label: "Course", list: options.courses },
    lesson_completed: { label: "Lesson", list: options.lessons },
    channel_post_count: { label: "Channel", list: options.channels },
    challenge_completed: { label: "Challenge", list: options.challenges, optional: true },
    custom_action: {
      label: "Custom action",
      list: options.actions.filter((a) => !effortOnly || a.effort).map((a) => ({ id: a.id, name: a.effort ? a.name : `${a.name} (counts a result)` })),
    },
  };
  const target = targets[kind];
  const counts = ["channel_post_count", "events_attended", "challenge_completed", "custom_action", "app_event"].includes(kind);
  const days = kind === "checkin_streak" || kind === "activity_streak";
  return (
    <ActionForm action={action} resetOnSuccess className="grid gap-3 sm:grid-cols-2">
      <SelectField label="Level" name="level" required defaultValue={levels[0]?.level ?? ""} id="step-level">
        {levels.map((l) => (
          <option key={l.level} value={l.level}>
            Level {l.level}: {l.name}
          </option>
        ))}
      </SelectField>
      <SelectField label="The member has to" name="kind" value={kind} onChange={(e) => setKind(e.target.value as Kind)} id="step-kind">
        {kinds.map((k) => (
          <option key={k.key} value={k.key}>
            {k.label}
          </option>
        ))}
      </SelectField>
      {target ? (
        <SelectField label={target.label} name={`target_${kind}`} required={!target.optional} defaultValue="" key={kind} id={`step-target-${kind}`}>
          <option value="" disabled={!target.optional}>
            {target.optional ? "Any" : target.list.length ? "Pick one" : "None yet"}
          </option>
          {target.list.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </SelectField>
      ) : null}
      {kind === "app_event" ? (
        <>
          <Field label="Mini app event" name="target_app_event" required maxLength={60} placeholder="workout_logged" id="step-event" hint="The event key the app sends." />
          <SelectField label="From the app" name="appId" defaultValue="" id="step-app">
            <option value="">Any app</option>
            {options.apps.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </SelectField>
        </>
      ) : null}
      {counts ? <Field label="How many times" name="count" type="number" min={1} max={100000} defaultValue={1} id="step-count" /> : null}
      {days ? <Field label="Days in a row" name="days" type="number" min={1} max={3650} required defaultValue={7} id="step-days" /> : null}
      <Field label="What members see (optional)" name="label" maxLength={120} placeholder="Introduce yourself in #welcome" id="step-label" className="sm:col-span-2" />
      {kind === "app_event" && !effortOnly ? (
        <Checkbox name="countsResult" label="This event records a result (a weight, an amount earned), not effort" className="sm:col-span-2" />
      ) : null}
      <div className="sm:col-span-2">
        <SubmitButton variant="secondary">Add step</SubmitButton>
      </div>
    </ActionForm>
  );
}
