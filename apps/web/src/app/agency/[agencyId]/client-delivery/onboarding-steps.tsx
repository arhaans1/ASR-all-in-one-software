"use client";

import { BUILTIN_STEP_KINDS, ONBOARDING_STEP_KINDS, STEP_KIND_LABELS, type OnboardingStep, type OnboardingStepKind } from "@asr/core/onboarding-steps";
import { ArrowDown, ArrowUp, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Badge, Button, Input } from "@/components/ui";
import { saveOnboardingStepsAction } from "./actions";
import { useUnsavedChanges } from "@/components/unsaved-changes";

const select = "h-8 rounded-lg border border-line bg-surface px-2 text-sm text-ink";

/**
 * The agency's client onboarding checklist (docs/ONBOARDING-REVAMP.md §9). The form-covered steps (form, uploads, Meta,
 * payment, domain) are ticked by the onboarding form; link and custom steps by the client. Required steps lock the
 * client's Project overview until done.
 */
export function OnboardingStepsEditor({ agencyId, initial, customised }: { agencyId: string; initial: OnboardingStep[]; customised: boolean }) {
  const router = useRouter();
  const [steps, setSteps] = useState(initial);
  const [dirty, setDirty] = useState(false);
  useUnsavedChanges(dirty);
  const [adding, setAdding] = useState("");
  const [pending, start] = useTransition();
  const update = (next: OnboardingStep[]) => {
    setSteps(next);
    setDirty(true);
  };
  const patch = (i: number, p: Partial<OnboardingStep>) => update(steps.map((s, n) => (n === i ? { ...s, ...p } : s)));
  const move = (i: number, by: number) => {
    const j = i + by;
    if (j < 0 || j >= steps.length) return;
    const next = [...steps];
    [next[i], next[j]] = [next[j]!, next[i]!];
    update(next);
  };
  const missing = BUILTIN_STEP_KINDS.filter((k) => !steps.some((s) => s.kind === k));
  const add = (kind: OnboardingStepKind) => {
    const builtin = kind in ONBOARDING_STEP_KINDS ? ONBOARDING_STEP_KINDS[kind as keyof typeof ONBOARDING_STEP_KINDS] : null;
    // Link and custom steps get their step_ key when saved.
    update([...steps, { key: builtin?.key ?? "", kind, name: builtin?.name ?? (kind === "link" ? "Open this link" : "New step"), required: true, ...(kind === "link" ? { url: "https://" } : {}) }]);
    setAdding("");
  };
  const save = (list: OnboardingStep[] | null, done: string) =>
    start(async () => {
      const res = await saveOnboardingStepsAction(agencyId, list);
      if ("error" in res) return void toast.error(res.error);
      setSteps(res.data.steps);
      setDirty(false);
      toast.success(done);
      router.refresh();
    });

  return (
    <div className="space-y-3">
      {!customised ? <Badge>Built-in steps: your first save makes them your own</Badge> : null}
      <ol className="space-y-2">
        {steps.map((s, i) => (
          <li key={`${s.kind}-${s.key}-${i}`} className="space-y-2 rounded-xl border border-line p-3" data-testid={`onboarding-step-${i}`}>
            <div className="flex flex-wrap items-center gap-2">
              <Input aria-label="Step name" value={s.name} onChange={(e) => patch(i, { name: e.target.value })} className="h-8 min-w-48 flex-1" maxLength={120} />
              <span className="text-xs text-muted">{STEP_KIND_LABELS[s.kind]}</span>
              <label className="flex items-center gap-1 text-xs text-muted">
                <input type="checkbox" checked={s.required} onChange={(e) => patch(i, { required: e.target.checked })} aria-label={`${s.name} is required`} /> Required
              </label>
              <span className="flex items-center gap-1">
                <Button type="button" variant="ghost" size="sm" aria-label={`Move ${s.name} up`} disabled={i === 0} onClick={() => move(i, -1)}>
                  <ArrowUp />
                </Button>
                <Button type="button" variant="ghost" size="sm" aria-label={`Move ${s.name} down`} disabled={i === steps.length - 1} onClick={() => move(i, 1)}>
                  <ArrowDown />
                </Button>
                <Button type="button" variant="ghost" size="sm" aria-label={`Remove ${s.name}`} onClick={() => update(steps.filter((_, n) => n !== i))}>
                  <Trash2 />
                </Button>
              </span>
            </div>
            {s.kind === "link" ? <Input aria-label={`Link for ${s.name}`} type="url" value={s.url ?? ""} onChange={(e) => patch(i, { url: e.target.value })} className="h-8" maxLength={1000} placeholder="https://…" /> : null}
            <Input aria-label={`Help for ${s.name}`} value={s.help ?? ""} onChange={(e) => patch(i, { help: e.target.value || undefined })} className="h-8" maxLength={500} placeholder="Optional help the client sees" />
          </li>
        ))}
      </ol>
      {!steps.length ? <p className="text-sm text-muted">No onboarding steps: projects start without a Client Onboarding phase and the Project overview is never locked.</p> : null}
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label="Add a step" className={select} value={adding} onChange={(e) => e.target.value && add(e.target.value as OnboardingStepKind)}>
          <option value="">Add a step…</option>
          {missing.map((k) => (
            <option key={k} value={k}>
              {STEP_KIND_LABELS[k]}
            </option>
          ))}
          <option value="link">{STEP_KIND_LABELS.link}</option>
          <option value="custom">{STEP_KIND_LABELS.custom}</option>
        </select>
        <span className="ml-auto flex items-center gap-2">
          {customised ? (
            <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={() => save(null, "Back to the built-in steps.")}>
              Use the built-in steps
            </Button>
          ) : null}
          <Button type="button" size="sm" disabled={pending || !dirty} onClick={() => save(steps, "Onboarding steps saved.")}>
            Save steps
          </Button>
        </span>
      </div>
      <p className="text-xs text-muted">
        Clients&apos; checklists follow these straight away. Projects launched from now on get them as their Client Onboarding tasks; projects already running keep theirs.
      </p>
    </div>
  );
}
