"use client";

import { GOAL_METRICS, GOAL_PERIODS, goalMetric, type GoalFilterKey, type GoalMetric, type GoalPeriod } from "@asr/core/goal-metrics";
import { Archive, MoreHorizontal, Pencil, Plus, RotateCcw, Target, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent } from "react";
import { toast } from "sonner";
import { Badge, Button, Card, CardBody, CardHeader, formatMoney, Input, Label, Select } from "@/components/ui";
import { Dialog, DropdownItem, DropdownMenu } from "@/components/ui/overlay";
import { archiveGoalAction, deleteGoalAction, saveGoalAction } from "./goal-actions";

export type GoalRow = {
  id: string;
  name: string;
  metric: GoalMetric;
  metricLabel: string;
  money: boolean;
  currency: string;
  target: number;
  period: GoalPeriod;
  startsOn: string | null;
  endsOn: string | null;
  filter: Partial<Record<GoalFilterKey, string>>;
  status: "active" | "archived";
  progress: { value: number; percent: number; from: string; to: string; elapsed: number; state: "done" | "on_track" | "behind" | "not_started" | "ended" };
};
type Options = Record<GoalFilterKey, { id: string; name: string }[]>;

const STATE = {
  done: { label: "Reached", tone: "success" },
  on_track: { label: "On track", tone: "brand" },
  behind: { label: "Behind", tone: "warning" },
  not_started: { label: "Not started", tone: "neutral" },
  ended: { label: "Ended", tone: "neutral" },
} as const;
const FILTER_LABEL: Record<GoalFilterKey, string> = { productId: "product", calendarId: "calendar", pipelineId: "pipeline", formId: "form", webinarId: "webinar" };
const dateFmt = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
const shortDate = (d: string) => dateFmt.format(new Date(`${d}T00:00:00Z`));

function amount(g: Pick<GoalRow, "money" | "currency">, v: number) {
  return g.money ? formatMoney(v, g.currency) : v.toLocaleString("en-IN");
}

/** Goals at the top of Reporting: progress for everyone with Reporting; admins add, change and archive them. */
export function GoalsCard({ subAccountId, goals, canEdit, options }: { subAccountId: string; goals: GoalRow[]; canEdit: boolean; options: Options | null }) {
  const [editing, setEditing] = useState<GoalRow | "new" | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const router = useRouter();
  const [, start] = useTransition();
  const active = goals.filter((g) => g.status === "active");
  const archived = goals.filter((g) => g.status === "archived");
  const shown = showArchived ? goals : active;

  const run = (fn: () => Promise<{ ok?: boolean; error?: string }>, done: string) =>
    start(async () => {
      const r = await fn();
      if (!r.ok) return void toast.error(r.error ?? "Something went wrong.");
      toast.success(done);
      router.refresh();
    });

  if (!goals.length && !canEdit) return null;
  return (
    <Card className="mb-6">
      <CardHeader
        title="Goals"
        description={active.length ? "Progress this period, in the account's time zone." : "Set a target for leads, bookings, sales or revenue and see how you're doing."}
        actions={
          canEdit ? (
            <Button size="sm" onClick={() => setEditing("new")}>
              <Plus /> Add goal
            </Button>
          ) : null
        }
      />
      <CardBody>
        {shown.length ? (
          <ul className="grid gap-4 md:grid-cols-2" aria-label="Goals">
            {shown.map((g) => {
              const st = STATE[g.progress.state];
              const pct = Math.min(100, g.progress.percent);
              const filterKey = goalMetric(g.metric)?.filter as GoalFilterKey | null;
              const filterName = filterKey && g.filter[filterKey] ? options?.[filterKey].find((o) => o.id === g.filter[filterKey])?.name : null;
              return (
                <li key={g.id} className="rounded-xl border border-line p-4" aria-label={g.name}>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate font-medium text-ink">{g.name}</p>
                      <p className="text-xs text-muted">
                        {g.metricLabel}
                        {filterName ? ` · ${filterName}` : ""} · {shortDate(g.progress.from)} – {shortDate(g.progress.to)}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {g.status === "archived" ? <Badge>Archived</Badge> : <Badge tone={st.tone}>{st.label}</Badge>}
                      {canEdit ? (
                        <DropdownMenu
                          trigger={
                            <button type="button" className="rounded-md p-1 text-muted hover:bg-surface-muted hover:text-ink" aria-label={`Goal options: ${g.name}`}>
                              <MoreHorizontal className="size-4" />
                            </button>
                          }
                        >
                          <DropdownItem onSelect={() => setEditing(g)}>
                            <Pencil /> Edit
                          </DropdownItem>
                          <DropdownItem onSelect={() => run(() => archiveGoalAction(subAccountId, g.id, g.status === "active"), g.status === "active" ? "Goal archived." : "Goal restored.")}>
                            {g.status === "active" ? <Archive /> : <RotateCcw />} {g.status === "active" ? "Archive" : "Restore"}
                          </DropdownItem>
                          <DropdownItem
                            danger
                            onSelect={() => {
                              if (confirm(`Delete the goal "${g.name}"? This can't be undone.`)) run(() => deleteGoalAction(subAccountId, g.id), "Goal deleted.");
                            }}
                          >
                            <Trash2 /> Delete
                          </DropdownItem>
                        </DropdownMenu>
                      ) : null}
                    </div>
                  </div>
                  <p className="mt-3 text-sm text-ink">
                    <span className="text-lg font-semibold">{amount(g, g.progress.value)}</span> <span className="text-muted">of {amount(g, g.target)}</span>
                  </p>
                  <div
                    className="mt-2 h-2 overflow-hidden rounded-full bg-surface-muted"
                    role="progressbar"
                    aria-label={`${g.name} progress`}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(pct)}
                    aria-valuetext={`${g.progress.percent}%`}
                  >
                    <div className={g.progress.state === "behind" ? "h-full bg-warning" : "h-full bg-brand"} style={{ width: `${pct}%` }} />
                  </div>
                  <p className="mt-1 text-xs text-muted">{g.progress.percent}% reached</p>
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="flex flex-col items-center gap-2 py-6 text-center text-sm text-muted">
            <Target className="size-6" />
            {canEdit ? "No goals yet. Add one, e.g. ₹5,00,000 revenue this month." : "No goals yet."}
          </div>
        )}
        {archived.length ? (
          <button type="button" className="mt-4 text-xs text-muted underline hover:text-ink" onClick={() => setShowArchived((v) => !v)}>
            {showArchived ? "Hide archived goals" : `Show archived goals (${archived.length})`}
          </button>
        ) : null}
      </CardBody>
      {editing && options ? (
        <GoalDialog
          key={editing === "new" ? "new" : editing.id}
          goal={editing === "new" ? null : editing}
          options={options}
          onClose={() => setEditing(null)}
          onSave={async (input) => {
            const r = await saveGoalAction(subAccountId, editing === "new" ? null : editing.id, input);
            if (!r.ok) return r.error;
            toast.success(editing === "new" ? "Goal added." : "Goal saved.");
            setEditing(null);
            router.refresh();
            return null;
          }}
        />
      ) : null}
    </Card>
  );
}

function GoalDialog({
  goal,
  options,
  onClose,
  onSave,
}: {
  goal: GoalRow | null;
  options: Options;
  onClose: () => void;
  onSave: (input: Parameters<typeof saveGoalAction>[2]) => Promise<string | null>;
}) {
  const [metric, setMetric] = useState<GoalMetric>(goal?.metric ?? "revenue");
  const [period, setPeriod] = useState<GoalPeriod>(goal?.period ?? "month");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const m = goalMetric(metric)!;
  const filterKey = m.filter as GoalFilterKey | null;

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const text = (k: string) => String(fd.get(k) ?? "").trim();
    setBusy(true);
    setError(null);
    const err = await onSave({
      name: text("name"),
      metric,
      target: text("target").replace(/,/g, "") as unknown as number,
      currency: (text("currency") || "INR") as "INR",
      period,
      startsOn: period === "custom" ? text("startsOn") || null : null,
      endsOn: period === "custom" ? text("endsOn") || null : null,
      filter: filterKey && text("filter") ? { [filterKey]: text("filter") } : {},
    });
    setBusy(false);
    if (err) setError(err);
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={goal ? "Edit goal" : "Add goal"} description="Progress is counted from this account's own data.">
      <form onSubmit={submit} className="grid gap-4">
        <div>
          <Label htmlFor="goal-name">Name</Label>
          <Input id="goal-name" name="name" required maxLength={120} defaultValue={goal?.name ?? ""} placeholder="Monthly revenue" />
        </div>
        <div>
          <Label htmlFor="goal-metric">What to measure</Label>
          <Select id="goal-metric" value={metric} onChange={(e) => setMetric(e.target.value as GoalMetric)}>
            {GOAL_METRICS.map((x) => (
              <option key={x.key} value={x.key}>
                {x.label}
              </option>
            ))}
          </Select>
        </div>
        <div className="grid grid-cols-[1fr_auto] gap-3">
          <div>
            <Label htmlFor="goal-target">{m.money ? "Target amount" : `Target (${m.unit})`}</Label>
            <Input id="goal-target" name="target" required inputMode="decimal" defaultValue={goal && goal.metric === metric ? String(goal.target) : ""} placeholder={m.money ? "500000" : "40"} />
          </div>
          {m.money ? (
            <div>
              <Label htmlFor="goal-currency">Currency</Label>
              <Select id="goal-currency" name="currency" defaultValue={goal?.currency ?? "INR"}>
                {["INR", "USD", "EUR", "GBP", "AED", "SGD", "AUD"].map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </Select>
            </div>
          ) : null}
        </div>
        <div>
          <Label htmlFor="goal-period">Period</Label>
          <Select id="goal-period" value={period} onChange={(e) => setPeriod(e.target.value as GoalPeriod)}>
            {Object.entries(GOAL_PERIODS).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </Select>
          {period !== "custom" ? <p className="mt-1 text-xs text-muted">Starts again each {period}.</p> : null}
        </div>
        {period === "custom" ? (
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label htmlFor="goal-from">From</Label>
              <Input id="goal-from" name="startsOn" type="date" required defaultValue={goal?.startsOn ?? ""} />
            </div>
            <div>
              <Label htmlFor="goal-to">To</Label>
              <Input id="goal-to" name="endsOn" type="date" required defaultValue={goal?.endsOn ?? ""} />
            </div>
          </div>
        ) : null}
        {filterKey ? (
          <div>
            <Label htmlFor="goal-filter" hint="optional">
              Only count one {FILTER_LABEL[filterKey]}
            </Label>
            <Select id="goal-filter" name="filter" defaultValue={goal?.filter[filterKey] ?? ""}>
              <option value="">All</option>
              {options[filterKey].map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </Select>
          </div>
        ) : null}
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy}>
            {goal ? "Save goal" : "Add goal"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
