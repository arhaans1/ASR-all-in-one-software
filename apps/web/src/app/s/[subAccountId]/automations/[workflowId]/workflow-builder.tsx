"use client";

import { LEVEL_POINTS } from "@asr/core/community-levels";
import { BRANCH_CONDITIONS, BRANCH_FIELDS, CHANGE_FIELDS, CONVERSATION_ACTIONS, type ConversationAction, DATE_FORMATS, EMAIL_SOURCES, FORMATTER_ACTIONS, type FormatterAction, UPDATABLE_FIELDS, describeStep, elseIfTest, emailEventSource, emailSteps, MAX_ELSE_IF, type ElseIfBranch, type EmailSource, EXIT_GOALS, isAppointmentTrigger, isCourseTrigger, isProductTrigger, isSocialTrigger, isWebinarTrigger, newSimpleStep, newStep, programPositions, STEP_TYPES, STOP_CONDITIONS, TRIGGER_TYPES, triggerRefs, withTriggerRefs, type BranchCondition, type ExitGoal, type SimpleStep, type StepType, type TriggerType, type WorkflowStep, type WorkflowTrigger, WAIT_UNTIL, type SendWindow, notifyRecipients, type NotifyRecipient } from "@asr/core/workflow-schema";
import { ArrowDown, ArrowUp, Check, ChevronRight, Loader2, Plus, Trash2, Zap } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { LibraryLinkPicker } from "@/components/library-link-picker";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, Button, Card, CardBody, CardHeader, Input, Label, Select, Textarea } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { Dialog } from "@/components/ui/overlay";
import { ACTION_GROUPS, actionMeta, TONE, TRIGGER_GROUPS, triggerMeta } from "./step-catalog";
import { CatalogPicker, splitLabel } from "./step-picker";
import type { TemplateChoice } from "@asr/core";
import { TemplatePicker } from "@/components/whatsapp/template-picker";
import { EmailDesigner } from "@/components/email-designer";
import { automationMergeFields, InsertFieldMenu, notifyTeamMergeFields, rememberTextField, type MergeFieldGroup } from "@/components/insert-field";
import { SearchPicker, type PickerOption } from "@/components/search-picker";
import { emptyEmailDesign, renderEmailText, type EmailDesign } from "@asr/core/email-design";
import { InboundWebhookPanel } from "./inbound-webhook";
import { WEEKDAYS } from "@asr/core/availability";
import { fixedWaitDay } from "@asr/core/wait-day";
import { MetaEventEditor, type DatasetOpt, type FunnelDataset } from "./meta-event-step";
import { NotifyWhatsApp, type TeamPhoneState, type WaLine } from "./notify-whatsapp";
import { TeamPhone } from "@/components/team-phone";
import { CustomWebhookEditor } from "./custom-webhook-step";
import { ACTIVITY_TIME, finishedWaits, localizeUntil } from "@/lib/workflow-activity";
import { fromLocalInput, toLocalInput, zoneTime } from "@/lib/zone-time";
import { cancelEnrollmentAction, duplicateWorkflowAction, saveWorkflowAction, setWorkflowStatusAction } from "../actions";
import { DeleteWorkflowsDialog } from "../delete-workflows-dialog";
import { DuplicateButton } from "@/components/duplicate-button";
import { TestRun } from "./test-run";
import { VersionHistory } from "./version-history";

type Opt = { id: string; name: string };
/** A contact custom field an "Update contact field" step can set (read-only ones are left out). */
type ContactFieldOpt = Opt & { type: string; options: string[] };

const FIELD_PLACEHOLDERS: Record<string, string> = { number: "e.g. 10", monetary: "e.g. 4999", date: "30/11/2026 or {{right_now.date}}", time: "14:30", datetime: "30/11/2026 14:30", multi_select: "Choice one, choice two", list: "First; second", url: "https://…", email: "name@example.com", phone: "+91 98765 43210" };
type Options = { subAccountId: string; templates: TemplateChoice[]; links: Opt[]; dateFields: Opt[]; customValues: Opt[]; broadcasts: Opt[]; emailTemplates: Opt[]; workflowEmails: (Opt & { emails: { stepId: string; label: string }[] })[]; forms: Opt[]; calendars: Opt[]; products: Opt[]; courses: Opt[]; communities: Opt[]; webinars: Opt[]; pages: Opt[]; objects: (Opt & { primaryLabel: string; fields: Opt[] })[]; workflows: Opt[]; whatsapp: ("qr" | "api")[]; qrNumbers: Opt[]; pipelines: (Opt & { stages: Opt[] })[]; people: Opt[]; contactFields: ContactFieldOpt[]; datasets: DatasetOpt[]; funnel: FunnelDataset; agencyId: string; teamPhones: Record<string, TeamPhoneState>; waLines: WaLine[]; socialAccounts: (Opt & { platform: "facebook" | "instagram" })[]; socialPosts: { id: string; accountId: string; postedAt: string | null; label: string }[]; leadForms: (Opt & { accountId: string })[]; leadsOn: boolean };
type Progress = {
  perStep: Record<number, number>;
  totals: Record<string, number>;
  recent: { id: string; kind: string; detail: string | null; createdAt: string; contactId: string; contactName: string; enrollmentId: string }[];
};
const newId = () => Math.random().toString(16).slice(2, 10);

/** Which list a step lives in: the top level, or one branch of an If / else ("yes", "no" or an "else if" branch's id). */
type ListKey = { parent: null } | { parent: string; branch: string };
function editList(steps: WorkflowStep[], key: ListKey, f: (list: WorkflowStep[]) => WorkflowStep[]): WorkflowStep[] {
  if (key.parent === null) return f(steps);
  const { parent, branch } = key;
  return steps.map((s) => {
    if (s.type !== "if_else" || s.id !== parent) return s;
    if (branch === "yes" || branch === "no") return { ...s, [branch]: f(s[branch]) as SimpleStep[] };
    return { ...s, branches: (s.branches ?? []).map((b) => (b.id === branch ? { ...b, steps: f(b.steps) as SimpleStep[] } : b)) };
  });
}
function updateDeep(steps: WorkflowStep[], id: string, patch: Partial<WorkflowStep>): WorkflowStep[] {
  return steps.map((s) => {
    if (s.id === id) return { ...s, ...patch } as WorkflowStep;
    if (s.type === "if_else")
      return {
        ...s,
        yes: updateDeep(s.yes, id, patch) as SimpleStep[],
        branches: s.branches?.map((b) => ({ ...b, steps: updateDeep(b.steps, id, patch) as SimpleStep[] })),
        no: updateDeep(s.no, id, patch) as SimpleStep[],
      };
    return s;
  });
}
/** Changes an "else if" branch itself (its condition), or removes it (patch null). */
function editBranch(steps: WorkflowStep[], parent: string, branchId: string, patch: Partial<ElseIfBranch> | null): WorkflowStep[] {
  return steps.map((s) =>
    s.type === "if_else" && s.id === parent
      ? { ...s, branches: (s.branches ?? []).flatMap((b) => (b.id !== branchId ? [b] : patch ? [{ ...b, ...patch }] : [])) }
      : s,
  );
}
const KIND_TONE: Record<string, "success" | "warning" | "danger" | "neutral" | "brand"> = { goal: "success", stopped: "neutral", completed: "success", failed: "danger", send_failed: "warning", skipped: "warning", waiting: "brand", cancelled: "neutral" };

/** Switching an If / else condition: the field / value boxes mean different things per condition, so reset them. */
const ID_CONDITIONS: BranchCondition[] = ["dnd_on", "in_stage", "has_course", "has_community", "deal_status", "opened_email", "clicked_email"];
function conditionPatch(s: { condition: BranchCondition; field: string; value: string }, condition: BranchCondition) {
  const patch: { condition: BranchCondition; field?: string; value?: string } = { condition };
  if (condition === "dnd_on") patch.field = "whatsapp";
  else if (ID_CONDITIONS.includes(condition) || ID_CONDITIONS.includes(s.condition)) patch.field = "";
  if (condition === "random" && !/^\d{1,2}$/.test(s.value)) patch.value = "50";
  if (condition === "deal_status") patch.value = "won";
  else if (s.condition === "deal_status") patch.value = "";
  return patch;
}

export function WorkflowBuilder({ subAccountId, workflow, canEdit, canDelete, progress, options, timeZone }: { subAccountId: string; timeZone: string; workflow: { id: string; name: string; status: string; trigger: WorkflowTrigger; steps: WorkflowStep[]; exitOn: ExitGoal[]; allowReentry?: boolean; sendWindow?: SendWindow | null }; canEdit: boolean; /** "Delete automations" (automations.delete). */ canDelete: boolean; progress: Progress; options: Options }) {
  const router = useRouter();
  const [name, setName] = useState(workflow.name);
  const [trigger, setTrigger] = useState<WorkflowTrigger>(workflow.trigger);
  const [steps, setSteps] = useState<WorkflowStep[]>(workflow.steps);
  const [exitOn, setExitOn] = useState<ExitGoal[]>(workflow.exitOn);
  const [allowReentry, setAllowReentry] = useState(workflow.allowReentry ?? true);
  const [sendWindow, setSendWindow] = useState<SendWindow | null>(workflow.sendWindow ?? null);
  const [status, setStatus] = useState(workflow.status);
  const [dirty, setDirty] = useState(false);
  const [savedTick, setSavedTick] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  /** The list the "Add an action" pane adds to (and where: null = at the end). */
  const [adding, setAdding] = useState<{ key: ListKey; at: number | null } | null>(null);
  const [pickTrigger, setPickTrigger] = useState(false);
  const [pending, start] = useTransition();
  const touch = () => setDirty(true);
  const update = (id: string, patch: Partial<WorkflowStep>) => {
    setSteps((s) => updateDeep(s, id, patch));
    touch();
  };
  const move = (key: ListKey, i: number, d: -1 | 1) => {
    setSteps((all) =>
      editList(all, key, (list) => {
        const next = [...list];
        const [x] = next.splice(i, 1);
        next.splice(i + d, 0, x!);
        return next;
      }),
    );
    touch();
  };
  const remove = (key: ListKey, id: string) => {
    setSteps((all) => editList(all, key, (list) => list.filter((x) => x.id !== id)));
    touch();
  };
  const branchChange = (parent: string, branchId: string, patch: Partial<ElseIfBranch> | null) => {
    setSteps((all) => editBranch(all, parent, branchId, patch));
    touch();
  };
  const addBranch = (parent: string) => {
    const b: ElseIfBranch = { id: newId(), condition: "has_tag", tag: "", field: "", value: "", steps: [] };
    setSteps((all) => all.map((s) => (s.type === "if_else" && s.id === parent ? { ...s, branches: [...(s.branches ?? []), b] } : s)));
    setOpen(b.id);
    touch();
  };
  const add = (key: ListKey, type: StepType, at: number | null = null) => {
    let st = key.parent === null ? newStep(type, newId()) : newSimpleStep(type as Exclude<StepType, "if_else">, newId());
    if (st.type === "send_whatsapp" && options.whatsapp.includes("api") && !options.whatsapp.includes("qr")) st = { ...st, channel: "api" };
    // "On the day of" an event: at a time on the account's clock unless changed.
    if (st.type === "wait_event") st = { ...st, timezone: timeZone };
    setSteps((all) => editList(all, key, (list) => (at === null ? [...list, st] : [...list.slice(0, at), st, ...list.slice(at)])));
    setOpen(st.id);
    touch();
  };
  // Who is waiting after each Wait step (positions in the saved workflow's program).
  const positions = programPositions(workflow.steps);
  const waitsOver = finishedWaits(progress.recent);
  const waitingAfter = (id: string) => {
    const pos = positions.get(id);
    return pos === undefined ? 0 : (progress.perStep[pos + 1] ?? 0);
  };

  // Shown on the step's card even when it's closed, so a missing setting isn't found only at "Turn on".
  const stepWarning = (s: WorkflowStep) => {
    if (s.type !== "meta_event" || s.datasetId) return null;
    const funnelDs = options.funnel?.datasetId && options.datasets.some((d) => d.id === options.funnel!.datasetId);
    if (funnelDs) return null;
    return options.funnel ? `Needs a Meta dataset: the funnel “${options.funnel.funnelName}” has none.` : "Needs a Meta dataset: choose one in this step.";
  };
  const renderList = (key: ListKey, list: WorkflowStep[], prefix: string, addSuffix = ""): React.ReactNode => (
    <>
      {list.map((s, i) => (
        <div key={s.id}>
        {i > 0 ? <Connector onInsert={canEdit ? () => setAdding({ key, at: i }) : undefined} label={`Insert a step before step ${prefix}${i + 1}`} /> : null}
        <Card className={cn("transition-shadow hover:shadow-sm", open === s.id && "ring-2 ring-brand/40", s.type === "if_else" && "border-brand/30")}>
          <div className="flex items-center gap-3 px-4 py-3">
            <StepIcon type={s.type} />
            <button type="button" onClick={() => setOpen(open === s.id ? null : s.id)} className="min-w-0 flex-1 text-left" aria-expanded={open === s.id}>
              <p className="truncate text-sm font-medium text-ink">{describeStep(s)}</p>
              <p className="truncate text-xs text-muted">
                <span className="font-medium tabular-nums">Step {prefix}{i + 1}</span> · {splitLabel(STEP_TYPES[s.type])[0]}
                {s.type === "wait" && waitingAfter(s.id) ? ` · ${waitingAfter(s.id)} waiting here` : ""}
              </p>
              {stepWarning(s) ? <p className="mt-0.5 text-xs font-medium text-danger">{stepWarning(s)}</p> : null}
            </button>
            {canEdit ? (
              <>
                <IconBtn label={`Move step ${prefix}${i + 1} up`} disabled={i === 0} onClick={() => move(key, i, -1)}><ArrowUp /></IconBtn>
                <IconBtn label={`Move step ${prefix}${i + 1} down`} disabled={i === list.length - 1} onClick={() => move(key, i, 1)}><ArrowDown /></IconBtn>
                <IconBtn label={`Remove step ${prefix}${i + 1}`} onClick={() => remove(key, s.id)}><Trash2 /></IconBtn>
              </>
            ) : null}
          </div>
          {open === s.id ? <StepEditor step={s} options={options} triggerType={trigger.type} disabled={!canEdit} timeZone={timeZone} targets={steps.map((t, k) => ({ id: t.id, label: `${k + 1}. ${describeStep(t)}` }))} emails={emailSteps(steps)} onChange={(p) => update(s.id, p)} /> : null}
          {s.type === "if_else" ? (
            <div className="grid gap-3 border-t border-line p-3 md:grid-cols-2">
              <div className="space-y-2 rounded-xl bg-surface-muted/60 p-2">
                <p className="px-1 text-xs font-semibold tracking-wide text-muted uppercase">Yes</p>
                <div>{renderList({ parent: s.id, branch: "yes" }, s.yes, "Y", " (yes)")}</div>
                {s.yes.length === 0 ? <p className="px-1 text-xs text-muted">Nothing: carry on below.</p> : null}
              </div>
              {(s.branches ?? []).map((b, k) => (
                <div key={b.id} className="space-y-2 rounded-xl bg-surface-muted/60 p-2" data-else-if={k + 1}>
                  <div className="flex items-center gap-1 px-1">
                    <button type="button" onClick={() => setOpen(open === b.id ? null : b.id)} className="min-w-0 flex-1 text-left">
                      <p className="text-xs font-semibold tracking-wide text-muted uppercase">Else if {k + 1}</p>
                      <p className="truncate text-sm font-medium text-ink">{describeStep(elseIfTest(s, b))}</p>
                    </button>
                    {canEdit ? <IconBtn label={`Remove else if ${k + 1}`} onClick={() => branchChange(s.id, b.id, null)}><Trash2 /></IconBtn> : null}
                  </div>
                  {open === b.id ? (
                    <div className="overflow-hidden rounded-lg border border-line bg-surface">
                      <StepEditor step={elseIfTest(s, b)} options={options} triggerType={trigger.type} disabled={!canEdit} timeZone={timeZone} targets={[]} emails={emailSteps(steps)} onChange={(p) => branchChange(s.id, b.id, p as Partial<ElseIfBranch>)} />
                    </div>
                  ) : null}
                  <div>{renderList({ parent: s.id, branch: b.id }, b.steps, `E${k + 1}.`, ` (else if ${k + 1})`)}</div>
                  {b.steps.length === 0 ? <p className="px-1 text-xs text-muted">Nothing: carry on below.</p> : null}
                </div>
              ))}
              <div className="space-y-2 rounded-xl bg-surface-muted/60 p-2">
                <p className="px-1 text-xs font-semibold tracking-wide text-muted uppercase">{s.branches?.length ? "No (none matched)" : "No"}</p>
                <div>{renderList({ parent: s.id, branch: "no" }, s.no, "N", " (no)")}</div>
                {s.no.length === 0 ? <p className="px-1 text-xs text-muted">Nothing: carry on below.</p> : null}
              </div>
              {canEdit && (s.branches?.length ?? 0) < MAX_ELSE_IF ? (
                <div className="md:col-span-2">
                  <Button variant="ghost" size="sm" onClick={() => addBranch(s.id)}><Plus /> Add else if</Button>
                </div>
              ) : null}
            </div>
          ) : null}
        </Card>
        </div>
      ))}
      {canEdit ? (
        <>
          {list.length > 0 ? <Connector /> : null}
          <Button variant="secondary" size={key.parent === null ? "md" : "sm"} className="w-full border-dashed" onClick={() => setAdding({ key, at: null })}>
            <Plus /> Add step{addSuffix}
          </Button>
        </>
      ) : null}
    </>
  );
  const save = () =>
    start(async () => {
      const res = await saveWorkflowAction(subAccountId, workflow.id, { name, trigger, steps, exitOn, allowReentry, sendWindow });
      if (!res.ok) return void toast.error(res.error);
      setDirty(false);
      setSavedTick((n) => n + 1);
      if (res.data.warning) toast.warning(`Workflow saved, but it can't be turned on yet. ${res.data.warning}`, { duration: 12_000 });
      else toast.success("Workflow saved.");
    });
  /** Saves unsaved changes before a test run; false (with an error shown) when the save fails. */
  const saveFirst = async () => {
    const res = await saveWorkflowAction(subAccountId, workflow.id, { name, trigger, steps, exitOn, allowReentry, sendWindow });
    if (!res.ok) {
      toast.error(res.error);
      return false;
    }
    setDirty(false);
    setSavedTick((n) => n + 1);
    return true;
  };
  const toggle = () =>
    start(async () => {
      if (dirty) {
        const saved = await saveWorkflowAction(subAccountId, workflow.id, { name, trigger, steps, exitOn, allowReentry, sendWindow });
        if (!saved.ok) return void toast.error(saved.error);
        setDirty(false);
        setSavedTick((n) => n + 1);
      }
      const next = status === "active" ? "paused" : "active";
      const res = await setWorkflowStatusAction(subAccountId, workflow.id, next);
      if (!res.ok) return void toast.error(res.error);
      setStatus(next);
      toast.success(next === "active" ? "Workflow is on. New events will enroll contacts." : "Paused. Contacts already in it wait until you turn it back on.");
    });

  const setTriggerType = (type: TriggerType) => {
    setTrigger(
      type === "form_submitted" || type === "form_started" || type === "form_ai_approved" || type === "form_ai_rejected"
        ? { type, formId: null }
        : isAppointmentTrigger(type)
          ? { type, calendarId: null }
          : type === "module_completed"
            ? { type, courseId: null, moduleNumber: null }
          : type === "quiz_submitted"
            ? { type, courseId: null, result: null }
          : type === "assignment_reviewed"
            ? { type, courseId: null, result: null }
          : type === "member_inactive"
            ? { type, courseId: null, days: 7 }
          : type === "lesson_watched"
            ? { type, courseId: null, percent: 50 }
          : type === "level_reached"
            ? { type, level: 2 }
          : isCourseTrigger(type)
            ? { type, courseId: null }
          : type === "community_access_granted" || type === "community_access_removed"
            ? { type, communityId: null }
          : type === "checkout_abandoned"
            ? { type, productId: null, minutes: 60 }
          : type === "invoice_overdue"
            ? { type, days: 1 }
          : isProductTrigger(type)
            ? { type, productId: null }
            : type === "tag_added" || type === "tag_removed"
              ? { type, tag: "" }
              : type === "opportunity_stage_changed"
                ? { type, pipelineId: null, stageId: null }
              : type === "opportunity_status_changed"
                ? { type, pipelineId: null, status: "won" }
              : type === "opportunity_stale"
                ? { type, pipelineId: null, stageId: null, days: 7 }
              : type === "review_rated"
                ? { type, minRating: 1, maxRating: 3 }
              : type === "customer_replied"
                ? { type, channel: null, keywords: [], match: "contains" }
              : type === "email_event"
                ? { type, event: "clicked", source: "any", broadcastId: null }
              : type === "document_status_changed"
                ? { type, kind: "invoice", status: "paid" }
              : type === "task_completed" || type === "task_added"
                ? { type, assignedUserId: null }
              : type === "task_due"
                ? { type, assignedUserId: null, minutesBefore: 0 }
              : type === "dnd_changed"
                ? { type, channel: null, to: "on" }
              : type === "note_added"
                ? { type, keyword: null }
              : type === "object_record"
                ? { type, objectId: options.objects.length === 1 ? options.objects[0]!.id : null, event: "added", field: null }
              : type === "contact_changed"
                ? { type, field: "source", value: null }
              : type === "trigger_link_clicked"
                ? { type, linkId: null }
              : type === "page_visited"
                ? { type, pageId: null }
                : type === "date_reminder"
                  ? { type, field: options.dateFields[0]?.id ?? "", offsetDays: 0, annual: true, hour: 9 }
                : type === "schedule"
                  ? { type, frequency: "weekly", weekdays: ["mon"], dayOfMonth: 1, time: "09:00", tags: [] }
                  : type === "webinar_watch_minutes"
                    ? { type, webinarId: null, minutes: 30 }
                    : isWebinarTrigger(type)
                      ? { type, webinarId: null }
                      : type === "social_comment"
                        ? { type, platform: null, accountId: null, postIds: [] }
                        : type === "social_comment_keyword"
                          ? { type, platform: null, accountId: null, postIds: [], keywords: [] }
                          : type === "social_dm"
                            ? { type, platform: null, accountId: null }
                            : type === "instagram_story"
                              ? { type, accountId: null, kind: null }
                            : type === "facebook_lead_form"
                              ? { type, accountId: null, formIds: [] }
                              : type === "lead_score_reached"
                                ? { type, score: 50 }
                                : { type },
    );
    touch();
  };
  const refSelect = (label: string, value: string | null, items: Opt[], set: (v: string | null) => void, any: string) => (
    <div>
      <Label htmlFor={`trigger-ref-${label.toLowerCase()}`}>{label}</Label>
      <Select id={`trigger-ref-${label.toLowerCase()}`} value={value ?? ""} disabled={!canEdit} onChange={(e) => { set(e.target.value || null); touch(); }}>
        <option value="">{any}</option>
        {items.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
      </Select>
    </div>
  );

  /** Pick several forms/calendars/products/webinars; none picked = any. */
  const refMulti = (label: string, items: Opt[], any: string) => {
    const picked = triggerRefs(trigger);
    const known = new Set(items.map((o) => o.id));
    const all = [...items, ...picked.filter((id) => !known.has(id)).map((id) => ({ id, name: "Deleted item" }))];
    const toggleRef = (id: string) => {
      setTrigger(withTriggerRefs(trigger, picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id]));
      touch();
    };
    return (
      <div className="sm:col-span-2">
        <Label hint={picked.length ? `Any of the ${picked.length} picked` : `${any}. Pick one or more to narrow it.`}>{label}</Label>
        {all.length === 0 ? (
          <p className="text-sm text-muted">None yet, so this runs for {any.toLowerCase()}.</p>
        ) : (
          <div className="flex flex-wrap gap-2" role="group" aria-label={label}>
            {all.map((o) => {
              const on = picked.includes(o.id);
              return (
                <button
                  type="button"
                  key={o.id}
                  disabled={!canEdit}
                  aria-pressed={on}
                  onClick={() => toggleRef(o.id)}
                  className={`inline-flex items-center gap-1 rounded-full border px-3 py-1 text-sm transition-colors disabled:opacity-60 ${on ? "border-brand bg-brand/10 font-medium text-brand" : "border-line text-ink hover:bg-surface-muted"}`}
                >
                  {on ? <Check className="size-3.5" /> : null}
                  {o.name}
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <Input value={name} disabled={!canEdit} onChange={(e) => { setName(e.target.value); touch(); }} aria-label="Workflow name" className="h-10 max-w-sm text-base font-semibold" />
        {status === "active" ? <Badge tone="success">On</Badge> : status === "paused" ? <Badge tone="warning">Paused</Badge> : <Badge>Draft</Badge>}
        {canEdit ? (
          <div className="ml-auto flex max-w-full flex-wrap justify-end gap-2">
            {canDelete ? <Button size="sm" variant="ghost" className="text-danger" onClick={() => setConfirmDelete(true)}><Trash2 /> Delete</Button> : null}
            <VersionHistory
              subAccountId={subAccountId}
              workflowId={workflow.id}
              timeZone={timeZone}
              dirty={dirty}
              canEdit={canEdit}
              onRestored={(wf) => {
                setName(wf.name);
                setTrigger(wf.trigger);
                setSteps(wf.steps);
                setExitOn(wf.exitOn);
                setDirty(false);
                setSavedTick((n) => n + 1);
              }}
            />
            <TestRun subAccountId={subAccountId} workflowId={workflow.id} dirty={dirty} saveFirst={saveFirst} />
            <DuplicateButton action={duplicateWorkflowAction.bind(null, subAccountId, workflow.id)} dirty={dirty} />
            <Button size="sm" variant="secondary" onClick={save} disabled={pending || !dirty}>{pending ? <Loader2 className="animate-spin" /> : <Check />} {dirty ? "Save" : "Saved"}</Button>
            <Button size="sm" onClick={toggle} disabled={pending}><Zap /> {status === "active" ? "Pause" : "Turn on"}</Button>
          </div>
        ) : null}
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,380px)]">
        <div className="space-y-3">
          <Card>
            <CardHeader title="When this happens" />
            <CardBody className="grid gap-4 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <Label htmlFor="trigger-type">Trigger</Label>
                <button
                  id="trigger-type"
                  type="button"
                  disabled={!canEdit}
                  onClick={() => setPickTrigger(true)}
                  data-trigger={trigger.type}
                  className="flex w-full items-center gap-3 rounded-xl border border-line bg-surface px-3 py-2.5 text-left transition-colors hover:border-brand/40 hover:bg-brand/5 focus-visible:ring-2 focus-visible:ring-brand/20 focus-visible:outline-none disabled:cursor-default disabled:hover:border-line disabled:hover:bg-surface"
                >
                  <TriggerIcon type={trigger.type} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-ink">{splitLabel(TRIGGER_TYPES[trigger.type])[0]}</span>
                    <span className="block truncate text-xs text-muted">{triggerMeta(trigger.type).hint ?? splitLabel(TRIGGER_TYPES[trigger.type])[1] ?? triggerMeta(trigger.type).group}</span>
                  </span>
                  {canEdit ? <span className="flex shrink-0 items-center gap-0.5 text-xs font-medium text-brand">Change <ChevronRight className="size-3.5" /></span> : null}
                </button>
              </div>
              {trigger.type === "form_submitted" || trigger.type === "form_started" || trigger.type === "form_ai_approved" || trigger.type === "form_ai_rejected" ? refMulti("Forms", options.forms, "Any form") : null}
              {trigger.type === "form_ai_approved" || trigger.type === "form_ai_rejected" ? (
                <p className="text-xs text-muted sm:col-span-2">
                  {trigger.type === "form_ai_rejected" ? "Starts once per response, the first time the AI (or your team) turns it down. If they fix their answers and pass, “Form lead approved by AI” starts too. " : "Starts when the AI passes a lead, or your team approves them. "}
                  Steps can use {"{{form.name}}"}, {"{{form.answers}}"}, {"{{form.ai_result}}"} and {"{{form.ai_reasons}}"}.
                </p>
              ) : null}
              {isAppointmentTrigger(trigger.type) ? refMulti("Calendars", options.calendars, "Any calendar") : null}
              {isCourseTrigger(trigger.type) && "courseId" in trigger ? refSelect("Course", trigger.courseId, options.courses, (v) => setTrigger({ ...trigger, courseId: v }), "Any course") : null}
              {trigger.type === "quiz_submitted" ? (
                <div>
                  <Label htmlFor="trig-quiz-result">Result</Label>
                  <Select id="trig-quiz-result" value={trigger.result ?? ""} disabled={!canEdit} onChange={(e) => { setTrigger({ ...trigger, result: (e.target.value || null) as typeof trigger.result }); touch(); }}>
                    <option value="">Passed or failed</option>
                    <option value="passed">Passed</option>
                    <option value="failed">Failed</option>
                  </Select>
                </div>
              ) : null}
              {trigger.type === "quiz_submitted" ? <p className="text-xs text-muted sm:col-span-2">Each time a student hands in a lesson quiz. Steps can use {"{{quiz.score}}"} (percent), {"{{quiz.result}}"}, {"{{quiz.lesson}}"} and {"{{quiz.course}}"}.</p> : null}
              {trigger.type === "assignment_reviewed" ? (
                <div>
                  <Label htmlFor="trig-assignment-result">Review</Label>
                  <Select id="trig-assignment-result" value={trigger.result ?? ""} disabled={!canEdit} onChange={(e) => { setTrigger({ ...trigger, result: (e.target.value || null) as typeof trigger.result }); touch(); }}>
                    <option value="">Approved or changes asked</option>
                    <option value="approved">Approved</option>
                    <option value="changes">Changes asked</option>
                  </Select>
                </div>
              ) : null}
              {trigger.type === "assignment_submitted" ? <p className="text-xs text-muted sm:col-span-2">Each time a student hands in a lesson&apos;s assignment, or hands it in again after you asked for changes. The people who review answers also get it in their alerts. Steps can use {"{{assignment.lesson}}"}, {"{{assignment.course}}"} and {"{{assignment.result}}"}.</p> : null}
              {trigger.type === "assignment_reviewed" ? <p className="text-xs text-muted sm:col-span-2">When the team approves an answer or asks for changes on the course&apos;s Assignments tab. Steps can use {"{{assignment.lesson}}"}, {"{{assignment.course}}"}, {"{{assignment.result}}"} (approved or changes requested) and {"{{assignment.feedback}}"}.</p> : null}
              {trigger.type === "member_inactive" ? (
                <>
                  {refSelect("Course", trigger.courseId, options.courses, (v) => setTrigger({ ...trigger, courseId: v }), "Any member")}
                  <div>
                    <Label htmlFor="trig-inactive-days" hint="1 to 365">Inactive for (days)</Label>
                    <Input id="trig-inactive-days" type="number" min={1} max={365} className="w-28" value={trigger.days} disabled={!canEdit} onChange={(e) => { setTrigger({ ...trigger, days: Math.max(1, Math.min(365, Math.round(Number(e.target.value) || 1))) }); touch(); }} />
                  </div>
                  <p className="w-full text-xs text-muted">Runs for a member (with access to the course, or any member) who hasn&apos;t opened the member portal, finished a lesson or watched a video for that many days. Someone who never signed in counts from when they got access. Once per quiet spell: if they come back and go quiet again, it runs again. Team members and previews never count. Checked every few minutes.</p>
                </>
              ) : null}
              {trigger.type === "lesson_watched" ? (
                <>
                  {refSelect("Course", trigger.courseId, options.courses, (v) => setTrigger({ ...trigger, courseId: v }), "Any course")}
                  <div>
                    <Label htmlFor="trig-watch-pct" hint="1 to 100">Watched at least (%)</Label>
                    <Input id="trig-watch-pct" type="number" min={1} max={100} className="w-28" value={trigger.percent} disabled={!canEdit} onChange={(e) => { setTrigger({ ...trigger, percent: Math.max(1, Math.min(100, Math.round(Number(e.target.value) || 1))) }); touch(); }} />
                  </div>
                  <p className="w-full text-xs text-muted">Runs when a member has watched that share of a lesson&apos;s video (parts they actually played, not skipped), once per lesson. Videos on lessons from the Library, YouTube, Vimeo and the rest all count. Team members and previews never count.</p>
                </>
              ) : null}
              {trigger.type === "level_reached" ? (
                <>
                  <div>
                    <Label htmlFor="trig-level" hint="2 to 20">Level</Label>
                    <Select id="trig-level" value={String(trigger.level)} disabled={!canEdit} onChange={(e) => { setTrigger({ ...trigger, level: Number(e.target.value) }); touch(); }}>
                      {Array.from({ length: 19 }, (_, i) => i + 2).map((n) => <option key={n} value={n}>Level {n}{LEVEL_POINTS[n - 1] !== undefined ? ` (${LEVEL_POINTS[n - 1]} points by default)` : ""}</option>)}
                    </Select>
                  </div>
                  <p className="w-full text-xs text-muted">Runs when a member&apos;s community points reach this level: a post is 2 points, a comment 1, a like on their post 1 and a finished lesson 1. Once per member. Only levels reached while the automation is on count. Checked every few minutes.</p>
                </>
              ) : null}
              {trigger.type === "community_access_granted" || trigger.type === "community_access_removed" ? refSelect("Community", trigger.communityId, options.communities, (v) => setTrigger({ ...trigger, communityId: v }), "Any community") : null}
              {trigger.type === "module_completed" ? (
                <>
                  {refSelect("Course", trigger.courseId, options.courses, (v) => setTrigger({ ...trigger, courseId: v }), "Any course")}
                  <div>
                    <Label htmlFor="trigger-module" hint="1 = the first module; empty = any module">Module number</Label>
                    <Input
                      id="trigger-module"
                      type="number"
                      min={1}
                      max={100}
                      className="w-28"
                      value={trigger.moduleNumber ?? ""}
                      onChange={(e) => {
                        setTrigger({ ...trigger, moduleNumber: e.target.value ? Math.max(1, Math.min(100, Math.round(Number(e.target.value)))) : null });
                        touch();
                      }}
                    />
                  </div>
                </>
              ) : null}
              {isProductTrigger(trigger.type) && "productId" in trigger ? refMulti("Products", options.products, "Any product") : null}
              {"webinarId" in trigger ? refMulti("Webinars", options.webinars, "Any webinar") : null}
              {trigger.type === "invoice_overdue" ? (
                <>
                  <div>
                    <Label htmlFor="trig-overdue-days" hint="0 = on the due date">Days after the due date</Label>
                    <Input id="trig-overdue-days" type="number" min={0} max={365} className="w-28" value={trigger.days} disabled={!canEdit} onChange={(e) => { setTrigger({ ...trigger, days: Math.max(0, Number(e.target.value) || 0) }); touch(); }} />
                  </div>
                  <p className="w-full text-xs text-muted">
                    Runs for the invoice&apos;s contact when a sent invoice is still unpaid that many days after its due date (by your account&apos;s time zone). Once per invoice; moving the due date starts it again. Use {"{{invoice.number}}"}, {"{{invoice.amount_due}}"}, {"{{invoice.due_date}}"} and {"{{invoice.link}}"} (to view and pay) in your messages. Add a few of these automations (0, 3 and 7 days) for a reminder series.
                  </p>
                </>
              ) : null}
              {trigger.type === "checkout_abandoned" ? (
                <>
                  {refMulti("Products", options.products, "Any product")}
                  <div>
                    <Label htmlFor="trig-abandon-min" hint="10 to 10,080 (7 days)">Not paid after (minutes)</Label>
                    <Input id="trig-abandon-min" type="number" min={10} max={10080} className="w-28" value={trigger.minutes} disabled={!canEdit} onChange={(e) => { setTrigger({ ...trigger, minutes: Number(e.target.value) || 10 }); touch(); }} />
                  </div>
                  <p className="w-full text-xs text-muted">
                    Runs when someone fills in their details on the product&apos;s checkout but hasn&apos;t paid after that long. They become a contact (source &ldquo;Checkout: product&rdquo;). Only their latest try counts, and not once they&apos;ve paid. Use {"{{order.product_name}}"}, {"{{order.amount}}"} and {"{{order.checkout_link}}"} (back to the checkout) in your messages. Checked every few minutes.
                  </p>
                </>
              ) : null}
              {trigger.type === "webinar_watch_minutes" ? (
                <div>
                  <Label htmlFor="trigger-minutes" hint="on our own webinar page; once per webinar">Minutes watched</Label>
                  <Input
                    id="trigger-minutes"
                    type="number"
                    min={1}
                    max={600}
                    className="w-28"
                    disabled={!canEdit}
                    value={trigger.minutes}
                    onChange={(e) => {
                      setTrigger({ ...trigger, minutes: Math.max(1, Math.min(600, Math.round(Number(e.target.value) || 1))) });
                      touch();
                    }}
                  />
                </div>
              ) : null}
              {trigger.type === "webinar_reached_pitch" || trigger.type === "webinar_left_before_pitch" ? (
                <p className="text-xs text-muted">The pitch is the time set in the webinar&apos;s Setup, or its first offer. Contacts also get the fields &ldquo;Webinar watch minutes&rdquo; and &ldquo;Webinar reached pitch&rdquo; for If / else steps.</p>
              ) : null}
              {trigger.type === "lead_score_reached" ? (
                <div className="w-32">
                  <Label htmlFor="trig-score">Score of at least</Label>
                  <Input id="trig-score" type="number" step={1} value={trigger.score} disabled={!canEdit} onChange={(e) => { setTrigger({ ...trigger, score: Math.round(Number(e.target.value) || 0) }); touch(); }} />
                </div>
              ) : null}
              {trigger.type === "lead_score_reached" ? <p className="text-xs text-muted">Starts when a contact&apos;s score rises to this number or past it (again only after it drops below and rises again).</p> : null}
              {trigger.type === "inbound_webhook" ? <InboundWebhookPanel subAccountId={subAccountId} workflowId={workflow.id} canEdit={canEdit} savedTick={savedTick} dirty={dirty} /> : null}
              {trigger.type === "trigger_link_clicked" ? refSelect("Link", trigger.linkId, options.links, (v) => setTrigger({ ...trigger, linkId: v }), "Any trigger link") : null}
              {trigger.type === "page_visited" ? (
                <>
                  {refSelect("Page", trigger.pageId, options.pages, (v) => setTrigger({ ...trigger, pageId: v }), "Any published page")}
                  <p className="text-xs text-muted">Starts when a contact opens the page, at most once a day per page. Only people we know count: their browser is the one they used to fill in a form, book or buy.</p>
                </>
              ) : null}
              {trigger.type === "date_reminder" ? (
                <>
                  <div>
                    <Label htmlFor="trig-date">Date field</Label>
                    <Select id="trig-date" value={trigger.field} disabled={!canEdit} onChange={(e) => { setTrigger({ ...trigger, field: e.target.value }); touch(); }}>
                      <option value="">Choose…</option>
                      {options.dateFields.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                    </Select>
                    {options.dateFields.length === 0 ? <p className="mt-1 text-xs text-muted">Add a contact custom field of type Date first (Settings → Custom fields).</p> : null}
                  </div>
                  <div className="flex items-end gap-2">
                    <div className="w-24">
                      <Label htmlFor="trig-days">Days</Label>
                      <Input id="trig-days" type="number" min={0} max={365} value={Math.abs(trigger.offsetDays)} disabled={!canEdit} onChange={(e) => { const n = Math.min(365, Math.abs(Number(e.target.value) || 0)); setTrigger({ ...trigger, offsetDays: trigger.offsetDays > 0 ? n : -n }); touch(); }} />
                    </div>
                    <Select aria-label="Before or after" value={trigger.offsetDays > 0 ? "after" : "before"} disabled={!canEdit} onChange={(e) => { const n = Math.abs(trigger.offsetDays); setTrigger({ ...trigger, offsetDays: e.target.value === "after" ? n : -n }); touch(); }} className="w-56">
                      <option value="before">before (or on) the date</option>
                      <option value="after">after the date</option>
                    </Select>
                  </div>
                  <div className="flex items-end gap-4">
                    <div className="w-36">
                      <Label htmlFor="trig-hour" hint="client's time">At</Label>
                      <Select id="trig-hour" value={trigger.hour} disabled={!canEdit} onChange={(e) => { setTrigger({ ...trigger, hour: Number(e.target.value) }); touch(); }}>
                        {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{`${String(h).padStart(2, "0")}:00`}</option>)}
                      </Select>
                    </div>
                    <label className="mb-2 flex items-center gap-2 text-sm text-ink">
                      <input type="checkbox" className="size-4 accent-brand" checked={trigger.annual} disabled={!canEdit} onChange={(e) => { setTrigger({ ...trigger, annual: e.target.checked }); touch(); }} />
                      Every year (birthdays, anniversaries)
                    </label>
                  </div>
                </>
              ) : null}
              {trigger.type === "schedule" ? (
                <>
                  <div className="flex flex-wrap items-end gap-3">
                    <div className="w-40">
                      <Label htmlFor="trig-sched-freq">Repeat</Label>
                      <Select id="trig-sched-freq" value={trigger.frequency} disabled={!canEdit} onChange={(e) => { setTrigger({ ...trigger, frequency: e.target.value as typeof trigger.frequency }); touch(); }}>
                        <option value="daily">Every day</option>
                        <option value="weekly">Every week</option>
                        <option value="monthly">Every month</option>
                      </Select>
                    </div>
                    {trigger.frequency === "monthly" ? (
                      <div className="w-28">
                        <Label htmlFor="trig-sched-dom">On day</Label>
                        <Input id="trig-sched-dom" type="number" min={1} max={31} value={trigger.dayOfMonth} disabled={!canEdit} onChange={(e) => { setTrigger({ ...trigger, dayOfMonth: Math.min(31, Math.max(1, Math.round(Number(e.target.value) || 1))) }); touch(); }} />
                      </div>
                    ) : null}
                    <div className="w-32">
                      <Label htmlFor="trig-sched-time" hint="client's time">At</Label>
                      <Input id="trig-sched-time" type="time" value={trigger.time} disabled={!canEdit} onChange={(e) => { if (e.target.value) { setTrigger({ ...trigger, time: e.target.value.slice(0, 5) }); touch(); } }} />
                    </div>
                  </div>
                  {trigger.frequency === "weekly" ? (
                    <div className="sm:col-span-2">
                      <Label hint="at least one">On</Label>
                      <div className="flex flex-wrap gap-3" role="group" aria-label="Days of the week">
                        {WEEKDAYS.map((d) => (
                          <label key={d} className="flex items-center gap-1.5 text-sm capitalize text-ink">
                            <input type="checkbox" className="size-4 accent-brand" checked={trigger.weekdays.includes(d)} disabled={!canEdit || (trigger.weekdays.length === 1 && trigger.weekdays.includes(d))} onChange={(e) => { setTrigger({ ...trigger, weekdays: e.target.checked ? WEEKDAYS.filter((x) => x === d || trigger.weekdays.includes(x)) : trigger.weekdays.filter((x) => x !== d) }); touch(); }} />
                            {d}
                          </label>
                        ))}
                      </div>
                    </div>
                  ) : null}
                  <KeywordList
                    id="trig-sched-tags"
                    label="Contacts with any of these tags"
                    keywords={trigger.tags}
                    disabled={!canEdit}
                    hint="none = every contact"
                    placeholder="e.g. newsletter"
                    onChange={(tags) => { setTrigger({ ...trigger, tags }); touch(); }}
                  />
                  <p className="text-xs text-muted sm:col-span-2">
                    {trigger.frequency === "monthly" && trigger.dayOfMonth > 28 ? "In shorter months it runs on the last day. " : ""}
                    Each run starts the automation once for every matching contact (big lists over a few minutes). Someone still in the previous run joins when they finish, if that&apos;s within 6 hours.
                  </p>
                </>
              ) : null}
              {trigger.type === "opportunity_stage_changed" || trigger.type === "opportunity_status_changed" ? (
                <>
                  {refSelect("Pipeline", trigger.pipelineId, options.pipelines, (v) => setTrigger(trigger.type === "opportunity_stage_changed" ? { ...trigger, pipelineId: v, stageId: null } : { ...trigger, pipelineId: v }), "Any pipeline")}
                  {trigger.type === "opportunity_stage_changed" && trigger.pipelineId
                    ? refSelect("Stage", trigger.stageId, options.pipelines.find((p) => p.id === trigger.pipelineId)?.stages ?? [], (v) => setTrigger({ ...trigger, stageId: v }), "Any stage")
                    : null}
                  {trigger.type === "opportunity_status_changed" ? (
                    <div>
                      <Label htmlFor="trig-status">New status</Label>
                      <Select id="trig-status" value={trigger.status ?? ""} disabled={!canEdit} onChange={(e) => { setTrigger({ ...trigger, status: (e.target.value || null) as typeof trigger.status }); touch(); }}>
                        <option value="won">Won</option>
                        <option value="lost">Lost</option>
                        <option value="abandoned">Abandoned</option>
                        <option value="open">Reopened</option>
                        <option value="">Any change</option>
                      </Select>
                    </div>
                  ) : (
                    <p className="text-xs text-muted">Runs when a deal is created in the stage or moved to it (by hand, on the board, or by another automation).</p>
                  )}
                </>
              ) : null}
              {trigger.type === "opportunity_stale" ? (
                <>
                  {refSelect("Pipeline", trigger.pipelineId, options.pipelines, (v) => setTrigger({ ...trigger, pipelineId: v, stageId: null }), "Any pipeline")}
                  {trigger.pipelineId ? refSelect("Stage", trigger.stageId, options.pipelines.find((p) => p.id === trigger.pipelineId)?.stages ?? [], (v) => setTrigger({ ...trigger, stageId: v }), "Any stage") : null}
                  <div>
                    <Label htmlFor="trig-stale-days">No changes for (days)</Label>
                    <Input id="trig-stale-days" type="number" min={1} max={365} className="w-28" value={trigger.days} disabled={!canEdit} onChange={(e) => { setTrigger({ ...trigger, days: Number(e.target.value) || 1 }); touch(); }} />
                  </div>
                  <p className="w-full text-xs text-muted">Runs for the deal&apos;s contact when an open deal hasn&apos;t been moved, renamed, re-valued, reassigned or had its status changed for that many days. Once per quiet spell: if the deal changes and goes quiet again, it runs again. Checked every few minutes.</p>
                </>
              ) : null}
              {trigger.type === "document_status_changed" ? (
                <>
                  <div>
                    <Label htmlFor="trig-doc-kind">Document</Label>
                    <Select id="trig-doc-kind" value={trigger.kind ?? ""} disabled={!canEdit} onChange={(e) => { setTrigger({ ...trigger, kind: (e.target.value || null) as typeof trigger.kind }); touch(); }}>
                      <option value="invoice">Invoice</option>
                      <option value="estimate">Estimate</option>
                      <option value="proposal">Proposal</option>
                      <option value="contract">Contract</option>
                      <option value="">Any document</option>
                    </Select>
                  </div>
                  <div>
                    <Label htmlFor="trig-doc-status">When it&apos;s</Label>
                    <Select id="trig-doc-status" value={trigger.status ?? ""} disabled={!canEdit} onChange={(e) => { setTrigger({ ...trigger, status: (e.target.value || null) as typeof trigger.status }); touch(); }}>
                      <option value="paid">Paid</option>
                      <option value="accepted">Accepted</option>
                      <option value="signed">Signed</option>
                      <option value="declined">Declined</option>
                      <option value="viewed">Viewed</option>
                      <option value="sent">Sent</option>
                      <option value="">Any of these</option>
                    </Select>
                  </div>
                  <p className="w-full text-xs text-muted">Runs for the document&apos;s contact. Paid means the payment went through (online, or marked paid by hand), so an estimate or contract paid online counts too.</p>
                </>
              ) : null}
              {trigger.type === "task_completed" || trigger.type === "task_added" || trigger.type === "task_due" ? (
                <>
                  <div>
                    <Label htmlFor="trig-task-user">Assigned to</Label>
                    <Select id="trig-task-user" value={trigger.assignedUserId ?? ""} disabled={!canEdit} onChange={(e) => { setTrigger({ ...trigger, assignedUserId: e.target.value || null }); touch(); }}>
                      <option value="">Anyone (or nobody)</option>
                      {options.people.map((p) => (
                        <option key={p.id} value={p.id}>{p.name}</option>
                      ))}
                      {trigger.assignedUserId && !options.people.some((p) => p.id === trigger.assignedUserId) ? <option value={trigger.assignedUserId}>Someone no longer on the team</option> : null}
                    </Select>
                  </div>
                  {trigger.type === "task_due" ? (
                    <div className="w-44">
                      <Label htmlFor="trig-task-before" hint="0 = when it's due">Minutes before</Label>
                      <Input id="trig-task-before" type="number" min={0} max={10080} value={trigger.minutesBefore} disabled={!canEdit} onChange={(e) => { setTrigger({ ...trigger, minutesBefore: Math.max(0, Math.min(10080, Number(e.target.value) || 0)) }); touch(); }} />
                    </div>
                  ) : null}
                  <p className="w-full text-xs text-muted">
                    {trigger.type === "task_completed"
                      ? "Runs for the task's contact when the task is marked done."
                      : trigger.type === "task_added"
                        ? "Runs for the task's contact when a team member adds a task (on the contact page, the task list or through the AI connector). Tasks made by automations never start this automation."
                        : "Runs for the task's contact when an open task with a due time gets that close to it (checked every few minutes), once per task and due time: moving the task to a new time starts it again. Tasks more than a day past that moment are skipped. Later steps can use {{task.title}}, {{task.due}}, {{task.assignee}} and {{task.body}}."}
                  </p>
                </>
              ) : null}
              {trigger.type === "dnd_changed" ? (
                <>
                  <div>
                    <Label htmlFor="trig-dnd-to">Turned</Label>
                    <Select id="trig-dnd-to" value={trigger.to ?? ""} disabled={!canEdit} onChange={(e) => { setTrigger({ ...trigger, to: (e.target.value || null) as "on" | "off" | null }); touch(); }}>
                      <option value="on">On</option>
                      <option value="off">Off</option>
                      <option value="">On or off</option>
                    </Select>
                  </div>
                  <div>
                    <Label htmlFor="trig-dnd-channel">For</Label>
                    <Select id="trig-dnd-channel" value={trigger.channel ?? ""} disabled={!canEdit} onChange={(e) => { setTrigger({ ...trigger, channel: (e.target.value || null) as "email" | "whatsapp" | null }); touch(); }}>
                      <option value="">Email or WhatsApp</option>
                      <option value="email">Email</option>
                      <option value="whatsapp">WhatsApp</option>
                    </Select>
                  </div>
                  <p className="w-full text-xs text-muted">Runs when Do not disturb changes for the contact: by the team, a &ldquo;Set Do not disturb&rdquo; step or an import. Messages to a channel that&apos;s on are still not sent.</p>
                </>
              ) : null}
              {trigger.type === "note_added" ? (
                <>
                  <div>
                    <Label htmlFor="trig-note-keyword">Only notes containing (optional)</Label>
                    <Input id="trig-note-keyword" value={trigger.keyword ?? ""} maxLength={100} disabled={!canEdit} placeholder="e.g. callback" onChange={(e) => { setTrigger({ ...trigger, keyword: e.target.value || null }); touch(); }} />
                  </div>
                  <p className="w-full text-xs text-muted">Notes a team member writes on the contact page (or through the AI connector). Notes added by the system or by automations never start this automation.</p>
                </>
              ) : null}
              {trigger.type === "object_record" ? <ObjectRecordFields trigger={trigger} options={options} disabled={!canEdit} onChange={(t) => { setTrigger(t); touch(); }} /> : null}
              {trigger.type === "contact_changed" ? <ContactChangedFields trigger={trigger} options={options} disabled={!canEdit} onChange={(t) => { setTrigger(t); touch(); }} /> : null}
              {trigger.type === "review_rated" ? (
                <>
                  <div>
                    <Label htmlFor="trig-min-stars">From</Label>
                    <Select id="trig-min-stars" value={trigger.minRating} disabled={!canEdit} onChange={(e) => { const v = Number(e.target.value); setTrigger({ ...trigger, minRating: v, maxRating: Math.max(v, trigger.maxRating) }); touch(); }}>
                      {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n} {n === 1 ? "star" : "stars"}</option>)}
                    </Select>
                  </div>
                  <div>
                    <Label htmlFor="trig-max-stars">To</Label>
                    <Select id="trig-max-stars" value={trigger.maxRating} disabled={!canEdit} onChange={(e) => { const v = Number(e.target.value); setTrigger({ ...trigger, maxRating: v, minRating: Math.min(v, trigger.minRating) }); touch(); }}>
                      {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n} {n === 1 ? "star" : "stars"}</option>)}
                    </Select>
                    <p className="mt-1 text-xs text-muted">The stars they pick on the private rating page of a review request (“Ask for a review” step or Reputation), once per request.</p>
                  </div>
                </>
              ) : null}
              {trigger.type === "customer_replied" ? (
                <div>
                  <Label htmlFor="trig-channel">Channel</Label>
                  <Select id="trig-channel" value={trigger.channel ?? ""} disabled={!canEdit} onChange={(e) => { setTrigger({ ...trigger, channel: (e.target.value || null) as typeof trigger.channel }); touch(); }}>
                    <option value="">Email or WhatsApp</option>
                    <option value="email">Email</option>
                    <option value="whatsapp">WhatsApp</option>
                  </Select>
                  <p className="mt-1 text-xs text-muted">{trigger.keywords.length ? "Only messages with a keyword count" : "Every incoming message counts"}; someone already in this automation isn&apos;t added again until their run ends.</p>
                </div>
              ) : null}
              {trigger.type === "customer_replied" ? (
                <>
                  <div>
                    <Label htmlFor="trig-reply-match">Keywords</Label>
                    <Select id="trig-reply-match" value={trigger.match} disabled={!canEdit} onChange={(e) => { setTrigger({ ...trigger, match: e.target.value as typeof trigger.match }); touch(); }}>
                      <option value="contains">The message contains a keyword</option>
                      <option value="exact">The whole message is a keyword</option>
                    </Select>
                  </div>
                  <KeywordList
                    id="trig-reply-kw"
                    keywords={trigger.keywords}
                    disabled={!canEdit}
                    hint="any of them, not case sensitive; none = every message"
                    placeholder="e.g. price"
                    onChange={(keywords) => { setTrigger({ ...trigger, keywords }); touch(); }}
                  />
                </>
              ) : null}
              {trigger.type === "email_event" ? (
                <>
                  <div>
                    <Label htmlFor="trig-email-event">When they</Label>
                    <Select id="trig-email-event" value={trigger.event} disabled={!canEdit} onChange={(e) => { setTrigger({ ...trigger, event: e.target.value as typeof trigger.event }); touch(); }}>
                      <option value="clicked">click a link in an email</option>
                      <option value="opened">open an email</option>
                      <option value="bounced">have an email bounce (address doesn&apos;t work)</option>
                      <option value="complained">mark an email as spam</option>
                      <option value="unsubscribed">unsubscribe from marketing email</option>
                    </Select>
                  </div>
                  {trigger.event !== "unsubscribed" ? <EmailEventFields trigger={trigger} options={options} workflow={{ id: workflow.id, name, steps }} disabled={!canEdit} onChange={(t) => { setTrigger(t); touch(); }} /> : null}
                  <p className="w-full text-xs text-muted">
                    {trigger.event === "opened" || trigger.event === "clicked"
                      ? "The first open or click of each email sent with the built-in email service. Some email apps open every email automatically, so clicks are the surer sign of interest."
                      : trigger.event === "unsubscribed"
                        ? "When the contact uses the unsubscribe link in a marketing email (the first time). Marketing emails stop for them on their own; use this to tag them or tell your team."
                        : `When an email sent with the built-in email service ${trigger.event === "bounced" ? "bounces for good (the address doesn't exist)" : "is marked as spam"}, once per email. Emails to that address stop on their own; use this to tag the contact, ask for a new address on WhatsApp or tell your team.`}
                  </p>
                </>
              ) : null}
              {trigger.type === "facebook_lead_form" ? <LeadFormTriggerFields trigger={trigger} options={options} disabled={!canEdit} onChange={(t) => { setTrigger(t); touch(); }} /> : null}
              {isSocialTrigger(trigger.type) ? <SocialTriggerFields trigger={trigger as SocialTrigger} options={options} disabled={!canEdit} onChange={(t) => { setTrigger(t); touch(); }} /> : null}
              {trigger.type === "tag_added" || trigger.type === "tag_removed" ? (
                <div>
                  <Label htmlFor="trig-tag">Tag</Label>
                  <Input id="trig-tag" value={trigger.tag} disabled={!canEdit} onChange={(e) => { setTrigger({ ...trigger, tag: e.target.value }); touch(); }} placeholder="e.g. hot-lead" />
                  <label className="mt-2 flex items-center gap-2 text-sm text-ink">
                    <input type="checkbox" disabled={!canEdit} checked={trigger.includeGroups === true} onChange={(e) => { setTrigger({ ...trigger, includeGroups: e.target.checked || undefined }); touch(); }} className="size-4 accent-brand" />
                    Also start for WhatsApp groups
                  </label>
                  <p className="mt-1 text-xs text-muted">
                    {trigger.includeGroups
                      ? "WhatsApp groups with this tag start it too, and its WhatsApp (QR) messages post in the group. Use it to send a sequence to groups, for example with the tag “wa group”."
                      : "WhatsApp groups you turned on (Conversations → Channels → Groups) don't start it, so nothing posts in a group by accident."}
                  </p>
                </div>
              ) : null}
            </CardBody>
          </Card>

          <div className="!mt-0">
            <Connector />
            {renderList({ parent: null }, steps, "")}
          </div>
          <Card>
            <CardHeader title="Stop early when…" description="End a contact's run as soon as they take action, so they don't get the rest of the sequence. Below: whether a contact can go through it again." />
            <CardBody className="space-y-2 text-sm">
              {(["appointment_booked", "order_paid", "replied", "form_submitted"] as const).map((g) => (
                <label key={g} className="flex items-center gap-2 text-ink">
                  <input type="checkbox" disabled={!canEdit} checked={exitOn.some((x) => x.type === g)} onChange={(e) => { setExitOn(e.target.checked ? [...exitOn, { type: g }] : exitOn.filter((x) => x.type !== g)); touch(); }} className="size-4 accent-brand" />
                  {EXIT_GOALS[g]}
                </label>
              ))}
              <div className="flex items-center gap-2">
                <span className="text-ink">{EXIT_GOALS.tag_added}:</span>
                <Input
                  aria-label="Exit when tagged"
                  className="h-8 max-w-48"
                  disabled={!canEdit}
                  placeholder="e.g. client"
                  defaultValue={(exitOn.find((x) => x.type === "tag_added") as { tag: string } | undefined)?.tag ?? ""}
                  onBlur={(e) => { const tag = e.target.value.trim(); setExitOn([...exitOn.filter((x) => x.type !== "tag_added"), ...(tag ? [{ type: "tag_added" as const, tag }] : [])]); touch(); }}
                />
              </div>
              <label className="flex items-start gap-2 border-t border-line pt-3 text-ink">
                <input type="checkbox" disabled={!canEdit} checked={allowReentry} onChange={(e) => { setAllowReentry(e.target.checked); touch(); }} className="mt-0.5 size-4 accent-brand" />
                <span>
                  Contacts can go through it more than once
                  <span className="block text-xs text-muted">Off: a contact who already went through it (finished, stopped or still in it) isn&apos;t started again. Test runs don&apos;t count.</span>
                </span>
              </label>
            </CardBody>
          </Card>
          <Card>
            <CardHeader title="Time window" description="Send this workflow's emails and WhatsApp messages only at certain times. A message that comes up outside the window waits until it opens; other steps run straight away." />
            <CardBody className="space-y-3 text-sm">
              <label className="flex items-center gap-2 text-ink">
                <input type="checkbox" disabled={!canEdit} checked={!!sendWindow} onChange={(e) => { setSendWindow(e.target.checked ? { days: ["mon", "tue", "wed", "thu", "fri", "sat"], from: "09:00", to: "20:00" } : null); touch(); }} className="size-4 accent-brand" />
                Only send messages in a time window
              </label>
              {sendWindow && (
                <>
                  <fieldset>
                    <legend className="font-medium">Days</legend>
                    <div className="mt-1 flex flex-wrap gap-3">
                      {WEEKDAYS.map((d) => (
                        <label key={d} className="flex items-center gap-1.5 capitalize">
                          <input type="checkbox" aria-label={`Time window: ${d}`} className="size-4 accent-brand" checked={sendWindow.days.includes(d)} disabled={!canEdit || (sendWindow.days.length === 1 && sendWindow.days.includes(d))} onChange={(e) => { setSendWindow({ ...sendWindow, days: e.target.checked ? WEEKDAYS.filter((x) => x === d || sendWindow.days.includes(x)) : sendWindow.days.filter((x) => x !== d) }); touch(); }} />
                          {d}
                        </label>
                      ))}
                    </div>
                  </fieldset>
                  <div className="flex flex-wrap items-end gap-3">
                    <div className="w-32"><Label htmlFor="send-window-from">From</Label><Input id="send-window-from" type="time" value={sendWindow.from} disabled={!canEdit} onChange={(e) => { setSendWindow({ ...sendWindow, from: e.target.value || "09:00" }); touch(); }} /></div>
                    <div className="w-32"><Label htmlFor="send-window-to" hint={`in ${timeZone}`}>Until</Label><Input id="send-window-to" type="time" value={sendWindow.to === "24:00" ? "23:59" : sendWindow.to} disabled={!canEdit} onChange={(e) => { setSendWindow({ ...sendWindow, to: e.target.value || "20:00" }); touch(); }} /></div>
                  </div>
                  <p className="text-xs text-muted">Test runs send straight away.</p>
                </>
              )}
            </CardBody>
          </Card>
          <p className="px-1 text-xs text-muted">Use merge tags like {"{{contact.first_name | there}}"}, {"{{location.name}}"} or {"{{custom_values.phone}}"} in messages, {"{{appointment.start_time}}"} and {"{{appointment.meeting_location}}"} for the appointment that started the run (else the contact's next booked one), and {"{{trigger_link.<name>}}"} for a tracked link (Automations → Trigger links).</p>
        </div>

        <Card className="h-fit lg:sticky lg:top-6">
          <CardHeader title="Activity" description={`${progress.totals.active ?? 0} in progress · ${progress.totals.completed ?? 0} completed${progress.totals.failed ? ` · ${progress.totals.failed} failed` : ""}`} />
          <ul className="max-h-[560px] divide-y divide-line overflow-y-auto">
            {progress.recent.length === 0 ? <li className="px-5 py-6 text-sm text-muted">Nothing yet. Turn the workflow on, and contacts appear here as they go through it.</li> : null}
            {progress.recent.map((r) => {
              const waited = waitsOver.has(r.id);
              const detail = r.detail ? localizeUntil(r.detail, timeZone) : "";
              return (
              <li key={r.id} className="px-5 py-2.5 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <a href={`/s/${subAccountId}/contacts/${r.contactId}`} className="truncate font-medium text-ink hover:underline">{r.contactName}</a>
                  <Badge tone={waited ? "neutral" : (KIND_TONE[r.kind] ?? "neutral")}>{waited ? "waited" : r.kind.replace("_", " ")}</Badge>
                </div>
                <p className="truncate text-xs text-muted" title={detail}>{detail} · <time dateTime={r.createdAt}>{zoneTime(r.createdAt, timeZone, ACTIVITY_TIME)}</time></p>
                {canEdit && r.kind === "waiting" && !waited ? (
                  <ActionForm action={cancelEnrollmentAction.bind(null, subAccountId, workflow.id, r.enrollmentId)}>
                    <SubmitButton variant="ghost" size="sm" className="-ml-2 h-6 text-xs text-muted">Stop for this contact</SubmitButton>
                  </ActionForm>
                ) : null}
              </li>
              );
            })}
          </ul>
        </Card>
      </div>

      <CatalogPicker
        open={adding !== null}
        onOpenChange={(o) => (o ? null : setAdding(null))}
        title="Add an action"
        description={adding?.key.parent ? "Runs inside this branch." : adding?.at !== null && adding?.at !== undefined ? `Goes in as step ${adding.at + 1}.` : "Runs after the steps above."}
        groups={ACTION_GROUPS}
        labels={STEP_TYPES}
        // One level of branching; goals are main steps. "Send WhatsApp template" is part of "Send WhatsApp message".
        allowed={(k) => k !== "send_whatsapp_template" && (adding?.key.parent === null || (k !== "if_else" && k !== "goal"))}
        onPick={(k) => adding && add(adding.key, k, adding.at)}
      />
      <CatalogPicker
        open={pickTrigger}
        onOpenChange={setPickTrigger}
        title="Choose a trigger"
        description="What starts a contact on this automation."
        groups={TRIGGER_GROUPS}
        labels={TRIGGER_TYPES}
        allowed={(k) => k !== "facebook_lead_form" || options.leadsOn || trigger.type === k}
        current={trigger.type}
        onPick={(k) => k !== trigger.type && setTriggerType(k)}
      />
      {canDelete ? (
        <DeleteWorkflowsDialog
          subAccountId={subAccountId}
          items={[{ id: workflow.id, name: workflow.name }]}
          open={confirmDelete}
          onOpenChange={setConfirmDelete}
          onDeleted={() => {
            setDirty(false);
            router.push(`/s/${subAccountId}/automations`);
          }}
          onPaused={() => {
            setStatus("paused");
            router.refresh();
          }}
        />
      ) : null}
    </div>
  );
}

/** The icon tile on a step card, coloured by category. */
function StepIcon({ type }: { type: StepType }) {
  const m = actionMeta(type);
  const Icon = m.icon;
  return (
    <span className={cn("flex size-9 shrink-0 items-center justify-center rounded-lg", TONE[m.tone])} aria-hidden>
      <Icon className="size-4" />
    </span>
  );
}

function TriggerIcon({ type }: { type: TriggerType }) {
  const m = triggerMeta(type);
  const Icon = m.icon;
  return (
    <span className={cn("flex size-9 shrink-0 items-center justify-center rounded-lg", TONE[m.tone])} aria-hidden>
      <Icon className="size-4" />
    </span>
  );
}

/** The line between two steps; with `onInsert`, a "+" on it adds a step there. */
function Connector({ onInsert, label }: { onInsert?: () => void; label?: string }) {
  return (
    <div className="group/conn relative flex h-6 items-center justify-center" aria-hidden={onInsert ? undefined : true}>
      <span className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-line" />
      {onInsert ? (
        <button
          type="button"
          onClick={onInsert}
          aria-label={label}
          title={label}
          className="relative flex size-5 items-center justify-center rounded-full border border-line bg-surface text-muted opacity-0 shadow-xs transition-opacity group-hover/conn:opacity-100 hover:border-brand hover:text-brand focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-brand/30 focus-visible:outline-none"
        >
          <Plus className="size-3" />
        </button>
      ) : null}
    </div>
  );
}

function IconBtn({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label} disabled={disabled} onClick={onClick} className="rounded-md p-1.5 text-muted hover:bg-surface-muted hover:text-ink disabled:opacity-30 [&_svg]:size-4">
      {children}
    </button>
  );
}

function StepEditor({ step: s, options, triggerType, disabled, timeZone, targets, emails, onChange }: { step: WorkflowStep; options: Options; triggerType: TriggerType; disabled: boolean; timeZone: string; targets: { id: string; label: string }[]; emails: { stepId: string; label: string }[]; onChange: (p: Partial<WorkflowStep>) => void }) {
  const box = "space-y-3 border-t border-line bg-surface-muted/50 px-5 py-4";
  const f = (id: string) => `${s.id}-${id}`;
  /** The text box last typed in, for "Insert field" (the email's body when none was). */
  const lastText = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  const mergeFields = automationMergeFields(options);
  /** Which of this automation's emails an opened / clicked condition looks at ("" = any). */
  const emailPicker = (value: string, set: (stepId: string) => void) => (
    <div className="min-w-48">
      <Label htmlFor={f("eml")}>Email</Label>
      <Select id={f("eml")} value={value} disabled={disabled} onChange={(e) => set(e.target.value)}>
        <option value="">Any email of this automation</option>
        {emails.map((m) => <option key={m.stepId} value={m.stepId}>{m.label}</option>)}
        {value && !emails.some((m) => m.stepId === value) ? <option value={value}>A removed email step</option> : null}
      </Select>
    </div>
  );
  switch (s.type) {
    case "wait_window":
      return (
        <div className={cn(box, "space-y-3")}>
          <fieldset>
            <legend className="text-sm font-medium">Days</legend>
            <div className="mt-1 flex flex-wrap gap-3">
              {WEEKDAYS.map((d) => (
                <label key={d} className="flex items-center gap-1.5 text-sm capitalize">
                  <input type="checkbox" className="size-4 accent-brand" checked={s.days.includes(d)} disabled={disabled} onChange={(e) => onChange({ days: e.target.checked ? WEEKDAYS.filter((x) => x === d || s.days.includes(x)) : s.days.filter((x) => x !== d) })} />
                  {d}
                </label>
              ))}
            </div>
          </fieldset>
          <div className="flex flex-wrap items-end gap-3">
            <div className="w-32"><Label htmlFor={f("from")}>From</Label><Input id={f("from")} type="time" value={s.from} disabled={disabled} onChange={(e) => onChange({ from: e.target.value || "09:00" })} /></div>
            <div className="w-32"><Label htmlFor={f("to")} hint={`in ${timeZone}`}>Until</Label><Input id={f("to")} type="time" value={s.to === "24:00" ? "23:59" : s.to} disabled={disabled} onChange={(e) => onChange({ to: e.target.value || "18:00" })} /></div>
          </div>
          <p className="text-xs text-muted">Carries straight on inside this window; otherwise waits until it next opens. Handy before a message so it doesn&apos;t go out at night or on Sunday.</p>
        </div>
      );
    case "wait_until":
      return (
        <div className={cn(box, "space-y-3")}>
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <Label htmlFor={f("until")}>Wait until</Label>
              <Select id={f("until")} value={s.condition} disabled={disabled} onChange={(e) => onChange({ condition: e.target.value as "replied" })}>
                {Object.entries(WAIT_UNTIL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </Select>
            </div>
            {s.condition === "has_tag" ? <div><Label htmlFor={f("tag")}>Tag</Label><Input id={f("tag")} value={s.tag} disabled={disabled} onChange={(e) => onChange({ tag: e.target.value })} /></div> : null}
            {s.condition === "opened" || s.condition === "clicked" ? emailPicker(s.stepId, (stepId) => onChange({ stepId })) : null}
            <div className="w-24">
              <Label htmlFor={f("amt")}>At most</Label>
              <Input id={f("amt")} type="number" min={1} max={365} value={s.amount} disabled={disabled} onChange={(e) => onChange({ amount: Number(e.target.value) })} />
            </div>
            <Select value={s.unit} disabled={disabled} aria-label="Unit" onChange={(e) => onChange({ unit: e.target.value as "days" })} className="w-32">
              <option value="minutes">minutes</option>
              <option value="hours">hours</option>
              <option value="days">days</option>
            </Select>
          </div>
          <p className="text-xs text-muted">Carries on as soon as it happens (counted from when this step starts; checked every few minutes), or when the time runs out. Add an “If / else” on the same thing next to send each outcome its own way.{s.condition === "opened" || s.condition === "clicked" ? " Opens and clicks count for emails this automation sent the contact during this run, as Amazon SES reports them (a click counts as an open; some email apps open every email automatically)." : ""}</p>
        </div>
      );
    case "wait":
      return (
        <div className={cn(box, "flex items-end gap-3")}>
          <div className="w-28">
            <Label htmlFor={f("amt")}>Wait for</Label>
            <Input id={f("amt")} type="number" min={1} value={s.amount} disabled={disabled} onChange={(e) => onChange({ amount: Number(e.target.value) })} />
          </div>
          <Select value={s.unit} disabled={disabled} aria-label="Unit" onChange={(e) => onChange({ unit: e.target.value as "days" })} className="w-32">
            <option value="minutes">minutes</option>
            <option value="hours">hours</option>
            <option value="days">days</option>
          </Select>
        </div>
      );
    case "drip":
      return (
        <div className={box}>
          <div className="flex flex-wrap items-end gap-3">
            <div className="w-32">
              <Label htmlFor={f("drip-n")}>Contacts per batch</Label>
              <Input id={f("drip-n")} type="number" min={1} max={100000} value={s.batchSize} disabled={disabled} onChange={(e) => onChange({ batchSize: Number(e.target.value) })} />
            </div>
            <div className="w-24">
              <Label htmlFor={f("drip-every")}>Every</Label>
              <Input id={f("drip-every")} type="number" min={1} max={720} value={s.every} disabled={disabled} onChange={(e) => onChange({ every: Number(e.target.value) })} />
            </div>
            <Select value={s.unit} disabled={disabled} aria-label="Drip interval unit" onChange={(e) => onChange({ unit: e.target.value as "hours" })} className="w-32">
              <option value="minutes">minutes</option>
              <option value="hours">hours</option>
              <option value="days">days</option>
            </Select>
          </div>
          <p className="text-xs text-muted">
            Lets at most {s.batchSize || "…"} contacts through every {s.every === 1 ? s.unit.replace(/s$/, "") : `${s.every || "…"} ${s.unit}`}. The first ones carry on straight away; the rest wait for the next batch. Handy after a big import, so emails and calls are spread out.
          </p>
        </div>
      );
    case "send_email":
      return (
        <div className={box} onFocusCapture={rememberTextField(lastText)}>
          <div><Label htmlFor={f("sub")}>Subject</Label><Input id={f("sub")} value={s.subject} disabled={disabled} onChange={(e) => onChange({ subject: e.target.value })} /></div>
          {s.design ? (
            <div className="rounded-lg bg-surface-muted p-3 text-sm">
              <p className="font-medium text-ink">{"html" in s.design ? "Custom HTML email" : `Designed email · ${s.design.blocks.length} blocks`}</p>
              <p className="mt-0.5 line-clamp-2 text-xs text-muted">{s.body}</p>
              <div className="mt-2 flex gap-2">
                <EmailDesignDialog subAccountId={options.subAccountId} step={s} fields={mergeFields} disabled={disabled} onChange={onChange} />
                <InsertFieldMenu groups={mergeFields} disabled={disabled} label="Insert field in subject" target={() => document.getElementById(f("sub")) as HTMLInputElement | null} />
                <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={() => onChange({ design: null })}>Use plain text</Button>
              </div>
            </div>
          ) : (
            <>
              <div><Label htmlFor={f("body")}>Email</Label><Textarea id={f("body")} rows={6} value={s.body} disabled={disabled} onChange={(e) => onChange({ body: e.target.value })} /></div>
              <div className="flex flex-wrap gap-2">
                <InsertFieldMenu groups={mergeFields} disabled={disabled} target={() => (lastText.current?.isConnected ? lastText.current : (document.getElementById(f("body")) as HTMLTextAreaElement | null))} />
                <LibraryLinkPicker disabled={disabled} target={() => document.getElementById(f("body"))} ariaLabel="Library file link" />
                <EmailDesignDialog subAccountId={options.subAccountId} step={s} fields={mergeFields} disabled={disabled} onChange={onChange} />
              </div>
            </>
          )}
          <p className="text-xs text-muted">Sent with your email service (Conversations → Channels → Email services). Your postal address and an unsubscribe link are added automatically.</p>
        </div>
      );
    case "send_whatsapp": {
      const connected = (c: "qr" | "api") => options.whatsapp.includes(c);
      const mode = s.template || (!s.body && s.channel === "api") ? "template" : "text";
      return (
        <div className={box}>
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <Label htmlFor={f("ch")}>Send through</Label>
              <Select id={f("ch")} value={s.channel} disabled={disabled} onChange={(e) => onChange(e.target.value === "api" ? { channel: "api", body: "" } : { channel: "qr", template: "", body: s.body || "Hi {{contact.first_name | there}}! " })} className="w-56">
                <option value="qr">WhatsApp QR{connected("qr") ? "" : " (not linked)"}</option>
                <option value="api">WhatsApp API{connected("api") ? "" : " (not connected)"}</option>
              </Select>
            </div>
            {s.channel === "qr" ? (
              <div>
                <Label htmlFor={f("from")}>Send from</Label>
                <Select id={f("from")} value={s.qrFrom} disabled={disabled} className="w-64" onChange={(e) => onChange({ qrFrom: e.target.value })}>
                  <option value="auto">Automatic (conversation&apos;s number, then owner&apos;s, then default)</option>
                  <option value="owner">The contact owner&apos;s number</option>
                  <option value="closer">The booked closer&apos;s number</option>
                  {options.qrNumbers.map((n) => (
                    <option key={n.id} value={n.id}>
                      This number: {n.name}
                    </option>
                  ))}
                  {s.qrFrom !== "auto" && s.qrFrom !== "owner" && s.qrFrom !== "closer" && !options.qrNumbers.some((n) => n.id === s.qrFrom) ? <option value={s.qrFrom}>A removed number (default sends instead)</option> : null}
                </Select>
              </div>
            ) : null}
            {s.channel === "api" ? (
              <div>
                <Label htmlFor={f("mode")}>Message</Label>
                <Select id={f("mode")} value={mode} disabled={disabled} className="w-60" onChange={(e) => onChange(e.target.value === "template" ? { template: s.template || "", body: "" } : { template: "", body: s.body || "Hi {{contact.first_name | there}}! " })}>
                  <option value="template">Approved template (any time)</option>
                  <option value="text">Free text (24-hour window only)</option>
                </Select>
              </div>
            ) : null}
          </div>
          {s.channel === "api" && mode === "template" ? (
            <TemplatePicker
              templates={options.templates}
              value={{ name: s.template, language: s.language, params: s.params, header: s.header, urlButtons: s.urlButtons }}
              onChange={(v) => onChange({ template: v.name, language: v.language, params: v.params, header: v.header, urlButtons: v.urlButtons })}
              disabled={disabled}
              merge
              manageHref={`/s/${options.subAccountId}/conversations/templates`}
              idPrefix={s.id}
            />
          ) : (
            <>
              <div>
                <Label htmlFor={f("body")} hint="merge fields like {{contact.first_name}}">Message</Label>
                <Textarea id={f("body")} rows={4} value={s.body} disabled={disabled} onChange={(e) => onChange({ body: e.target.value })} />
              </div>
              <LibraryLinkPicker disabled={disabled} target={() => document.getElementById(f("body"))} ariaLabel="Library file link" />
              {s.channel === "qr" ? (
                <p className="text-xs text-muted">Sent from a WhatsApp number linked by QR under Conversations → Channels (if that number is down, the default number sends it). No 24-hour limit, but keep it to messages people expect: WhatsApp can restrict numbers that send unsolicited messages.</p>
              ) : (
                <p className="text-xs text-amber-700">WhatsApp only delivers free-form messages within 24 hours of the contact&apos;s last message to you. For anything later, use an approved template.</p>
              )}
            </>
          )}
        </div>
      );
    }
    case "send_whatsapp_template":
      return (
        <div className={box}>
          <div className="grid gap-3 sm:grid-cols-[1fr_120px]">
            <div><Label htmlFor={f("tpl")}>Template name</Label><Input id={f("tpl")} value={s.template} disabled={disabled} placeholder="appointment_reminder" onChange={(e) => onChange({ template: e.target.value.trim() })} /></div>
            <div><Label htmlFor={f("lang")}>Language</Label><Input id={f("lang")} value={s.language} disabled={disabled} onChange={(e) => onChange({ language: e.target.value.trim() })} /></div>
          </div>
          <div>
            <Label htmlFor={f("params")} hint="one per line, in order: {{1}}, {{2}}…">Template variables</Label>
            <Textarea id={f("params")} rows={3} defaultValue={s.params.join("\n")} disabled={disabled} onBlur={(e) => onChange({ params: e.target.value.split("\n").map((x) => x.trim()).filter(Boolean) })} />
          </div>
          <p className="text-xs text-muted">Create and get templates approved in Meta's WhatsApp Manager; use the exact name here.</p>
        </div>
      );
    case "add_tag":
    case "remove_tag":
      return (
        <div className={box}>
          <div className="max-w-xs"><Label htmlFor={f("tag")}>Tag</Label><Input id={f("tag")} value={s.tag} disabled={disabled} onChange={(e) => onChange({ tag: e.target.value })} /></div>
        </div>
      );
    case "stop_if":
      return (
        <div className={cn(box, "flex flex-wrap items-end gap-3")}>
          <div>
            <Label>Stop the workflow if</Label>
            <Select value={s.condition} disabled={disabled} aria-label="Condition" onChange={(e) => onChange({ condition: e.target.value as "booked" })}>
              {Object.entries(STOP_CONDITIONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </Select>
          </div>
          {s.condition.endsWith("tag") ? <div><Label htmlFor={f("tag")}>Tag</Label><Input id={f("tag")} value={s.tag} disabled={disabled} onChange={(e) => onChange({ tag: e.target.value })} /></div> : null}
          <p className="w-full text-xs text-muted">Booked, paid and replied count only since the contact entered this workflow.</p>
        </div>
      );
    case "revoke_course":
    case "revoke_community": {
      const course = s.type === "revoke_course";
      const list = course ? options.courses : options.communities;
      const value = s.type === "revoke_course" ? s.courseId : s.communityId;
      return (
        <div className={box}>
          <div className="max-w-sm">
            <Label htmlFor={f("revoke")}>{course ? "Course" : "Community"}</Label>
            <Select id={f("revoke")} value={value} disabled={disabled} onChange={(e) => onChange(course ? { courseId: e.target.value } : { communityId: e.target.value })}>
              <option value="">Choose…</option>
              {list.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </div>
          <p className="text-xs text-muted">
            {course
              ? "Their progress is kept, so giving access again later picks up where they left off. Removing a bundle also removes the courses only that bundle gave."
              : "They lose the community in the student portal; their posts stay."}
          </p>
        </div>
      );
    }
    case "grant_community":
      return (
        <div className={box}>
          <div className="max-w-sm">
            <Label htmlFor={f("community")}>Community</Label>
            <Select id={f("community")} value={s.communityId} disabled={disabled} onChange={(e) => onChange({ communityId: e.target.value })}>
              <option value="">Choose…</option>
              {options.communities.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </div>
        </div>
      );
    case "request_review":
      return (
        <div className={box}>
          <div className="max-w-sm">
            <Label>Send by</Label>
            <Select value={s.channel} disabled={disabled} aria-label="Send by" onChange={(e) => onChange({ channel: e.target.value as "email" })}>
              <option value="whatsapp_qr">WhatsApp (QR)</option>
              <option value="whatsapp">WhatsApp API</option>
              <option value="email">Email</option>
            </Select>
          </div>
          <p className="text-xs text-muted">
            Uses the review link and message from Reputation. Skipped when no review link is set, the contact was asked in the last 7 days, or the channel isn&apos;t connected.
          </p>
        </div>
      );
    case "remove_owner":
      return <div className={box}><p className="text-xs text-muted">Clears the contact&apos;s owner (they show as unassigned). Skipped when they have none.</p></div>;
    case "delete_contact":
      return (
        <div className={box}>
          <p className="text-xs text-danger">
            Deletes the contact for good, with their deals, notes, tasks and conversations, and ends the run (their other automation runs stop too). It can&apos;t be undone.
          </p>
          <p className="mt-1 text-xs text-muted">Put it last: nothing runs after it. Only people who can delete contacts can save it.</p>
        </div>
      );
    case "set_conversation_ai":
      return (
        <div className={box}>
          <div className="max-w-xs">
            <Label htmlFor={f("ai")}>AI replies</Label>
            <Select id={f("ai")} value={s.on ? "on" : "off"} disabled={disabled} onChange={(e) => onChange({ on: e.target.value === "on" })}>
              <option value="off">Turn off (the team takes over)</option>
              <option value="on">Turn on again</option>
            </Select>
          </div>
          <p className="text-xs text-muted">For this contact&apos;s conversation only, like &ldquo;Stop AI&rdquo; / &ldquo;Let AI reply&rdquo; in Conversations. AI replies must be on in Conversations → AI replies. Skipped when the contact has no conversation yet or it already is.</p>
        </div>
      );
    case "edit_conversation":
      return (
        <div className={box}>
          <div className="max-w-xs">
            <Label htmlFor={f("conv")}>The contact&apos;s conversation</Label>
            <Select id={f("conv")} value={s.action} disabled={disabled} onChange={(e) => onChange({ action: e.target.value as ConversationAction })}>
              {Object.entries(CONVERSATION_ACTIONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </Select>
          </div>
          <p className="text-xs text-muted">Changes it in Conversations for the whole team. Skipped when the contact has no conversation yet or it already is.</p>
        </div>
      );
    case "set_dnd":
      return (
        <div className={cn(box, "space-y-3")}>
          <div className="max-w-xs">
            <Label htmlFor={f("dnd")}>Do not disturb</Label>
            <Select id={f("dnd")} value={s.on ? "on" : "off"} disabled={disabled} onChange={(e) => onChange({ on: e.target.value === "on" })}>
              <option value="on">Turn on</option>
              <option value="off">Turn off</option>
            </Select>
          </div>
          <fieldset>
            <legend className="text-sm font-medium">For</legend>
            <div className="mt-1 flex gap-4">
              {(["email", "whatsapp"] as const).map((c) => (
                <label key={c} className="flex items-center gap-1.5 text-sm">
                  <input type="checkbox" className="size-4 accent-brand" checked={s.channels.includes(c)} disabled={disabled} onChange={(e) => onChange({ channels: e.target.checked ? (["email", "whatsapp"] as const).filter((x) => x === c || s.channels.includes(x)) : s.channels.filter((x) => x !== c) })} />
                  {c === "email" ? "Email" : "WhatsApp"}
                </label>
              ))}
            </div>
          </fieldset>
          <p className="text-xs text-muted">While it&apos;s on, nothing is sent to the contact there: messages from the team, automations and broadcasts alike. A note on the contact says this automation did it.</p>
        </div>
      );
    case "adjust_score":
      return (
        <div className={cn(box, "flex flex-wrap items-end gap-3")}>
          <div>
            <Label htmlFor={f("mode")}>Lead score</Label>
            <Select id={f("mode")} value={s.mode} disabled={disabled} onChange={(e) => onChange({ mode: e.target.value as "add" })}>
              <option value="add">Add points</option>
              <option value="subtract">Take points away</option>
              <option value="set">Set it to</option>
            </Select>
          </div>
          <div className="w-28">
            <Label htmlFor={f("amount")}>Points</Label>
            <Input id={f("amount")} type="number" min={0} max={100000} step={1} value={s.amount} disabled={disabled} onChange={(e) => onChange({ amount: Math.max(0, Math.min(100000, Math.round(Number(e.target.value) || 0))) })} />
          </div>
          <p className="w-full text-xs text-muted">The score is on the contact page and in contact filters. Use the “Lead score reached” trigger, or an If / else on the field “lead_score”, to act on it.</p>
        </div>
      );
    case "grant_course":
      return (
        <div className={box}>
          <div className="max-w-sm">
            <Label htmlFor={f("course")}>Course</Label>
            <Select id={f("course")} value={s.courseId} disabled={disabled} onChange={(e) => onChange({ courseId: e.target.value })}>
              <option value="">Choose…</option>
              {options.courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </div>
          <p className="text-xs text-muted">The contact can then sign in to the student portal with their email.</p>
        </div>
      );
    case "save_object_record": {
      const object = options.objects.find((o) => o.id === s.objectId);
      const valueOf = (key: string) => s.values.find((v) => v.key === key)?.value ?? "";
      const setValue = (key: string, value: string) =>
        onChange({ values: [...s.values.filter((v) => v.key !== key), ...(value ? [{ key, value }] : [])] });
      return (
        <div className={cn(box, "space-y-3")}>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor={f("obj")}>Custom object</Label>
              <Select id={f("obj")} value={s.objectId} disabled={disabled} onChange={(e) => onChange({ objectId: e.target.value, values: [] })}>
                <option value="">Choose…</option>
                {options.objects.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                {s.objectId && !object ? <option value={s.objectId}>Deleted object</option> : null}
              </Select>
            </div>
            <div>
              <Label htmlFor={f("objmode")}>Record</Label>
              <Select id={f("objmode")} value={s.mode} disabled={disabled} onChange={(e) => onChange({ mode: e.target.value === "create" ? "create" : "update" })}>
                <option value="update">Update their latest record (add one if they have none)</option>
                <option value="create">Always add a new record</option>
              </Select>
            </div>
          </div>
          {object ? (
            <>
              <div>
                <Label htmlFor={f("objname")} hint={s.mode === "update" ? "merge fields work; empty keeps the name" : "merge fields work"}>{object.primaryLabel}</Label>
                <Input id={f("objname")} value={s.name} maxLength={500} disabled={disabled} placeholder="{{webhook.policy_number}}" onChange={(e) => onChange({ name: e.target.value })} />
              </div>
              {object.fields.length ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  {object.fields.map((fd) => (
                    <div key={fd.id}>
                      <Label htmlFor={f(`objf-${fd.id}`)}>{fd.name}</Label>
                      <Input id={f(`objf-${fd.id}`)} value={valueOf(fd.id)} maxLength={2000} disabled={disabled} placeholder="Leave as it is" onChange={(e) => setValue(fd.id, e.target.value)} />
                    </div>
                  ))}
                </div>
              ) : null}
            </>
          ) : null}
          <p className="text-xs text-muted">
            {options.objects.length === 0 ? "Add a custom object first (Contacts → Objects). " : null}
            The record is linked to the contact. Fields left empty (or that come out empty) stay as they are; a value that doesn&apos;t fit its field (a number, a date as YYYY-MM-DD, one of a dropdown&apos;s choices) skips the step. Later steps can use {"{{record.*}}"}.
          </p>
        </div>
      );
    }
    case "update_custom_value":
      return (
        <div className={cn(box, "space-y-3")}>
          <div className="max-w-sm">
            <Label htmlFor={f("cvk")}>Custom value</Label>
            <Select id={f("cvk")} value={s.key} disabled={disabled} onChange={(e) => onChange({ key: e.target.value })}>
              <option value="">Choose…</option>
              {s.key && !options.customValues.some((v) => v.id === s.key) ? <option value={s.key}>{s.key} (not found)</option> : null}
              {options.customValues.map((v) => <option key={v.id} value={v.id}>{v.name} ({`{{custom_values.${v.id}}}`})</option>)}
            </Select>
          </div>
          <div>
            <Label htmlFor={f("cvv")} hint="merge fields work">New value</Label>
            <Textarea id={f("cvv")} rows={2} value={s.value} disabled={disabled} maxLength={5000} placeholder="{{webhook.date}}" onChange={(e) => onChange({ value: e.target.value })} />
          </div>
          <p className="text-xs text-muted">Custom values belong to the whole account (Settings → Custom values), so every later message that uses this one shows the new value, for every contact.</p>
        </div>
      );
    case "ai_prompt": {
      const fieldKnown = s.target === "" || s.target in UPDATABLE_FIELDS || options.contactFields.some((c) => c.id === s.target);
      return (
        <div className={cn(box, "space-y-3")}>
          <div>
            <Label htmlFor={f("aip")} hint="merge fields work">Ask the AI</Label>
            <Textarea id={f("aip")} rows={4} value={s.prompt} disabled={disabled} maxLength={4000} placeholder="Summarise this enquiry in one line: {{webhook.message}}" onChange={(e) => onChange({ prompt: e.target.value })} />
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <Label htmlFor={f("ais")}>Save the answer to</Label>
              <Select id={f("ais")} value={s.saveTo} disabled={disabled} onChange={(e) => onChange({ saveTo: e.target.value as "none" | "field" | "custom_value", target: "" })}>
                <option value="none">Nowhere (use {"{{ai.answer}}"})</option>
                <option value="field">A contact field</option>
                <option value="custom_value">A custom value</option>
              </Select>
            </div>
            {s.saveTo === "field" ? (
              <div className="min-w-48">
                <Label htmlFor={f("ait")}>Field</Label>
                <Select id={f("ait")} value={s.target} disabled={disabled} onChange={(e) => onChange({ target: e.target.value })}>
                  <option value="">Choose…</option>
                  <optgroup label="Contact">
                    {Object.entries(UPDATABLE_FIELDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </optgroup>
                  {options.contactFields.length ? (
                    <optgroup label="Custom fields">
                      {options.contactFields.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </optgroup>
                  ) : null}
                  {!fieldKnown ? <option value={s.target}>{s.target} (not found)</option> : null}
                </Select>
              </div>
            ) : null}
            {s.saveTo === "custom_value" ? (
              <div className="min-w-48">
                <Label htmlFor={f("ait")}>Custom value</Label>
                <Select id={f("ait")} value={s.target} disabled={disabled} onChange={(e) => onChange({ target: e.target.value })}>
                  <option value="">Choose…</option>
                  {s.target && !options.customValues.some((v) => v.id === s.target) ? <option value={s.target}>{s.target} (not found)</option> : null}
                  {options.customValues.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
                </Select>
              </div>
            ) : null}
          </div>
          <p className="text-xs text-muted">
            Answered with this account&apos;s AI connection (Settings → AI: its own key, or its agency&apos;s), so the AI company bills the key&apos;s owner; each answer counts as one AI request in the plan. Later steps can use the answer as {"{{ai.answer}}"}. If there&apos;s no key, the limit is reached or the AI fails, the step is skipped and the log says why. Ask for plain text and say how long.
          </p>
        </div>
      );
    }
    case "goal":
      return (
        <div className={cn(box, "space-y-3")}>
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <Label htmlFor={f("goal")}>Goal</Label>
              <Select id={f("goal")} value={s.goal} disabled={disabled} onChange={(e) => onChange({ goal: e.target.value as "appointment_booked" })}>
                {Object.entries(EXIT_GOALS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </Select>
            </div>
            {s.goal === "tag_added" ? <div><Label htmlFor={f("tag")}>Tag</Label><Input id={f("tag")} value={s.tag} disabled={disabled} onChange={(e) => onChange({ tag: e.target.value })} placeholder="e.g. booked-call" /></div> : null}
            <div>
              <Label htmlFor={f("notmet")}>If they get here without it</Label>
              <Select id={f("notmet")} value={s.ifNotMet} disabled={disabled} onChange={(e) => onChange({ ifNotMet: e.target.value as "continue" })}>
                <option value="continue">Go on with the next step</option>
                <option value="wait">Wait here until they reach it</option>
                <option value="end">End the workflow</option>
              </Select>
            </div>
          </div>
          <p className="text-xs text-muted">When the contact reaches the goal while on an earlier step (a wait included), they jump straight here and go on with the step after it, skipping the rest in between. Use it to stop reminders once they book or pay, and continue with what comes next.</p>
        </div>
      );
    case "go_to":
      return (
        <div className={cn(box, "space-y-3")}>
          <div className="flex flex-wrap items-end gap-3">
            <div className="max-w-sm min-w-0 flex-1">
              <Label htmlFor={f("to")}>Go to</Label>
              <Select id={f("to")} value={s.stepId} disabled={disabled} onChange={(e) => onChange({ stepId: e.target.value })}>
                <option value="">Choose a step…</option>
                {targets.filter((t) => t.id !== s.id).map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
              </Select>
            </div>
            <div className="w-24">
              <Label htmlFor={f("times")}>At most</Label>
              <Input id={f("times")} type="number" min={1} max={100} value={s.times} disabled={disabled} onChange={(e) => onChange({ times: Number(e.target.value) })} />
            </div>
            <span className="pb-2 text-sm text-muted">{s.times === 1 ? "time" : "times"}</span>
          </div>
          <p className="text-xs text-muted">Jumps to that step (back, to repeat steps, or ahead). After going there this many times, the contact carries on with the next step. Put a wait in the loop, e.g. Wait 1 day → Send email → Go to, for a few daily reminders.</p>
        </div>
      );
    case "start_workflow":
    case "end_workflow": {
      const start = s.type === "start_workflow";
      return (
        <div className={box}>
          <div className="max-w-sm">
            <Label htmlFor={f("wf")}>Automation</Label>
            <Select id={f("wf")} value={s.workflowId} disabled={disabled} onChange={(e) => onChange({ workflowId: e.target.value })}>
              <option value="">{start ? "Choose…" : "All their other automations"}</option>
              {options.workflows.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            </Select>
          </div>
          <p className="text-xs text-muted">
            {start
              ? "Starts the contact in that automation (it must be active) and carries on here. Skipped if they're already in it."
              : "Stops the contact's run of that automation, or of every other automation they're in. This one carries on."}
          </p>
        </div>
      );
    }
    case "webhook":
      return (
        <div className={box}>
          <div><Label htmlFor={f("url")}>Send to (https address)</Label><Input id={f("url")} value={s.url} disabled={disabled} placeholder="https://hooks.zapier.com/hooks/catch/…" onChange={(e) => onChange({ url: e.target.value.trim() })} /></div>
          <div className="max-w-sm"><Label htmlFor={f("secret")} hint="optional">Signing secret</Label><Input id={f("secret")} value={s.secret} disabled={disabled} autoComplete="off" onChange={(e) => onChange({ secret: e.target.value })} /></div>
          <p className="text-xs text-muted">
            POSTs JSON with the contact (name, email, phone, company, tags, custom fields) to Zapier, Make, n8n or your own server. With a secret, each request carries
            <code className="mx-1 rounded bg-surface px-1">X-ASR-Signature: sha256=HMAC(secret, timestamp.body)</code> and <code className="rounded bg-surface px-1">X-ASR-Timestamp</code>. If it fails, the workflow carries on and the activity log says why.
          </p>
        </div>
      );
    case "custom_webhook":
      return <CustomWebhookEditor step={s} contactFields={options.contactFields} disabled={disabled} onChange={onChange} />;
    case "meta_event":
      return <MetaEventEditor step={s} datasets={options.datasets} funnel={options.funnel} triggerType={triggerType} disabled={disabled} onChange={onChange} />;
    case "if_else":
      return (
        <div className={cn(box, "flex flex-wrap items-end gap-3")}>
          <div>
            <Label htmlFor={f("cond")}>If</Label>
            <Select id={f("cond")} value={s.condition} disabled={disabled} onChange={(e) => onChange(conditionPatch(s, e.target.value as BranchCondition))}>
              {Object.entries(BRANCH_CONDITIONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </Select>
          </div>
          {s.condition === "has_tag" || s.condition === "missing_tag" ? <div><Label htmlFor={f("tag")}>Tag</Label><Input id={f("tag")} value={s.tag} disabled={disabled} onChange={(e) => onChange({ tag: e.target.value })} /></div> : null}
          {s.condition === "field_equals" || s.condition === "field_not_empty" || s.condition === "field_at_least" || s.condition === "field_contains" ? (
            <div>
              <Label htmlFor={f("field")} hint="or a custom field key">Field</Label>
              <Input id={f("field")} list={f("fields")} value={s.field} disabled={disabled} placeholder={s.condition === "field_at_least" ? "e.g. webinar_watch_minutes" : "e.g. source"} onChange={(e) => onChange({ field: e.target.value.trim() })} />
              <datalist id={f("fields")}>
                {Object.entries(BRANCH_FIELDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                <option value="webinar_watch_minutes">Webinar watch minutes</option>
                <option value="webinar_reached_pitch">Webinar reached pitch (yes / no)</option>
              </datalist>
            </div>
          ) : null}
          {s.condition === "field_contains" ? <div><Label htmlFor={f("val")}>Contains</Label><Input id={f("val")} value={s.value} disabled={disabled} onChange={(e) => onChange({ value: e.target.value })} /></div> : null}
          {s.condition === "dnd_on" ? (
            <div>
              <Label htmlFor={f("dndc")}>For</Label>
              <Select id={f("dndc")} value={s.field} disabled={disabled} onChange={(e) => onChange({ field: e.target.value })}>
                <option value="whatsapp">WhatsApp</option>
                <option value="email">Email</option>
                <option value="any">Either</option>
              </Select>
            </div>
          ) : null}
          {s.condition === "in_stage" ? (
            <div>
              <Label htmlFor={f("stage")}>Stage</Label>
              <Select id={f("stage")} value={s.field} disabled={disabled} onChange={(e) => onChange({ field: e.target.value })}>
                <option value="">Choose…</option>
                {options.pipelines.map((p) => (
                  <optgroup key={p.id} label={p.name}>
                    {p.stages.map((st) => <option key={st.id} value={st.id}>{st.name}</option>)}
                  </optgroup>
                ))}
              </Select>
            </div>
          ) : null}
          {s.condition === "has_course" ? (
            <div>
              <Label htmlFor={f("course")}>Course</Label>
              <Select id={f("course")} value={s.field} disabled={disabled} onChange={(e) => onChange({ field: e.target.value })}>
                <option value="">Choose…</option>
                {options.courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
            </div>
          ) : null}
          {s.condition === "has_community" ? (
            <div>
              <Label htmlFor={f("community")}>Community</Label>
              <Select id={f("community")} value={s.field} disabled={disabled} onChange={(e) => onChange({ field: e.target.value })}>
                <option value="">Choose…</option>
                {options.communities.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
            </div>
          ) : null}
          {s.condition === "deal_status" ? (
            <>
              <div>
                <Label htmlFor={f("dstat")}>Status</Label>
                <Select id={f("dstat")} value={s.value} disabled={disabled} onChange={(e) => onChange({ value: e.target.value })}>
                  <option value="">Choose…</option>
                  <option value="open">Open</option>
                  <option value="won">Won</option>
                  <option value="lost">Lost</option>
                  <option value="abandoned">Abandoned</option>
                </Select>
              </div>
              <div>
                <Label htmlFor={f("dpipe")}>Pipeline</Label>
                <Select id={f("dpipe")} value={s.field} disabled={disabled} onChange={(e) => onChange({ field: e.target.value })}>
                  <option value="">Any pipeline</option>
                  {options.pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </Select>
              </div>
            </>
          ) : null}
          {s.condition === "opened_email" || s.condition === "clicked_email" ? emailPicker(s.field, (field) => onChange({ field })) : null}
          {s.condition === "field_equals" ? <div><Label htmlFor={f("val")}>Equals</Label><Input id={f("val")} value={s.value} disabled={disabled} onChange={(e) => onChange({ value: e.target.value })} /></div> : null}
          {s.condition === "random" ? <div className="w-28"><Label htmlFor={f("val")} hint="% go to Yes">Split</Label><Input id={f("val")} type="number" min={1} max={99} value={s.value} disabled={disabled} placeholder="50" onChange={(e) => onChange({ value: e.target.value })} /></div> : null}
          {s.condition === "field_at_least" ? <div className="w-28"><Label htmlFor={f("val")}>At least</Label><Input id={f("val")} type="number" value={s.value} disabled={disabled} onChange={(e) => onChange({ value: e.target.value })} /></div> : null}
          <p className="w-full text-xs text-muted">Contacts go down “Yes” or “No”, then carry on with the steps after this one. A random split sends that share of contacts down “Yes” (e.g. 50 for an A/B test). Booked, paid and replied count since they entered. Comparisons ignore capitals; yes / no fields match “yes” or “no”. “Open deal in a stage” counts open deals only; course and community access count however they got it. Opened / clicked: an email this automation sent them during this run (sent with the built-in email, which tracks opens and clicks).</p>
        </div>
      );
    case "wait_event": {
      // "On the day of" a fixed date keeps the date alone ("At" has the time); before / after need its time too.
      const day = s.source === "date" ? fixedWaitDay(s.ref, s.timezone) : null;
      const changeWhen = (when: typeof s.when) =>
        onChange({ when, ...(day && when === "day_of" ? { ref: day } : day && s.when === "day_of" ? { ref: fromLocalInput(`${day}T${s.time}`, timeZone) } : {}) });
      return (
        <div className={cn(box, "space-y-3")}>
          <div className="flex flex-wrap items-end gap-2">
            {s.when === "day_of" ? (
              <div className="w-28"><Label htmlFor={f("tm")}>At</Label><Input id={f("tm")} type="time" value={s.time} disabled={disabled} onChange={(e) => onChange({ time: e.target.value || "09:00" })} /></div>
            ) : (
              <>
                <div className="w-20"><Label htmlFor={f("amt")}>Time</Label><Input id={f("amt")} type="number" min={0} max={365} value={s.amount} disabled={disabled} onChange={(e) => onChange({ amount: Math.max(0, Number(e.target.value) || 0) })} /></div>
                <Select aria-label="Unit" className="w-28" value={s.unit} disabled={disabled} onChange={(e) => onChange({ unit: e.target.value as "hours" })}>
                  <option value="minutes">minutes</option>
                  <option value="hours">hours</option>
                  <option value="days">days</option>
                </Select>
              </>
            )}
            <Select aria-label="Before or after" className="w-36" value={s.when} disabled={disabled} onChange={(e) => changeWhen(e.target.value as "before")}>
              <option value="before">before</option>
              <option value="after">after</option>
              <option value="day_of">on the day of</option>
            </Select>
            <Select aria-label="Event" className="w-56" value={s.source} disabled={disabled} onChange={(e) => onChange({ source: e.target.value as "webinar", ref: "" })}>
              <option value="webinar">their webinar session</option>
              <option value="appointment">their next appointment</option>
              <option value="funnel">the funnel&apos;s event time</option>
              <option value="custom_value">a date in a custom value</option>
              <option value="date">{s.when === "day_of" ? "a fixed date" : "a fixed date and time"}</option>
            </Select>
            {s.when === "day_of" ? <Input aria-label="Time zone" className="w-40" value={s.timezone} disabled={disabled} onChange={(e) => onChange({ timezone: e.target.value.trim() })} placeholder="Asia/Kolkata" /> : null}
          </div>
          {s.source === "webinar" || s.source === "appointment" ? (
            <div>
              <Label htmlFor={f("ref")}>{s.source === "webinar" ? "Webinar" : "Calendar"}</Label>
              <Select id={f("ref")} value={s.ref} disabled={disabled} onChange={(e) => onChange({ ref: e.target.value })}>
                <option value="">{s.source === "webinar" ? "The webinar they registered for last" : "Any calendar"}</option>
                {(s.source === "webinar" ? options.webinars : options.calendars).map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
              </Select>
            </div>
          ) : null}
          {s.source === "custom_value" ? (
            <div><Label htmlFor={f("cv")} hint="its value must be a date-time like 2026-12-20T19:00+05:30">Custom value key</Label><Input id={f("cv")} value={s.ref} disabled={disabled} placeholder="funnel_event_start" onChange={(e) => onChange({ ref: e.target.value.trim().toLowerCase() })} /></div>
          ) : null}
          {s.source === "date" && s.when === "day_of" ? (
            <div className="w-44"><Label htmlFor={f("dt")}>Date</Label><Input id={f("dt")} type="date" value={day ?? ""} disabled={disabled} onChange={(e) => onChange({ ref: e.target.value })} /></div>
          ) : s.source === "date" ? (
            <div><Label htmlFor={f("dt")} hint={`in ${timeZone}`}>Event date and time</Label><Input id={f("dt")} type="datetime-local" value={toLocalInput(s.ref, timeZone)} disabled={disabled} onChange={(e) => onChange({ ref: fromLocalInput(e.target.value, timeZone) })} /></div>
          ) : null}
          <div>
            <Label htmlFor={f("past")}>If that time has already passed</Label>
            <Select id={f("past")} value={s.ifPassed} disabled={disabled} onChange={(e) => onChange({ ifPassed: e.target.value as "skip" })}>
              <option value="skip_messages">Skip this wait and the messages after it, up to the next wait</option>
              <option value="skip">Skip just this wait and carry on</option>
            </Select>
          </div>
          <p className="text-xs text-muted">{s.when === "day_of" && s.source === "date" ? "Waits until that time on the date you pick." : s.when === "day_of" ? "Skipped if that time is after the event starts (e.g. a 9:00 reminder for an 8:00 event)." : s.source === "funnel" ? "Uses the event time in the settings of the funnel this automation belongs to." : "Set the time to 0 to wait until the event starts."}</p>
        </div>
      );
    }
    case "register_webinar":
      return (
        <div className={box}>
          <Label htmlFor={f("webinar")}>Webinar</Label>
          <Select id={f("webinar")} value={s.webinarId} disabled={disabled} onChange={(e) => onChange({ webinarId: e.target.value })}>
            <option value="">Choose a webinar…</option>
            {options.webinars.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </Select>
          <p className="mt-1 text-xs text-muted">Registers them for its next session (a live webinar: its start time). They get their own room link ({"{{funnel.join_link}}"} in a funnel) and attendance is tracked.</p>
        </div>
      );
    case "remove_opportunity":
      return (
        <div className={cn(box, "grid gap-3 sm:grid-cols-2")}>
          <div>
            <Label htmlFor={f("pipeline")}>Pipeline</Label>
            <Select id={f("pipeline")} value={s.pipelineId} disabled={disabled} onChange={(e) => onChange({ pipelineId: e.target.value })}>
              <option value="">Any pipeline</option>
              {options.pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          </div>
          <div>
            <Label htmlFor={f("rmwhich")}>Remove</Label>
            <Select id={f("rmwhich")} value={s.all ? "all" : "latest"} disabled={disabled} onChange={(e) => onChange({ all: e.target.value === "all" })}>
              <option value="latest">Their latest deal</option>
              <option value="all">All their deals</option>
            </Select>
          </div>
          <label className="flex items-center gap-2 text-sm sm:col-span-2">
            <input type="checkbox" checked={s.openOnly} disabled={disabled} onChange={(e) => onChange({ openOnly: e.target.checked })} />
            Only open deals (keep won, lost and abandoned ones)
          </label>
          <p className="text-xs text-muted sm:col-span-2">Deletes the deal from the pipeline, like &ldquo;Delete&rdquo; on the deal. This can&apos;t be undone. Skipped when they have none.</p>
        </div>
      );
    case "set_opportunity_status":
      return (
        <div className={cn(box, "grid gap-3 sm:grid-cols-2")}>
          <div>
            <Label htmlFor={f("pipeline")}>Pipeline</Label>
            <Select id={f("pipeline")} value={s.pipelineId} disabled={disabled} onChange={(e) => onChange({ pipelineId: e.target.value })}>
              <option value="">Any pipeline (their latest deal)</option>
              {options.pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          </div>
          <div>
            <Label>Mark the deal</Label>
            <Select value={s.status} disabled={disabled} aria-label="Status" onChange={(e) => onChange({ status: e.target.value as "won" })}>
              <option value="won">Won</option>
              <option value="lost">Lost</option>
              <option value="abandoned">Abandoned</option>
              <option value="open">Open (reopen it)</option>
            </Select>
          </div>
          {s.status === "lost" ? <div className="sm:col-span-2"><Label htmlFor={f("lr")} hint="optional">Lost reason</Label><Input id={f("lr")} value={s.lostReason} disabled={disabled} placeholder="e.g. No reply after 3 follow-ups" onChange={(e) => onChange({ lostReason: e.target.value })} /></div> : null}
          <p className="text-xs text-muted sm:col-span-2">Changes the contact&apos;s most recent deal in this pipeline. Skipped when they have none.</p>
        </div>
      );
    case "update_opportunity":
      return (
        <div className={cn(box, "grid gap-3 sm:grid-cols-2")}>
          <div>
            <Label htmlFor={f("pipeline")}>Pipeline</Label>
            <Select id={f("pipeline")} value={s.pipelineId} disabled={disabled} onChange={(e) => onChange({ pipelineId: e.target.value })}>
              <option value="">Any pipeline (their latest deal)</option>
              {options.pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          </div>
          <label className="flex items-center gap-2 self-end pb-2 text-sm">
            <input type="checkbox" checked={s.openOnly} disabled={disabled} onChange={(e) => onChange({ openOnly: e.target.checked })} />
            Only open deals
          </label>
          <div>
            <Label htmlFor={f("title")} hint="empty keeps it">Deal name</Label>
            <Input id={f("title")} value={s.title} maxLength={200} disabled={disabled} placeholder="e.g. {{contact.name}} – Gold plan" onChange={(e) => onChange({ title: e.target.value })} />
          </div>
          <div className="flex items-end gap-2">
            <div>
              <Label htmlFor={f("vmode")}>Value</Label>
              <Select id={f("vmode")} value={s.valueMode} disabled={disabled} onChange={(e) => onChange({ valueMode: e.target.value as "set" | "add" })}>
                <option value="set">Set to</option>
                <option value="add">Add</option>
              </Select>
            </div>
            <Input aria-label="Amount" value={s.value} maxLength={200} disabled={disabled} placeholder="empty keeps it, e.g. {{webhook.amount}}" onChange={(e) => onChange({ value: e.target.value })} />
          </div>
          <div>
            <Label htmlFor={f("owner")}>Owner</Label>
            <Select id={f("owner")} value={s.owner} disabled={disabled} onChange={(e) => onChange({ owner: e.target.value as "keep" | "contact" | "user" })}>
              <option value="keep">Keep the deal&apos;s owner</option>
              <option value="contact">The contact&apos;s owner</option>
              <option value="user">A team member…</option>
            </Select>
          </div>
          {s.owner === "user" ? (
            <div>
              <Label htmlFor={f("user")}>Team member</Label>
              <Select id={f("user")} value={s.userId} disabled={disabled} onChange={(e) => onChange({ userId: e.target.value })}>
                <option value="">Choose…</option>
                {options.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                {s.userId && !options.people.some((p) => p.id === s.userId) ? <option value={s.userId}>Someone no longer on the team</option> : null}
              </Select>
            </div>
          ) : null}
          <p className="text-xs text-muted sm:col-span-2">Changes the contact&apos;s most recent deal in this pipeline. &ldquo;Add&rdquo; with a minus amount takes away; the value never goes below 0. Skipped when they have no such deal.</p>
        </div>
      );
    case "update_appointment": {
      const known = new Set(options.calendars.map((o) => o.id));
      const all = [...options.calendars, ...s.calendarIds.filter((id) => !known.has(id)).map((id) => ({ id, name: "Deleted calendar" }))];
      const toggle = (id: string) => onChange({ calendarIds: s.calendarIds.includes(id) ? s.calendarIds.filter((x) => x !== id) : [...s.calendarIds, id] });
      return (
        <div className={cn(box, "space-y-3")}>
          <div>
            <Label htmlFor={f("aps")}>Mark the appointment</Label>
            <Select id={f("aps")} value={s.status} disabled={disabled} onChange={(e) => onChange({ status: e.target.value as "completed" | "no_show" | "cancelled" })}>
              <option value="completed">Showed (completed)</option>
              <option value="no_show">No-show</option>
              <option value="cancelled">Cancelled</option>
            </Select>
          </div>
          {all.length ? (
            <div>
              <Label hint={s.calendarIds.length ? `Any of the ${s.calendarIds.length} picked` : "Any calendar (or the trigger's calendars). Pick one or more to narrow it."}>Calendars</Label>
              <div className="flex flex-wrap gap-2" role="group" aria-label="Calendars">
                {all.map((o) => {
                  const on = s.calendarIds.includes(o.id);
                  return (
                    <button
                      type="button"
                      key={o.id}
                      disabled={disabled}
                      aria-pressed={on}
                      onClick={() => toggle(o.id)}
                      className={`inline-flex items-center gap-1 rounded-full border px-3 py-1 text-sm transition-colors disabled:opacity-60 ${on ? "border-brand bg-brand/10 font-medium text-brand" : "border-line text-ink hover:bg-surface-muted"}`}
                    >
                      {on ? <Check className="size-3.5" /> : null}
                      {o.name}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}
          <p className="text-xs text-muted">
            {s.status === "cancelled"
              ? "Cancels the appointment the run is about (else their next booked one) and removes it from the connected Google / Outlook calendar. No message is sent to them; add an email or WhatsApp step for that."
              : "Applies to the appointment the run is about (else their latest booked one), once it has started (in the last 30 days)."}{" "}
            It starts &ldquo;Appointment marked no-show / completed / cancelled&rdquo; automations, as when the team changes it. Skipped when there&apos;s no such appointment.
          </p>
        </div>
      );
    }
    case "formatter": {
      const custom = options.contactFields.find((c) => c.id === s.field);
      const fieldKnown = s.field === "" || s.field in UPDATABLE_FIELDS || Boolean(custom);
      const optionInput = (label: string, key: "option" | "option2", placeholder: string, width = "w-40") => (
        <div className={width}>
          <Label htmlFor={f(key)}>{label}</Label>
          <Input id={f(key)} value={s[key]} disabled={disabled} maxLength={200} placeholder={placeholder} onChange={(e) => onChange({ [key]: e.target.value })} />
        </div>
      );
      return (
        <div className={cn(box, "space-y-3")}>
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <Label htmlFor={f("fma")}>Action</Label>
              <Select
                id={f("fma")}
                value={s.action}
                disabled={disabled}
                onChange={(e) => {
                  const action = e.target.value as FormatterAction;
                  onChange({ action, option: action === "date_format" ? "d MMM yyyy" : action === "currency" ? "INR" : "", option2: action === "date_add" ? "days" : "" });
                }}
              >
                {Object.entries(FORMATTER_ACTIONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </Select>
            </div>
            {s.action === "replace" ? (
              <>
                {optionInput("Find", "option", "Text to find")}
                {optionInput("Replace with", "option2", "(nothing)")}
              </>
            ) : null}
            {s.action === "truncate" ? optionInput("Characters to keep", "option", "e.g. 20", "w-36") : null}
            {s.action === "number_format" || s.action === "round" ? optionInput("Decimals", "option", "0", "w-28") : null}
            {s.action === "currency" ? optionInput("Currency", "option", "INR", "w-28") : null}
            {s.action === "date_format" ? (
              <div>
                <Label htmlFor={f("fmo")}>Format</Label>
                <Select id={f("fmo")} value={s.option in DATE_FORMATS ? s.option : "d MMM yyyy"} disabled={disabled} onChange={(e) => onChange({ option: e.target.value })}>
                  {Object.entries(DATE_FORMATS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </Select>
              </div>
            ) : null}
            {s.action === "date_add" ? (
              <>
                {optionInput("Add (minus takes away)", "option", "e.g. 7 or -1", "w-44")}
                <div>
                  <Label htmlFor={f("fmu")}>Unit</Label>
                  <Select id={f("fmu")} value={s.option2 || "days"} disabled={disabled} onChange={(e) => onChange({ option2: e.target.value })}>
                    <option value="days">Days</option>
                    <option value="weeks">Weeks</option>
                    <option value="months">Months</option>
                  </Select>
                </div>
              </>
            ) : null}
          </div>
          <div>
            <Label htmlFor={f("fmi")} hint="merge fields work">Input</Label>
            <Input id={f("fmi")} value={s.input} disabled={disabled} maxLength={5000} placeholder={s.action.startsWith("date") ? "{{contact.date_of_birth}} or {{right_now.date}}" : s.action === "currency" || s.action.startsWith("number") || s.action === "round" ? "{{webhook.amount}}" : "{{contact.first_name}}"} onChange={(e) => onChange({ input: e.target.value })} />
          </div>
          <div className="min-w-48">
            <Label htmlFor={f("fmf")}>Also save to</Label>
            <Select id={f("fmf")} value={s.field} disabled={disabled} onChange={(e) => onChange({ field: e.target.value })}>
              <option value="">Nowhere (use {"{{formatter.result}}"})</option>
              <optgroup label="Contact">
                {Object.entries(UPDATABLE_FIELDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </optgroup>
              {options.contactFields.length ? (
                <optgroup label="Custom fields">
                  {options.contactFields.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </optgroup>
              ) : null}
              {!fieldKnown ? <option value={s.field}>{s.field} (not found)</option> : null}
            </Select>
          </div>
          <p className="text-xs text-muted">
            Later steps can use the result as {"{{formatter.result}}"}. Dates can be written 2026-12-04, 04/12/2026 (day first) or 4 Dec 2026; &ldquo;add&rdquo; gives the new date as 2026-12-11, which date fields accept. Skipped when the input isn&apos;t a number or a date.
          </p>
        </div>
      );
    }
    case "number_math": {
      const numberFields = options.contactFields.filter((c) => c.type === "number" || c.type === "monetary");
      const known = s.field === "" || numberFields.some((c) => c.id === s.field);
      return (
        <div className={cn(box, "space-y-2")}>
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <Label htmlFor={f("op")}>Do</Label>
              <Select id={f("op")} value={s.op} disabled={disabled} onChange={(e) => onChange({ op: e.target.value as "add" })}>
                <option value="add">Add</option>
                <option value="subtract">Take away</option>
                <option value="multiply">Multiply by</option>
                <option value="divide">Divide by</option>
              </Select>
            </div>
            <div className="w-40">
              <Label htmlFor={f("amt")}>Amount</Label>
              <Input id={f("amt")} value={s.amount} disabled={disabled} placeholder="1 or {{webhook.amount}}" onChange={(e) => onChange({ amount: e.target.value })} />
            </div>
            <div>
              <Label htmlFor={f("field")}>{s.op === "add" ? "To" : s.op === "subtract" ? "From" : "Field"}</Label>
              <Select id={f("field")} value={known ? s.field : "__other"} disabled={disabled} onChange={(e) => onChange({ field: e.target.value === "__other" ? s.field : e.target.value })}>
                <option value="">Choose a number field…</option>
                {numberFields.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                {!known ? <option value="__other">{s.field} (not found)</option> : null}
              </Select>
            </div>
          </div>
          <p className="text-xs text-muted">{numberFields.length ? "A blank field counts as 0. Money fields keep 2 decimals." : "Add a Number or Money custom field for contacts first (Settings → Custom fields)."}</p>
        </div>
      );
    }
    case "update_field": {
      const custom = options.contactFields.find((c) => c.id === s.field);
      const known = s.field === "" || s.field in UPDATABLE_FIELDS || Boolean(custom);
      return (
        <div className={cn(box, "grid gap-3 sm:grid-cols-2")}>
          <div>
            <Label htmlFor={f("field")}>Field</Label>
            <Select id={f("field")} value={known ? s.field : "__other"} disabled={disabled} onChange={(e) => onChange({ field: e.target.value === "__other" ? s.field : e.target.value, value: "" })}>
              <option value="">Choose…</option>
              <optgroup label="Contact">
                {Object.entries(UPDATABLE_FIELDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </optgroup>
              {options.contactFields.length ? (
                <optgroup label="Custom fields">
                  {options.contactFields.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </optgroup>
              ) : null}
              {!known ? <option value="__other">{s.field} (not found)</option> : null}
            </Select>
          </div>
          <div>
            <Label htmlFor={f("v")} hint="empty clears it">New value</Label>
            {custom && (custom.type === "select" || custom.type === "radio" || custom.type === "checkbox") ? (
              <Select id={f("v")} value={s.value} disabled={disabled} onChange={(e) => onChange({ value: e.target.value })}>
                <option value="">{custom.type === "checkbox" ? "No" : "(clear it)"}</option>
                {custom.type === "checkbox" ? <option value="yes">Yes</option> : custom.options.map((o) => <option key={o} value={o}>{o}</option>)}
              </Select>
            ) : (
              <Input id={f("v")} value={s.value} disabled={disabled} placeholder={(custom && FIELD_PLACEHOLDERS[custom.type]) || "Text or {{contact.first_name}}"} onChange={(e) => onChange({ value: e.target.value })} />
            )}
          </div>
          <p className="text-xs text-muted sm:col-span-2">Merge fields work. The value is checked against the field&apos;s type (a number, a date, one of its choices); if it doesn&apos;t fit, the step is skipped and the log says why. Email and phone can&apos;t be changed here.</p>
        </div>
      );
    }
    case "assign_owner": {
      const toggle = (id: string, on: boolean) => onChange({ userIds: on ? [...new Set([...s.userIds, id])] : s.userIds.filter((x) => x !== id) });
      return (
        <div className={cn(box, "space-y-3")}>
          <div>
            <Label>Assign to</Label>
            {options.people.length === 0 ? <p className="text-sm text-muted">Nobody on this account&apos;s team yet.</p> : null}
            <div className="mt-1 grid gap-1.5 sm:grid-cols-2">
              {options.people.map((p) => (
                <label key={p.id} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={s.userIds.includes(p.id)} disabled={disabled} onChange={(e) => toggle(p.id, e.target.checked)} />
                  {p.name}
                </label>
              ))}
              {s.userIds.filter((id) => !options.people.some((p) => p.id === id)).map((id) => (
                <label key={id} className="flex items-center gap-2 text-sm text-muted">
                  <input type="checkbox" checked disabled={disabled} onChange={() => toggle(id, false)} />
                  Someone no longer on the team
                </label>
              ))}
            </div>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={s.keepExisting} disabled={disabled} onChange={(e) => onChange({ keepExisting: e.target.checked })} />
            Keep their current owner if they already have one
          </label>
          <p className="text-xs text-muted">With several people, the contact goes to whoever owns the fewest contacts in this account, so leads are shared out evenly.</p>
        </div>
      );
    }
    case "social_reply_comment":
    case "social_private_reply":
    case "social_send_dm": {
      const max = s.type === "social_reply_comment" ? 2200 : 1000;
      const comment = triggerType === "social_comment" || triggerType === "social_comment_keyword";
      return (
        <div className={box}>
          <Label htmlFor={f("body")} hint="merge fields work">{s.type === "social_reply_comment" ? "Reply" : "Message"}</Label>
          <Textarea id={f("body")} rows={3} maxLength={max} value={s.body} disabled={disabled} onChange={(e) => onChange({ body: e.target.value })} />
          <LibraryLinkPicker disabled={disabled} target={() => document.getElementById(f("body"))} ariaLabel="Library file link" />
          <p className="text-xs text-muted">
            {s.type === "social_reply_comment"
              ? "Posted publicly under the comment that started this run (Facebook / Instagram comment triggers only)."
              : s.type === "social_private_reply"
                ? "A DM answering the comment that started this run. Meta allows one per comment, within 7 days of it; otherwise the step is skipped."
                : "Only sent within 24 hours of the contact's last DM to the Page or Instagram account (Meta's messaging window); otherwise the step is skipped. No cold DMs."}
          </p>
          {s.type !== "social_send_dm" && !comment ? <p className="text-xs text-warning">Use this with the &ldquo;New comment&rdquo; or &ldquo;Comment with a keyword&rdquo; trigger; otherwise there&apos;s no comment to answer and it&apos;s skipped.</p> : null}
        </div>
      );
    }
    case "add_note":
      return (
        <div className={box}>
          <Label htmlFor={f("body")} hint="merge fields work">Note</Label>
          <Textarea id={f("body")} rows={3} value={s.body} disabled={disabled} onChange={(e) => onChange({ body: e.target.value })} />
          <p className="text-xs text-muted">Shows in the contact&apos;s Notes, written by the automation.</p>
        </div>
      );
    case "create_task":
      return (
        <div className={cn(box, "space-y-3")}>
          <div><Label htmlFor={f("tt")} hint="merge fields work">Task</Label><Input id={f("tt")} value={s.title} disabled={disabled} onChange={(e) => onChange({ title: e.target.value })} /></div>
          <div><Label htmlFor={f("tb")} hint="optional">Notes</Label><Textarea id={f("tb")} rows={2} value={s.body} disabled={disabled} onChange={(e) => onChange({ body: e.target.value })} /></div>
          <div className="flex flex-wrap items-end gap-3">
            <div className="w-24"><Label htmlFor={f("da")}>Due in</Label><Input id={f("da")} type="number" min={0} max={365} value={s.dueAmount} disabled={disabled} onChange={(e) => onChange({ dueAmount: Number(e.target.value) })} /></div>
            <div className="w-32">
              <Select value={s.dueUnit} disabled={disabled || s.dueAmount === 0} aria-label="Due unit" onChange={(e) => onChange({ dueUnit: e.target.value as "days" })}>
                <option value="minutes">minutes</option>
                <option value="hours">hours</option>
                <option value="days">days</option>
              </Select>
            </div>
            <div className="w-56">
              <Label>Assign to</Label>
              <Select value={s.assignTo} disabled={disabled} aria-label="Assign to" onChange={(e) => onChange({ assignTo: e.target.value as "owner" })}>
                <option value="owner">The contact&apos;s owner</option>
                <option value="user">Someone on the team</option>
                <option value="none">Nobody</option>
              </Select>
            </div>
            {s.assignTo === "user" ? (
              <div className="w-56">
                <Label>Person</Label>
                <Select value={s.userId} disabled={disabled} aria-label="Person" onChange={(e) => onChange({ userId: e.target.value })}>
                  <option value="">Choose…</option>
                  {options.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </Select>
              </div>
            ) : null}
          </div>
          <p className="text-xs text-muted">Shows on the contact and under Contacts → Tasks. 0 = no due time. Without an owner (or with nobody chosen) the task is unassigned.</p>
        </div>
      );
    case "manual_action":
      return (
        <div className={cn(box, "space-y-3")}>
          <div className="flex flex-wrap items-end gap-3">
            <div className="w-48">
              <Label htmlFor={f("mk")}>What to do</Label>
              <Select id={f("mk")} value={s.kind} disabled={disabled} onChange={(e) => onChange({ kind: e.target.value as "call" })}>
                <option value="call">Call</option>
                <option value="whatsapp">WhatsApp message</option>
                <option value="email">Email</option>
                <option value="other">Something else</option>
              </Select>
            </div>
            <div className="min-w-56 flex-1"><Label htmlFor={f("mt")} hint="merge fields work">Title</Label><Input id={f("mt")} value={s.title} disabled={disabled} onChange={(e) => onChange({ title: e.target.value })} /></div>
          </div>
          <div><Label htmlFor={f("mi")} hint="optional, merge fields work">Instructions for the team</Label><Textarea id={f("mi")} rows={3} value={s.instructions} disabled={disabled} onChange={(e) => onChange({ instructions: e.target.value })} placeholder="What to say, what to offer, what to note down" /></div>
          <div className="flex flex-wrap items-end gap-3">
            <div className="w-56">
              <Label htmlFor={f("ma")}>Give it to</Label>
              <Select id={f("ma")} value={s.assignTo} disabled={disabled} onChange={(e) => onChange({ assignTo: e.target.value as "owner" })}>
                <option value="owner">The contact&apos;s owner</option>
                <option value="user">Someone on the team</option>
                <option value="none">Anyone on the team</option>
              </Select>
            </div>
            {s.assignTo === "user" ? (
              <div className="w-56">
                <Label htmlFor={f("mu")}>Person</Label>
                <Select id={f("mu")} value={s.userId} disabled={disabled} onChange={(e) => onChange({ userId: e.target.value })}>
                  <option value="">Choose…</option>
                  {options.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </Select>
              </div>
            ) : null}
          </div>
          <p className="text-xs text-muted">Shows under Contacts → Manual actions. The automation waits here until someone marks it done or skips it, then carries on at once. A test run skips this step.</p>
        </div>
      );
    case "move_opportunity": {
      const pipeline = options.pipelines.find((p) => p.id === s.pipelineId);
      return (
        <div className={cn(box, "grid gap-3 sm:grid-cols-2")}>
          <div>
            <Label htmlFor={f("pipeline")}>Pipeline</Label>
            <Select id={f("pipeline")} value={s.pipelineId} disabled={disabled} onChange={(e) => onChange({ pipelineId: e.target.value, stageId: options.pipelines.find((p) => p.id === e.target.value)?.stages[0]?.id ?? "" })}>
              <option value="">Choose…</option>
              {options.pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          </div>
          <div>
            <Label htmlFor={f("move-to-stage")}>Move to stage</Label>
            <Select id={f("move-to-stage")} value={s.stageId} disabled={disabled || !pipeline} onChange={(e) => onChange({ stageId: e.target.value })}>
              <option value="">Choose…</option>
              {pipeline?.stages.map((st) => <option key={st.id} value={st.id}>{st.name}</option>)}
            </Select>
          </div>
          <label className="flex items-center gap-2 text-sm sm:col-span-2">
            <input type="checkbox" checked={s.createIfMissing} disabled={disabled} onChange={(e) => onChange({ createIfMissing: e.target.checked })} />
            Create the deal if they don't have one in this pipeline
          </label>
          {s.createIfMissing ? <div className="sm:col-span-2"><Label htmlFor={f("t")}>New deal name</Label><Input id={f("t")} value={s.title} disabled={disabled} onChange={(e) => onChange({ title: e.target.value })} /></div> : null}
          <label className="flex items-center gap-2 text-sm sm:col-span-2">
            <input type="checkbox" checked={s.forwardOnly ?? true} disabled={disabled} onChange={(e) => onChange({ forwardOnly: e.target.checked })} />
            Only move it forward (a deal already in a later stage stays there)
          </label>
          <label className="flex items-center gap-2 text-sm sm:col-span-2">
            <input type="checkbox" checked={s.markWon ?? false} disabled={disabled} onChange={(e) => onChange({ markWon: e.target.checked })} />
            Mark the deal as won
          </label>
        </div>
      );
    }
    case "notify_team": {
      // Any mix (docs/AUTOMATIONS-MCP.md, notify_team); older steps only had `to`.
      const who = notifyRecipients(s);
      const userIds = s.userIds ?? [];
      const pick = (k: NotifyRecipient, on: boolean) => {
        const next = on ? [...new Set([...who, k])] : who.filter((x) => x !== k);
        // Typing WhatsApp numbers needs WhatsApp on.
        const channel = k === "phones" && on && (s.channel ?? "email") === "email" ? { channel: "both" as const } : {};
        onChange({ ...channel, recipients: next, to: next.length === 1 && next[0] === "emails" ? "emails" : "admins" });
      };
      const toggleUser = (id: string, on: boolean) => onChange({ userIds: on ? [...new Set([...userIds, id])] : userIds.filter((x) => x !== id) });
      const choices: { key: NotifyRecipient; label: string; hint?: string }[] = [
        { key: "admins", label: "The account's admins" },
        { key: "host", label: "The appointment's host", hint: "the assigned closer, round robin included" },
        { key: "owner", label: "The contact's owner" },
        { key: "members", label: "These team members" },
        { key: "emails", label: "These email addresses" },
        { key: "phones", label: "These WhatsApp numbers" },
      ];
      const onWhatsApp = (s.channel ?? "email") !== "email";
      return (
        <div className={cn(box, "space-y-3")} onFocusCapture={(e) => ([f("em"), f("ph")].includes((e.target as HTMLElement).id) ? undefined : rememberTextField(lastText)(e))}>
          <fieldset>
            <legend className="text-sm font-medium">Send to</legend>
            <div className="mt-1 grid gap-1.5 sm:grid-cols-2">
              {choices.map((c) => (
                <label key={c.key} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={who.includes(c.key)} disabled={disabled} onChange={(e) => pick(c.key, e.target.checked)} />
                  <span>
                    {c.label}
                    {c.hint ? <span className="text-muted"> ({c.hint})</span> : null}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          {who.includes("members") ? (
            <div>
              <Label>Team members</Label>
              {options.people.length === 0 ? <p className="text-sm text-muted">Nobody on this account&apos;s team yet.</p> : null}
              <div className="mt-1 grid gap-1.5 sm:grid-cols-2">
                {options.people.map((p) => (
                  <div key={p.id} className="flex flex-wrap items-center gap-x-2">
                    <label className="flex items-center gap-2 text-sm">
                      <input type="checkbox" checked={userIds.includes(p.id)} disabled={disabled} onChange={(e) => toggleUser(p.id, e.target.checked)} />
                      {p.name}
                    </label>
                    {onWhatsApp ? <TeamPhone agencyId={options.agencyId} subAccountId={options.subAccountId} userId={p.id} name={p.name} info={disabled && options.teamPhones[p.id] ? { ...options.teamPhones[p.id]!, canEdit: false } : options.teamPhones[p.id]} /> : null}
                  </div>
                ))}
                {userIds.filter((id) => !options.people.some((p) => p.id === id)).map((id) => (
                  <label key={id} className="flex items-center gap-2 text-sm text-muted">
                    <input type="checkbox" checked disabled={disabled} onChange={() => toggleUser(id, false)} />
                    Someone no longer on the team
                  </label>
                ))}
              </div>
            </div>
          ) : null}
          {who.includes("emails") ? <div><Label htmlFor={f("em")}>Emails</Label><Input id={f("em")} value={s.emails} disabled={disabled} placeholder="sales@yourclinic.in, owner@yourclinic.in" onChange={(e) => onChange({ emails: e.target.value })} /></div> : null}
          {who.includes("phones") ? (
            <div>
              <Label htmlFor={f("ph")} hint="with the country code, separated by commas">WhatsApp numbers</Label>
              <Input id={f("ph")} value={s.phones ?? ""} disabled={disabled} placeholder="+91 98765 43210, +91 98111 22333" onChange={(e) => onChange({ phones: e.target.value })} />
            </div>
          ) : null}
          <div className="w-56">
            <Label htmlFor={f("ch")}>Send by</Label>
            <Select id={f("ch")} value={s.channel ?? "email"} disabled={disabled} onChange={(e) => onChange({ channel: e.target.value as "email" })}>
              <option value="email">Email</option>
              <option value="whatsapp">WhatsApp</option>
              <option value="both">Email and WhatsApp</option>
            </Select>
          </div>
          {onWhatsApp ? <NotifyWhatsApp step={s} who={who} lines={options.waLines} people={options.people} phones={options.teamPhones} templates={options.templates} subAccountId={options.subAccountId} disabled={disabled} onChange={onChange} /> : null}
          <div>
            <Label htmlFor={f("sub")} hint={s.channel === "whatsapp" ? "WhatsApp messages have no subject: this is the name in the run's log" : undefined}>Subject</Label>
            <Input id={f("sub")} value={s.subject} disabled={disabled} onChange={(e) => onChange({ subject: e.target.value })} />
          </div>
          <div>
            <Label htmlFor={f("body")} hint={onWhatsApp && s.template && (s.whatsappVia === "api" || s.whatsappBackup === "api") ? "for email and WhatsApp (QR); the official API sends the template" : undefined}>Message</Label>
            <Textarea id={f("body")} rows={3} value={s.body} disabled={disabled} onChange={(e) => onChange({ body: e.target.value })} />
          </div>
          <InsertFieldMenu groups={[...notifyTeamMergeFields, ...mergeFields]} disabled={disabled} target={() => (lastText.current?.isConnected ? lastText.current : (document.getElementById(f("body")) as HTMLTextAreaElement | null))} />
          <LibraryLinkPicker disabled={disabled} target={() => document.getElementById(f("body"))} ariaLabel="Library file link" />
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={s.includeLead ?? false} disabled={disabled} onChange={(e) => onChange({ includeLead: e.target.checked })} />
            Include the lead&apos;s details (name, email, phone, their latest form answers and the appointment)
          </label>
          <p className="text-xs text-muted">
            Each person gets one message, with a link to the contact. Anyone without an email (or, for WhatsApp, a phone number) is skipped and named in the run&apos;s log. Merge fields work, including {"{{recipient.first_name}}"} (the team member it goes to), {"{{appointment.date}}"}, {"{{appointment.time}}"} (in the host&apos;s time zone from My profile, else the calendar&apos;s), {"{{appointment.calendar_name}}"}, {"{{appointment.meeting_link}}"}, {"{{appointment.host_name}}"} and {"{{form.answers}}"}.
          </p>
        </div>
      );
    }
    case "create_opportunity": {
      const pipeline = options.pipelines.find((p) => p.id === s.pipelineId);
      return (
        <div className={cn(box, "grid gap-3 sm:grid-cols-2")}>
          <div>
            <Label htmlFor={f("pipeline")}>Pipeline</Label>
            <Select id={f("pipeline")} value={s.pipelineId} disabled={disabled} onChange={(e) => onChange({ pipelineId: e.target.value, stageId: options.pipelines.find((p) => p.id === e.target.value)?.stages[0]?.id ?? "" })}>
              <option value="">Choose…</option>
              {options.pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          </div>
          <div>
            <Label htmlFor={f("stage")}>Stage</Label>
            <Select id={f("stage")} value={s.stageId} disabled={disabled || !pipeline} onChange={(e) => onChange({ stageId: e.target.value })}>
              <option value="">Choose…</option>
              {pipeline?.stages.map((st) => <option key={st.id} value={st.id}>{st.name}</option>)}
            </Select>
          </div>
          <div><Label htmlFor={f("title")}>Deal name</Label><Input id={f("title")} value={s.title} disabled={disabled} onChange={(e) => onChange({ title: e.target.value })} /></div>
          <div><Label htmlFor={f("val")}>Value</Label><Input id={f("val")} type="number" min={0} value={s.value} disabled={disabled} onChange={(e) => onChange({ value: Number(e.target.value) })} /></div>
        </div>
      );
    }
  }
}

/** Opens the email designer for a "Send email" step (keeps the text version in `body`). */
function EmailDesignDialog({ subAccountId, step, fields, disabled, onChange }: { subAccountId: string; step: Extract<SimpleStep, { type: "send_email" }>; fields?: MergeFieldGroup[]; disabled?: boolean; onChange: (p: Partial<SimpleStep>) => void }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<EmailDesign>(step.design ?? { ...emptyEmailDesign(), blocks: step.body.trim() ? [{ id: "t0", type: "text", text: step.body.trim(), align: "left" }] : emptyEmailDesign().blocks });
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (o) setDraft(step.design ?? { ...emptyEmailDesign(), blocks: step.body.trim() ? [{ id: "t0", type: "text", text: step.body.trim(), align: "left" }] : emptyEmailDesign().blocks });
        setOpen(o);
      }}
      extraWide
      title="Design email"
      description={`Subject: ${step.subject}`}
      trigger={<Button type="button" size="sm" variant="secondary" disabled={disabled}>{step.design ? "Edit design" : "Design email…"}</Button>}
    >
      <EmailDesigner value={draft} onChange={setDraft} subject={step.subject} fields={fields} templates={{ subAccountId, onSubject: (subject) => onChange({ subject } as Partial<SimpleStep>), onTemplate: (templateId) => onChange({ templateId } as Partial<SimpleStep>) }} ai={{ subAccountId, onSubject: (subject) => onChange({ subject } as Partial<SimpleStep>) }} />
      <div className="mt-4 flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
        <Button
          type="button"
          onClick={() => {
            onChange({ design: draft, body: renderEmailText(draft) || "(designed email)" } as Partial<SimpleStep>);
            setOpen(false);
          }}
        >
          Use this design
        </Button>
      </div>
    </Dialog>
  );
}

type SocialTrigger = Extract<WorkflowTrigger, { type: "social_comment" | "social_comment_keyword" | "social_dm" | "instagram_story" }>;

/** Platform / account / post / keyword pickers for the Facebook and Instagram triggers. Empty = any. */
function SocialTriggerFields({ trigger, options, disabled, onChange }: { trigger: SocialTrigger; options: Options; disabled: boolean; onChange: (t: WorkflowTrigger) => void }) {
  const [postId, setPostId] = useState("");
  const [keyword, setKeyword] = useState("");
  const platform = trigger.type === "instagram_story" ? "instagram" : trigger.platform;
  const accounts = options.socialAccounts.filter((a) => !platform || a.platform === platform);
  const hasPosts = trigger.type === "social_comment" || trigger.type === "social_comment_keyword";
  const postIds = hasPosts ? trigger.postIds : [];
  const posts = options.socialPosts.filter((p) => !trigger.accountId || p.accountId === trigger.accountId);
  const addPost = (id: string) => {
    const v = id.trim();
    if (!hasPosts || !/^[0-9_]{1,100}$/.test(v) || postIds.includes(v) || postIds.length >= 50) return;
    onChange({ ...trigger, postIds: [...postIds, v] });
  };
  const keywords = trigger.type === "social_comment_keyword" ? trigger.keywords : [];
  const addKeyword = () => {
    const v = keyword.trim();
    if (trigger.type !== "social_comment_keyword" || !v || keywords.some((k) => k.toLowerCase() === v.toLowerCase()) || keywords.length >= 20) return;
    onChange({ ...trigger, keywords: [...keywords, v.slice(0, 100)] });
    setKeyword("");
  };
  const label = (id: string) => options.socialPosts.find((p) => p.id === id)?.label ?? id;
  return (
    <>
      {trigger.type !== "instagram_story" ? (
        <div>
          <Label htmlFor="trig-platform">Platform</Label>
          <Select id="trig-platform" value={trigger.platform ?? ""} disabled={disabled} onChange={(e) => onChange({ ...trigger, platform: (e.target.value || null) as "facebook" | null, accountId: null })}>
            <option value="">Facebook or Instagram</option>
            <option value="facebook">Facebook</option>
            <option value="instagram">Instagram</option>
          </Select>
        </div>
      ) : null}
      <div>
        <Label htmlFor="trig-account">Account</Label>
        <Select id="trig-account" value={trigger.accountId ?? ""} disabled={disabled} onChange={(e) => onChange({ ...trigger, accountId: e.target.value || null })}>
          <option value="">Any connected account</option>
          {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          {trigger.accountId && !accounts.some((a) => a.id === trigger.accountId) ? <option value={trigger.accountId}>Disconnected account</option> : null}
        </Select>
        {options.socialAccounts.length === 0 ? <p className="mt-1 text-xs text-muted">Connect a Facebook Page in Social planner → Accounts first.</p> : null}
      </div>
      {trigger.type === "instagram_story" ? (
        <div>
          <Label htmlFor="trig-story">Which</Label>
          <Select id="trig-story" value={trigger.kind ?? ""} disabled={disabled} onChange={(e) => onChange({ ...trigger, kind: (e.target.value || null) as "story_reply" | null })}>
            <option value="">Story replies and mentions</option>
            <option value="story_reply">Replies to our story</option>
            <option value="story_mention">Mentions of us in their story</option>
          </Select>
        </div>
      ) : null}
      {trigger.type === "social_comment_keyword" ? (
        <div className="sm:col-span-2">
          <Label htmlFor="trig-kw" hint="any of them, not case sensitive">Keywords</Label>
          <div className="flex flex-wrap items-center gap-2">
            {keywords.map((k) => (
              <span key={k} className="inline-flex items-center gap-1 rounded-full border border-brand bg-brand/10 px-3 py-1 text-sm text-brand">
                {k}
                {!disabled ? <button type="button" aria-label={`Remove ${k}`} onClick={() => onChange({ ...trigger, keywords: keywords.filter((x) => x !== k) })}>×</button> : null}
              </span>
            ))}
            <Input id="trig-kw" className="h-8 max-w-48" value={keyword} disabled={disabled} placeholder="e.g. price" onChange={(e) => setKeyword(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addKeyword(); } }} />
            <Button type="button" size="sm" variant="secondary" disabled={disabled || !keyword.trim()} onClick={addKeyword}>Add</Button>
          </div>
        </div>
      ) : null}
      {hasPosts ? (
        <div className="sm:col-span-2">
          <Label htmlFor="trig-post" hint={postIds.length ? `Any of the ${postIds.length} picked` : "Any post. Pick posts to narrow it."}>Posts</Label>
          <div className="flex flex-wrap items-center gap-2">
            {postIds.map((id) => (
              <span key={id} className="inline-flex max-w-full items-center gap-1 rounded-full border border-brand bg-brand/10 px-3 py-1 text-sm text-brand">
                <span className="truncate">{label(id)}</span>
                {!disabled ? <button type="button" aria-label="Remove post" onClick={() => onChange({ ...trigger, postIds: postIds.filter((x) => x !== id) })}>×</button> : null}
              </span>
            ))}
          </div>
          <div className="mt-2 flex flex-wrap gap-2">
            {posts.length ? (
              <Select aria-label="Pick a post" className="max-w-sm" value="" disabled={disabled} onChange={(e) => addPost(e.target.value)}>
                <option value="">Pick a post from the planner…</option>
                {posts.filter((p) => !postIds.includes(p.id)).map((p) => <option key={`${p.accountId}-${p.id}`} value={p.id}>{p.label}</option>)}
              </Select>
            ) : null}
            <Input id="trig-post" className="h-9 max-w-48" value={postId} disabled={disabled} placeholder="or a post id" onChange={(e) => setPostId(e.target.value)} />
            <Button type="button" size="sm" variant="secondary" disabled={disabled || !/^[0-9_]{1,100}$/.test(postId.trim())} onClick={() => { addPost(postId); setPostId(""); }}>Add</Button>
          </div>
          <p className="mt-1 text-xs text-muted">Post ids are the numbers in the post&apos;s Meta id (Facebook: PageId_PostId). Posts made outside the planner can be added by id.</p>
        </div>
      ) : null}
      <p className="text-xs text-muted sm:col-span-2">
        {trigger.type === "social_dm" || trigger.type === "instagram_story"
          ? "The contact is matched by their Facebook / Instagram id, or added as a new contact. Reply with the DM step within 24 hours."
          : "The commenter is matched by their Facebook / Instagram id, or added as a new contact. Use the reply and private reply steps to answer the comment."}
      </p>
    </>
  );
}

/** "Facebook lead form submitted": the Page and the forms (empty = any). Forms that already sent leads can be picked. */
function LeadFormTriggerFields({ trigger, options, disabled, onChange }: { trigger: Extract<WorkflowTrigger, { type: "facebook_lead_form" }>; options: Options; disabled: boolean; onChange: (t: WorkflowTrigger) => void }) {
  const [formId, setFormId] = useState("");
  const pages = options.socialAccounts.filter((a) => a.platform === "facebook");
  const forms = options.leadForms.filter((f) => !trigger.accountId || f.accountId === trigger.accountId);
  const add = (id: string) => {
    const v = id.trim();
    if (!/^[0-9]{1,30}$/.test(v) || trigger.formIds.includes(v) || trigger.formIds.length >= 50) return;
    onChange({ ...trigger, formIds: [...trigger.formIds, v] });
  };
  const label = (id: string) => options.leadForms.find((f) => f.id === id)?.name ?? `Form ${id}`;
  return (
    <>
      <div>
        <Label htmlFor="trig-lead-page">Facebook Page</Label>
        <Select id="trig-lead-page" value={trigger.accountId ?? ""} disabled={disabled} onChange={(e) => onChange({ ...trigger, accountId: e.target.value || null })}>
          <option value="">Any connected Page</option>
          {pages.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          {trigger.accountId && !pages.some((a) => a.id === trigger.accountId) ? <option value={trigger.accountId}>Disconnected Page</option> : null}
        </Select>
        {pages.length === 0 ? <p className="mt-1 text-xs text-muted">Connect a Facebook Page in Social planner → Accounts first.</p> : null}
      </div>
      <div className="sm:col-span-2">
        <Label htmlFor="trig-lead-form" hint={trigger.formIds.length ? `Any of the ${trigger.formIds.length} picked` : "Any form. Pick forms to narrow it."}>Lead forms</Label>
        <div className="flex flex-wrap items-center gap-2">
          {trigger.formIds.map((id) => (
            <span key={id} className="inline-flex max-w-full items-center gap-1 rounded-full border border-brand bg-brand/10 px-3 py-1 text-sm text-brand">
              <span className="truncate">{label(id)}</span>
              {!disabled ? <button type="button" aria-label={`Remove ${label(id)}`} onClick={() => onChange({ ...trigger, formIds: trigger.formIds.filter((x) => x !== id) })}>×</button> : null}
            </span>
          ))}
        </div>
        <div className="mt-2 flex flex-wrap gap-2">
          {forms.length ? (
            <Select aria-label="Pick a lead form" className="max-w-sm" value="" disabled={disabled} onChange={(e) => add(e.target.value)}>
              <option value="">Pick a form that sent leads…</option>
              {forms.filter((f) => !trigger.formIds.includes(f.id)).map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </Select>
          ) : null}
          <Input id="trig-lead-form" className="h-9 max-w-48" value={formId} disabled={disabled} placeholder="or a form id" onChange={(e) => setFormId(e.target.value)} />
          <Button type="button" size="sm" variant="secondary" disabled={disabled || !/^[0-9]{1,30}$/.test(formId.trim())} onClick={() => { add(formId); setFormId(""); }}>Add</Button>
        </div>
      </div>
      <p className="text-xs text-muted sm:col-span-2">
        The contact is matched by email or phone, or added. Answers whose question key matches one of your contact fields fill it; every answer is saved in a note on the contact. The form id is in Meta&apos;s Instant Forms library (Publishing tools → Forms).
      </p>
    </>
  );
}

/** "Contact changed" trigger: the field to watch and, optionally, the new value it must get. */
function ContactChangedFields({ trigger, options, disabled, onChange }: { trigger: Extract<WorkflowTrigger, { type: "contact_changed" }>; options: Options; disabled: boolean; onChange: (t: WorkflowTrigger) => void }) {
  const custom = options.contactFields.find((c) => c.id === trigger.field);
  const known = trigger.field in CHANGE_FIELDS || Boolean(custom);
  const choices = trigger.field === "owner_user_id" ? options.people : custom?.type === "checkbox" ? [{ id: "yes", name: "Ticked" }, { id: "no", name: "Not ticked" }] : custom && (custom.type === "select" || custom.type === "radio" || custom.type === "multi_select") ? custom.options.map((o) => ({ id: o, name: o })) : null;
  return (
    <>
      <div>
        <Label htmlFor="trig-change-field">Field</Label>
        <Select id="trig-change-field" value={trigger.field} disabled={disabled} onChange={(e) => onChange({ ...trigger, field: e.target.value, value: null })}>
          <optgroup label="Contact">
            {Object.entries(CHANGE_FIELDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </optgroup>
          {options.contactFields.length ? (
            <optgroup label="Custom fields">
              {options.contactFields.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </optgroup>
          ) : null}
          {!known ? <option value={trigger.field}>{trigger.field} (not found)</option> : null}
        </Select>
      </div>
      <div>
        <Label htmlFor="trig-change-value" hint="optional">Only when the new value is</Label>
        {choices ? (
          <Select id="trig-change-value" value={trigger.value ?? ""} disabled={disabled} onChange={(e) => onChange({ ...trigger, value: e.target.value || null })}>
            <option value="">Any new value</option>
            {choices.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            {trigger.value && !choices.some((c) => c.id === trigger.value) ? <option value={trigger.value}>{trigger.value} (not found)</option> : null}
          </Select>
        ) : (
          <Input id="trig-change-value" value={trigger.value ?? ""} maxLength={200} disabled={disabled} placeholder="Any new value" onChange={(e) => onChange({ ...trigger, value: e.target.value || null })} />
        )}
      </div>
      <p className="w-full text-xs text-muted">Runs when the field changes on an existing contact (by the team, an import, a form, the AI connector or another automation), not when a contact is created. Someone already in this automation isn&apos;t added again until their run ends.</p>
    </>
  );
}

type EmailEventTrigger = Extract<WorkflowTrigger, { type: "email_event" }>;

/**
 * "Email opened or link clicked": which emails count (GHL's email event filters). Any email, a broadcast, an
 * automation's email (one "Send email" step of an email sequence, or any of its emails) or an email template. The
 * lists can be searched by name. This automation's own emails come from the steps on screen.
 */
function EmailEventFields({ trigger, options, workflow, disabled, onChange }: { trigger: EmailEventTrigger; options: Options; workflow: { id: string; name: string; steps: WorkflowStep[] }; disabled: boolean; onChange: (t: EmailEventTrigger) => void }) {
  const source = emailEventSource(trigger);
  const set = (patch: Partial<EmailEventTrigger>) => onChange({ ...trigger, source, ...patch });
  const automations = [
    { id: workflow.id, name: `${workflow.name || "This automation"} (this one)`, emails: emailSteps(workflow.steps) },
    ...options.workflowEmails.filter((w) => w.id !== workflow.id),
  ];
  let picker: { label: string; value: string; options: PickerOption[]; pick: (v: string) => void; placeholder: string } | null = null;
  if (source === "broadcast") {
    picker = {
      label: "Broadcast",
      value: trigger.broadcastId ?? "",
      options: [{ value: "", label: "Any broadcast" }, ...options.broadcasts.map((b) => ({ value: b.id, label: b.name }))],
      pick: (v) => set({ broadcastId: v || null }),
      placeholder: "Any broadcast",
    };
  } else if (source === "workflow") {
    const opts: PickerOption[] = automations
      .filter((w) => w.emails.length || w.id === trigger.workflowId)
      .flatMap((w) => [
        { value: `${w.id}|`, label: "Any email in it", group: w.name },
        ...w.emails.map((m) => ({ value: `${w.id}|${m.stepId}`, label: m.label, group: w.name })),
      ]);
    const value = trigger.workflowId ? `${trigger.workflowId}|${trigger.stepId ?? ""}` : "";
    if (value && !opts.some((o) => o.value === value)) opts.unshift({ value, label: "An email that was removed", group: automations.find((w) => w.id === trigger.workflowId)?.name ?? "Deleted automation" });
    picker = {
      label: "Automation email",
      value,
      options: opts,
      pick: (v) => {
        const [workflowId, stepId] = v.split("|");
        set({ workflowId: workflowId || null, stepId: stepId || null });
      },
      placeholder: opts.length ? "Choose the automation and email…" : "No automation sends an email yet",
    };
  } else if (source === "template") {
    picker = {
      label: "Email template",
      value: trigger.templateId ?? "",
      options: options.emailTemplates.map((t) => ({ value: t.id, label: t.name })),
      pick: (v) => set({ templateId: v || null }),
      placeholder: options.emailTemplates.length ? "Choose the template…" : "No saved email templates yet",
    };
  }
  return (
    <>
      <div>
        <Label htmlFor="trig-email-source">Which email</Label>
        <Select id="trig-email-source" value={source} disabled={disabled} onChange={(e) => onChange({ type: "email_event", event: trigger.event, source: e.target.value as EmailSource, broadcastId: null, workflowId: null, stepId: null, templateId: null })}>
          {(Object.keys(EMAIL_SOURCES) as EmailSource[]).map((k) => <option key={k} value={k}>{EMAIL_SOURCES[k]}</option>)}
        </Select>
      </div>
      {picker ? (
        <div className="min-w-64">
          <Label htmlFor="trig-email-pick">{picker.label}</Label>
          <SearchPicker id="trig-email-pick" value={picker.value} options={picker.options} onChange={picker.pick} placeholder={picker.placeholder} disabled={disabled} searchLabel={`Search ${picker.label.toLowerCase()}s`} />
        </div>
      ) : null}
      {source === "template" ? <p className="w-full text-xs text-muted">Counts emails whose design started from this template (“Start from a template” in a broadcast or a “Send email” step).</p> : null}
    </>
  );
}

/** Keyword chips with an input (up to 20, no repeats in any case). */
function KeywordList({ id, label = "Keywords", keywords, disabled, hint, placeholder, onChange }: { id: string; label?: string; keywords: string[]; disabled: boolean; hint: string; placeholder: string; onChange: (k: string[]) => void }) {
  const [value, setValue] = useState("");
  const add = () => {
    const v = value.trim().slice(0, 100);
    if (!v || keywords.length >= 20 || keywords.some((k) => k.toLowerCase() === v.toLowerCase())) return;
    onChange([...keywords, v]);
    setValue("");
  };
  return (
    <div className="sm:col-span-2">
      <Label htmlFor={id} hint={hint}>{label}</Label>
      <div className="flex flex-wrap items-center gap-2">
        {keywords.map((k) => (
          <span key={k} className="inline-flex items-center gap-1 rounded-full border border-brand bg-brand/10 px-3 py-1 text-sm text-brand">
            {k}
            {!disabled ? <button type="button" aria-label={`Remove ${k}`} onClick={() => onChange(keywords.filter((x) => x !== k))}>×</button> : null}
          </span>
        ))}
        <Input id={id} className="h-8 max-w-48" value={value} disabled={disabled} placeholder={placeholder} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} />
        <Button type="button" size="sm" variant="secondary" disabled={disabled || !value.trim()} onClick={add}>Add</Button>
      </div>
    </div>
  );
}

/** "Custom object record" trigger: which object, added or changed, and (for changes) which field. */
function ObjectRecordFields({ trigger, options, disabled, onChange }: { trigger: Extract<WorkflowTrigger, { type: "object_record" }>; options: Options; disabled: boolean; onChange: (t: WorkflowTrigger) => void }) {
  const object = options.objects.find((o) => o.id === trigger.objectId);
  const fields = object ? [{ id: "$name", name: object.primaryLabel }, ...object.fields] : [];
  return (
    <>
      <div>
        <Label htmlFor="trig-object">Object</Label>
        <Select id="trig-object" value={trigger.objectId ?? ""} disabled={disabled} onChange={(e) => onChange({ ...trigger, objectId: e.target.value || null, field: null })}>
          <option value="">Any custom object</option>
          {options.objects.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          {trigger.objectId && !object ? <option value={trigger.objectId}>Deleted object</option> : null}
        </Select>
      </div>
      <div>
        <Label htmlFor="trig-object-event">When</Label>
        <Select id="trig-object-event" value={trigger.event} disabled={disabled} onChange={(e) => onChange({ ...trigger, event: e.target.value === "changed" ? "changed" : "added", field: null })}>
          <option value="added">A record is added to the contact</option>
          <option value="changed">A record of the contact changes</option>
        </Select>
      </div>
      {trigger.event === "changed" && object ? (
        <div>
          <Label htmlFor="trig-object-field">Field</Label>
          <Select id="trig-object-field" value={trigger.field ?? ""} disabled={disabled} onChange={(e) => onChange({ ...trigger, field: e.target.value || null })}>
            <option value="">Any field</option>
            {fields.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            {trigger.field && !fields.some((f) => f.id === trigger.field) ? <option value={trigger.field}>A removed field</option> : null}
          </Select>
        </div>
      ) : null}
      <p className="w-full text-xs text-muted sm:col-span-2">
        {trigger.event === "added"
          ? "Starts when a record is linked to a contact: added on the contact page or the record's page, or imported with a contact email or phone column."
          : "Starts for every contact linked to the record when its values change (by the team or the AI connector)."}{" "}
        {options.objects.length === 0 ? "Add a custom object first (Contacts → Objects). " : null}
        Steps can use {"{{record.name}}"}, {"{{record.object}}"} and {"{{record.<field key>}}"}.
      </p>
    </>
  );
}
