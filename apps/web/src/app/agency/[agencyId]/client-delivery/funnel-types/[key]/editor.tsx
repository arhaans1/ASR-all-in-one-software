"use client";

import type { AgencyFunnelType, FunnelTypePhase } from "@asr/core/project-templates";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button, Card, CardBody, Input } from "@/components/ui";
import { saveFunnelTypeAction } from "../../actions";
import { useUnsavedChanges } from "@/components/unsaved-changes";

type Result<T> = { ok: true; data: T } | { ok?: false; error: string };
const failed = <T,>(r: Result<T>): r is { error: string } => "error" in r;

const move = <T,>(list: T[], i: number, by: number) => {
  const next = [...list];
  const j = i + by;
  if (j < 0 || j >= next.length) return next;
  [next[i], next[j]] = [next[j]!, next[i]!];
  return next;
};

const select = "h-8 rounded-lg border border-line bg-surface px-2 text-sm text-ink";

/**
 * A funnel type's name, project name, funnel builder type and task template (docs/ONBOARDING-REVAMP.md §9): phases in
 * order, each due some days after onboarding or the client's approval, with team and client tasks. Tasks keep their
 * keys when renamed (some features look tasks up by key).
 */
export function FunnelTypeEditor({ agencyId, type, builderTypes }: { agencyId: string; type: AgencyFunnelType; builderTypes: { key: string; label: string }[] }) {
  const router = useRouter();
  const [name, setName] = useState(type.name);
  const [projectName, setProjectName] = useState(type.projectName);
  const [builderType, setBuilderType] = useState(type.builderType ?? "");
  const [phases, setPhases] = useState<FunnelTypePhase[]>(type.template);
  const [dirty, setDirty] = useState(false);
  useUnsavedChanges(dirty);
  const [pending, start] = useTransition();
  const touch = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setDirty(true);
  };
  const update = touch(setPhases);
  const setPhase = (i: number, patch: Partial<FunnelTypePhase>) => update(phases.map((p, n) => (n === i ? { ...p, ...patch } : p)));
  const setTask = (i: number, j: number, patch: Partial<FunnelTypePhase["tasks"][number]>) => {
    const before = phases[i]!.tasks[j]!.name.trim();
    const renamed = patch.name !== undefined && patch.name.trim() !== before ? patch.name.trim() : null;
    // A renamed task stays the one later tasks wait for.
    update(
      phases.map((p, n) => ({
        ...p,
        tasks: p.tasks.map((t, m) => (n === i && m === j ? { ...t, ...patch } : renamed && t.dependsOn === before ? { ...t, dependsOn: renamed } : t)),
      })),
    );
  };
  /** Tasks listed before this one (any phase), named once: what it can wait for. */
  const earlier = (i: number, j: number) => {
    const all = phases.flatMap((p) => p.tasks.map((t) => t.name.trim()));
    const at = phases.slice(0, i).reduce((n, p) => n + p.tasks.length, 0) + j;
    return all.slice(0, at).filter((n, k, list) => n && list.indexOf(n) === k && all.filter((x) => x === n).length === 1);
  };
  const days = (v: string, min: number) => (v === "" ? undefined : Math.max(min, Math.min(365, Math.trunc(Number(v)))));

  const save = () =>
    start(async () => {
      const res = await saveFunnelTypeAction(agencyId, type.key, { name, projectName, builderType: builderType || null, template: phases });
      if (failed(res)) return void toast.error(res.error);
      setPhases(res.data.template);
      setDirty(false);
      toast.success("Funnel type saved. Projects launched from now on get these tasks.");
      router.refresh();
    });

  return (
    <div className="space-y-4">
      <Card>
        <CardBody className="grid gap-4 sm:grid-cols-3">
          <label className="space-y-1 text-sm font-medium text-ink">
            Name
            <Input value={name} onChange={(e) => touch(setName)(e.target.value)} maxLength={80} />
          </label>
          <label className="space-y-1 text-sm font-medium text-ink">
            Project name
            <Input value={projectName} onChange={(e) => touch(setProjectName)(e.target.value)} maxLength={120} />
          </label>
          <label className="space-y-1 text-sm font-medium text-ink">
            Funnel builder type
            <select className={`${select} block h-9 w-full`} value={builderType} onChange={(e) => touch(setBuilderType)(e.target.value)}>
              <option value="">None</option>
              {builderTypes.map((b) => (
                <option key={b.key} value={b.key}>
                  {b.label}
                </option>
              ))}
            </select>
          </label>
        </CardBody>
      </Card>

      <p className="text-sm text-muted">
        Every project starts with the Client Onboarding steps. These phases come after them, in this order. A task&apos;s day and length (business days after onboarding is complete) place it on the
        project&apos;s timeline; a task that waits for another can&apos;t be ticked until that one is done.
      </p>
      <ol className="space-y-3">
        {phases.map((p, i) => (
          <li key={i} className="rounded-xl border border-line p-3" data-testid={`phase-${i}`}>
            <div className="flex flex-wrap items-center gap-2">
              <Input aria-label="Phase name" value={p.name} onChange={(e) => setPhase(i, { name: e.target.value })} className="h-8 max-w-xs flex-1 font-medium" maxLength={120} />
              <label className="flex items-center gap-1 text-xs text-muted">
                Due
                <Input
                  aria-label={`Days for ${p.name}`}
                  type="number"
                  min={0}
                  max={365}
                  value={p.dueDays ?? ""}
                  onChange={(e) => setPhase(i, { dueDays: e.target.value === "" ? undefined : Math.max(0, Math.min(365, Math.trunc(Number(e.target.value)))) })}
                  className="h-8 w-16"
                  placeholder="–"
                />
                days after
                <select aria-label={`Due after for ${p.name}`} className={select} value={p.dueAfter ?? "onboarding"} onChange={(e) => setPhase(i, { dueAfter: e.target.value as "onboarding" | "approval" })}>
                  <option value="onboarding">onboarding</option>
                  <option value="approval">the client&apos;s approval</option>
                </select>
              </label>
              <span className="ml-auto flex items-center gap-1">
                <Button type="button" variant="ghost" size="sm" aria-label={`Move phase ${p.name} up`} disabled={i === 0} onClick={() => update(move(phases, i, -1))}>
                  <ArrowUp />
                </Button>
                <Button type="button" variant="ghost" size="sm" aria-label={`Move phase ${p.name} down`} disabled={i === phases.length - 1} onClick={() => update(move(phases, i, 1))}>
                  <ArrowDown />
                </Button>
                <Button type="button" variant="ghost" size="sm" aria-label={`Remove phase ${p.name}`} onClick={() => update(phases.filter((_, n) => n !== i))}>
                  <Trash2 />
                </Button>
              </span>
            </div>
            <ul className="mt-2 space-y-1.5 pl-4">
              {p.tasks.map((t, j) => (
                <li key={j} className="flex flex-wrap items-center gap-2">
                  <Input aria-label={`Task in ${p.name}`} value={t.name} onChange={(e) => setTask(i, j, { name: e.target.value })} className="h-8 min-w-48 flex-1" maxLength={300} />
                  <select aria-label={`Who does ${t.name}`} className={select} value={t.owner} onChange={(e) => setTask(i, j, { owner: e.target.value as "team" | "client" })}>
                    <option value="team">Team</option>
                    <option value="client">Client</option>
                  </select>
                  <label className="flex items-center gap-1 text-xs text-muted">
                    <input type="checkbox" checked={!!t.isApproval} onChange={(e) => setTask(i, j, { isApproval: e.target.checked || undefined })} /> Client approval
                  </label>
                  <label className="flex items-center gap-1 text-xs text-muted" title="Business days after onboarding is complete">
                    Day
                    <Input aria-label={`Start day for ${t.name}`} type="number" min={1} max={366} value={t.startDays === undefined ? "" : t.startDays + 1} onChange={(e) => setTask(i, j, { startDays: e.target.value === "" ? undefined : days(e.target.value, 1)! - 1 })} className="h-8 w-14" placeholder="–" />
                  </label>
                  <label className="flex items-center gap-1 text-xs text-muted">
                    <Input aria-label={`Days ${t.name} takes`} type="number" min={1} max={365} value={t.durationDays ?? ""} onChange={(e) => setTask(i, j, { durationDays: days(e.target.value, 1) })} className="h-8 w-14" placeholder="–" />
                    days
                  </label>
                  <select aria-label={`${t.name} waits for`} className={`${select} max-w-44`} value={t.dependsOn ?? ""} onChange={(e) => setTask(i, j, { dependsOn: e.target.value || undefined })}>
                    <option value="">Doesn&apos;t wait</option>
                    {[...new Set([...earlier(i, j), ...(t.dependsOn ? [t.dependsOn] : [])])].map((n) => (
                      <option key={n} value={n}>
                        After “{n.length > 40 ? `${n.slice(0, 40)}…` : n}”
                      </option>
                    ))}
                  </select>
                  <span className="flex items-center gap-1">
                    <Button type="button" variant="ghost" size="sm" aria-label={`Move ${t.name} up`} disabled={j === 0} onClick={() => setPhase(i, { tasks: move(p.tasks, j, -1) })}>
                      <ArrowUp />
                    </Button>
                    <Button type="button" variant="ghost" size="sm" aria-label={`Move ${t.name} down`} disabled={j === p.tasks.length - 1} onClick={() => setPhase(i, { tasks: move(p.tasks, j, 1) })}>
                      <ArrowDown />
                    </Button>
                    <Button type="button" variant="ghost" size="sm" aria-label={`Remove ${t.name}`} onClick={() => setPhase(i, { tasks: p.tasks.filter((_, n) => n !== j) })}>
                      <Trash2 />
                    </Button>
                  </span>
                </li>
              ))}
              <li>
                <Button type="button" variant="ghost" size="sm" onClick={() => setPhase(i, { tasks: [...p.tasks, { name: "New task", owner: "team" }] })}>
                  <Plus /> Add a task
                </Button>
              </li>
            </ul>
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="secondary" size="sm" onClick={() => update([...phases, { name: `New phase ${phases.length + 1}`, dueAfter: "onboarding", tasks: [] }])}>
          <Plus /> Add a phase
        </Button>
        <span className="ml-auto">
          <Button type="button" size="sm" disabled={pending || !dirty} onClick={save}>
            Save funnel type
          </Button>
        </span>
      </div>
      <p className="text-xs text-muted">Projects already launched keep their tasks. To rebuild one from this template, change its funnel type on the Project overview and tick “Also rebuild”.</p>
    </div>
  );
}
