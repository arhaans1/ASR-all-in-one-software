"use client";

import { SCORE_EVENTS, type ScoreEvent, type ScoreRef, type ScoreRule } from "@asr/core/lead-scoring-events";
import { Gauge, Pencil, Plus, Trash2 } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Badge, Button, Card, EmptyState, Input, Label, Select } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";
import { deleteScoreRuleAction, saveScoreRuleAction, setScoreRuleOnAction } from "./actions";

type Opt = { id: string; name: string };
type Refs = Record<Exclude<ScoreRef, null>, Opt[]>;

const REF_WORD: Record<Exclude<ScoreRef, null>, string> = { form: "Form", calendar: "Calendar", product: "Product", tag: "Tag", page: "Page", link: "Trigger link", webinar: "Webinar", course: "Course" };

/** The rules list and the add / edit dialog (docs/CONTACTS.md "Scoring rules"). */
export function ScoreRules({ subAccountId, canEdit, rules, other, refs }: { subAccountId: string; canEdit: boolean; rules: ScoreRule[]; other: Opt[]; refs: Refs }) {
  const [editing, setEditing] = useState<ScoreRule | "new" | null>(null);
  const [pending, start] = useTransition();
  const refName = (event: ScoreEvent, ref: string) => {
    const kind = SCORE_EVENTS[event].ref;
    if (!kind || !ref) return "";
    return kind === "tag" ? ref : (refs[kind].find((o) => o.id === ref)?.name ?? "a removed one");
  };
  const run = (fn: () => Promise<{ error?: string } | undefined>, ok: string) =>
    start(async () => {
      const r = await fn();
      if (r?.error) toast.error(r.error);
      else toast.success(ok);
    });

  return (
    <div className="space-y-4">
      {canEdit ? (
        <div className="flex justify-end">
          <Button onClick={() => setEditing("new")}>
            <Plus /> Add rule
          </Button>
        </div>
      ) : null}
      {rules.length === 0 ? (
        <EmptyState icon={Gauge} title="No scoring rules yet">
          Add a rule like “Submits a form: +10” or “Unsubscribes from email: −20”. Contacts&apos; lead scores then change as they act, and the “Lead score reached” trigger can take it from there.
        </EmptyState>
      ) : (
        <Card className="divide-y divide-line" data-score-rules>
          {rules.map((r) => {
            const name = refName(r.event, r.ref);
            return (
              <div key={r.id} className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm" data-score-rule={r.id}>
                <Badge tone={r.points > 0 ? "success" : "danger"} className="min-w-12 justify-center tabular-nums">
                  {r.points > 0 ? "+" : "−"}
                  {Math.abs(r.points)}
                </Badge>
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-ink">{SCORE_EVENTS[r.event].label}</p>
                  <p className="text-xs text-muted">{SCORE_EVENTS[r.event].ref ? (name ? `${REF_WORD[SCORE_EVENTS[r.event].ref!]}: ${name}` : `Any ${REF_WORD[SCORE_EVENTS[r.event].ref!].toLowerCase()}`) : "Every time"}</p>
                </div>
                <Badge tone={r.status === "active" ? "brand" : "neutral"}>{r.status === "active" ? "On" : "Off"}</Badge>
                <Link href={`/s/${subAccountId}/automations/${r.id}`} className="text-xs font-medium text-brand hover:underline">
                  Automation
                </Link>
                {canEdit ? (
                  <>
                    <Button variant="ghost" size="sm" disabled={pending} onClick={() => run(() => setScoreRuleOnAction(subAccountId, r.id, r.status !== "active"), r.status === "active" ? "Rule turned off." : "Rule turned on.")}>
                      {r.status === "active" ? "Turn off" : "Turn on"}
                    </Button>
                    <Button variant="ghost" size="sm" aria-label={`Edit ${SCORE_EVENTS[r.event].label}`} onClick={() => setEditing(r)}>
                      <Pencil />
                    </Button>
                    <Button variant="ghost" size="sm" disabled={pending} aria-label={`Delete ${SCORE_EVENTS[r.event].label}`} onClick={() => run(() => deleteScoreRuleAction(subAccountId, r.id), "Rule deleted.")}>
                      <Trash2 />
                    </Button>
                  </>
                ) : null}
              </div>
            );
          })}
        </Card>
      )}
      {other.length ? (
        <p className="text-sm text-muted">
          Changed in the automation builder (no longer a simple rule):{" "}
          {other.map((o, i) => (
            <span key={o.id}>
              {i ? ", " : ""}
              <Link href={`/s/${subAccountId}/automations/${o.id}`} className="font-medium text-brand hover:underline">
                {o.name}
              </Link>
            </span>
          ))}
          .
        </p>
      ) : null}
      {editing ? <RuleDialog key={editing === "new" ? "new" : editing.id} subAccountId={subAccountId} rule={editing === "new" ? null : editing} refs={refs} onClose={() => setEditing(null)} /> : null}
    </div>
  );
}

function RuleDialog({ subAccountId, rule, refs, onClose }: { subAccountId: string; rule: ScoreRule | null; refs: Refs; onClose: () => void }) {
  const [event, setEvent] = useState<ScoreEvent>(rule?.event ?? "form_submitted");
  const [ref, setRef] = useState(rule?.ref ?? "");
  const [points, setPoints] = useState(String(rule?.points ?? 10));
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const kind = SCORE_EVENTS[event].ref;
  const choices = kind ? refs[kind] : [];
  const save = () =>
    start(async () => {
      const refLabel = kind && kind !== "tag" ? (choices.find((c) => c.id === ref)?.name ?? "") : "";
      const r = await saveScoreRuleAction(subAccountId, rule?.id ?? null, { event, ref, refLabel, points: Number(points) });
      if (r?.error) return setError(r.error);
      toast.success(rule ? "Rule saved." : "Rule added and turned on.");
      onClose();
    });
  return (
    <Dialog open onOpenChange={(o) => (o ? null : onClose())} title={rule ? "Edit scoring rule" : "Add scoring rule"} description="The rule is saved as an automation in the “Lead scoring” folder and turned on.">
      <div className="space-y-4 text-sm">
        <div>
          <Label htmlFor="rule-event">When a contact</Label>
          <Select
            id="rule-event"
            value={event}
            onChange={(e) => {
              setEvent(e.target.value as ScoreEvent);
              setRef("");
            }}
          >
            {(Object.keys(SCORE_EVENTS) as ScoreEvent[]).map((k) => (
              <option key={k} value={k}>
                {SCORE_EVENTS[k].label}
              </option>
            ))}
          </Select>
        </div>
        {kind === "tag" ? (
          <div>
            <Label htmlFor="rule-ref">Tag</Label>
            <Input id="rule-ref" list="rule-tags" value={ref} onChange={(e) => setRef(e.target.value)} placeholder="e.g. hot-lead" />
            <datalist id="rule-tags">
              {choices.map((c) => (
                <option key={c.id} value={c.id} />
              ))}
            </datalist>
          </div>
        ) : kind ? (
          <div>
            <Label htmlFor="rule-ref">{REF_WORD[kind]}</Label>
            <Select id="rule-ref" value={ref} onChange={(e) => setRef(e.target.value)}>
              <option value="">Any {REF_WORD[kind].toLowerCase()}</option>
              {choices.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
              {ref && !choices.some((c) => c.id === ref) ? <option value={ref}>A removed one</option> : null}
            </Select>
          </div>
        ) : null}
        <div>
          <Label htmlFor="rule-points">Points</Label>
          <Input id="rule-points" type="number" inputMode="numeric" step={1} min={-1000} max={1000} value={points} onChange={(e) => setPoints(e.target.value)} />
          <p className="mt-1 text-xs text-muted">A minus number takes points away, e.g. −20 for an unsubscribe.</p>
        </div>
        {error ? (
          <p role="alert" className="rounded-lg bg-danger/10 p-3 text-danger">
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} disabled={pending}>
            {rule ? "Save rule" : "Add rule"}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
