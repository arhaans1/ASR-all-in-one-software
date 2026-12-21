"use client";

import { useState } from "react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Checkbox, Field, SelectField, Textarea } from "@/components/ui";
import type { ActionState } from "@/lib/actions";

type Option = { id: string; name: string };
type Reward = {
  id: string;
  name: string;
  description: string | null;
  minPoints: number;
  rewardType: string;
  badgeId: string | null;
  channelId: string | null;
  lessonId: string | null;
  teamMessage: string | null;
  enabled: boolean;
};

const TYPES = [
  ["badge", "Give a badge"],
  ["unlock_channel", "Unlock a channel"],
  ["unlock_lesson", "Unlock a lesson"],
  ["notify_team", "Tell the team"],
] as const;

/** Add or change a points reward; the "what it gives" field follows the type picked. */
export function RewardForm({
  action,
  reward,
  badges,
  channels,
  lessons,
}: {
  action: (state: ActionState, form: FormData) => Promise<ActionState>;
  reward?: Reward;
  badges: Option[];
  channels: Option[];
  lessons: Option[];
}) {
  const [type, setType] = useState(reward?.rewardType ?? "badge");
  const key = reward?.id ?? "new";
  const pick = (label: string, name: string, options: Option[], value: string | null, empty: string) => (
    <SelectField label={label} name={name} required defaultValue={value ?? ""} id={`reward-${name}-${key}`}>
      <option value="" disabled>
        {options.length ? "Pick one" : empty}
      </option>
      {options.map((o) => (
        <option key={o.id} value={o.id}>
          {o.name}
        </option>
      ))}
    </SelectField>
  );
  return (
    <ActionForm action={action} resetOnSuccess={!reward} className="grid gap-3 sm:grid-cols-2">
      {reward ? <input type="hidden" name="id" value={reward.id} /> : null}
      <Field label="Name" name="name" required maxLength={80} defaultValue={reward?.name ?? ""} placeholder="Inner circle" id={`reward-name-${key}`} />
      <Field label="Points needed" name="minPoints" type="number" min={1} required defaultValue={reward?.minPoints ?? ""} placeholder="500" id={`reward-points-${key}`} />
      <SelectField label="What it does" name="rewardType" value={type} onChange={(e) => setType(e.target.value)} id={`reward-type-${key}`}>
        {TYPES.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </SelectField>
      {type === "badge" ? pick("Badge", "badgeId", badges, reward?.badgeId ?? null, "Add a badge on Engagement first") : null}
      {type === "unlock_channel" ? pick("Channel", "channelId", channels, reward?.channelId ?? null, "No channels yet") : null}
      {type === "unlock_lesson" ? pick("Lesson", "lessonId", lessons, reward?.lessonId ?? null, "No lessons yet") : null}
      {type === "notify_team" ? (
        <Field
          label="Note for the team"
          name="teamMessage"
          maxLength={500}
          defaultValue={reward?.teamMessage ?? ""}
          placeholder="Send them a welcome call invite"
          hint="Shown in the alert"
          id={`reward-msg-${key}`}
        />
      ) : null}
      <div className="sm:col-span-2">
        <label htmlFor={`reward-desc-${key}`} className="mb-1.5 block text-sm font-medium text-ink">
          What members see
        </label>
        <Textarea id={`reward-desc-${key}`} name="description" maxLength={500} rows={2} defaultValue={reward?.description ?? ""} placeholder="Reach 500 points to join our inner circle channel." />
      </div>
      {reward ? (
        <Checkbox name="enabled" defaultChecked={reward.enabled} label="On" />
      ) : (
        <fieldset className="grid gap-1.5 sm:col-span-2">
          <legend className="mb-1 text-sm font-medium text-ink">Members already past the mark</legend>
          <label className="inline-flex items-center gap-2 text-sm text-ink">
            <input type="radio" name="start" value="forward" defaultChecked className="accent-[var(--brand)]" /> Only points earned from now on count (they can still get it later, once)
          </label>
          <label className="inline-flex items-center gap-2 text-sm text-ink">
            <input type="radio" name="start" value="retroactive" className="accent-[var(--brand)]" /> Give it now to everyone already past the mark too
          </label>
        </fieldset>
      )}
      <div className="sm:col-span-2">
        <SubmitButton variant={reward ? "secondary" : "primary"}>{reward ? "Save reward" : "Add reward"}</SubmitButton>
      </div>
    </ActionForm>
  );
}
