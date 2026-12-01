"use client";

import { describeStep, EXIT_GOALS, isWebinarTrigger, newStep, STEP_TYPES, STOP_CONDITIONS, TRIGGER_TYPES, type ExitGoal, type StepType, type TriggerType, type WorkflowStep, type WorkflowTrigger } from "@asr/core/workflow-schema";
import { ArrowDown, ArrowUp, Check, Loader2, Plus, Trash2, Zap } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, Button, Card, CardBody, CardHeader, Input, Label, Select, Textarea } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { Dialog, DropdownItem, DropdownMenu } from "@/components/ui/overlay";
import { cancelEnrollmentAction, deleteWorkflowAction, saveWorkflowAction, setWorkflowStatusAction } from "../actions";

type Opt = { id: string; name: string };
type Options = { forms: Opt[]; calendars: Opt[]; products: Opt[]; courses: Opt[]; communities: Opt[]; webinars: Opt[]; whatsapp: ("qr" | "api")[]; pipelines: (Opt & { stages: Opt[] })[] };
type Progress = {
  perStep: Record<number, number>;
  totals: Record<string, number>;
  recent: { id: string; kind: string; detail: string | null; createdAt: string; contactId: string; contactName: string; enrollmentId: string }[];
};
const newId = () => Math.random().toString(16).slice(2, 10);
const TIME = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const KIND_TONE: Record<string, "success" | "warning" | "danger" | "neutral" | "brand"> = { goal: "success", stopped: "neutral", completed: "success", failed: "danger", send_failed: "warning", skipped: "warning", waiting: "brand", cancelled: "neutral" };

export function WorkflowBuilder({ subAccountId, workflow, canEdit, progress, options }: { subAccountId: string; workflow: { id: string; name: string; status: string; trigger: WorkflowTrigger; steps: WorkflowStep[]; exitOn: ExitGoal[] }; canEdit: boolean; progress: Progress; options: Options }) {
  const [name, setName] = useState(workflow.name);
  const [trigger, setTrigger] = useState<WorkflowTrigger>(workflow.trigger);
  const [steps, setSteps] = useState<WorkflowStep[]>(workflow.steps);
  const [exitOn, setExitOn] = useState<ExitGoal[]>(workflow.exitOn);
  const [status, setStatus] = useState(workflow.status);
  const [dirty, setDirty] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [pending, start] = useTransition();
  const touch = () => setDirty(true);
  const update = (id: string, patch: Partial<WorkflowStep>) => {
    setSteps((s) => s.map((x) => (x.id === id ? ({ ...x, ...patch } as WorkflowStep) : x)));
    touch();
  };
  const move = (i: number, d: -1 | 1) => {
    const next = [...steps];
    const [x] = next.splice(i, 1);
    next.splice(i + d, 0, x!);
    setSteps(next);
    touch();
  };
  const save = () =>
    start(async () => {
      const res = await saveWorkflowAction(subAccountId, workflow.id, { name, trigger, steps, exitOn });
      if (!res.ok) return void toast.error(res.error);
      setDirty(false);
      toast.success("Workflow saved.");
    });
  const toggle = () =>
    start(async () => {
      if (dirty) {
        const saved = await saveWorkflowAction(subAccountId, workflow.id, { name, trigger, steps, exitOn });
        if (!saved.ok) return void toast.error(saved.error);
        setDirty(false);
      }
      const next = status === "active" ? "paused" : "active";
      const res = await setWorkflowStatusAction(subAccountId, workflow.id, next);
      if (!res.ok) return void toast.error(res.error);
      setStatus(next);
      toast.success(next === "active" ? "Workflow is on. New events will enroll contacts." : "Paused. Contacts already in it wait until you turn it back on.");
    });

  const setTriggerType = (type: TriggerType) => {
    setTrigger(type === "form_submitted" ? { type, formId: null } : type === "appointment_booked" ? { type, calendarId: null } : type === "order_paid" ? { type, productId: null } : type === "tag_added" ? { type, tag: "" } : isWebinarTrigger(type) ? { type, webinarId: null } : { type });
    touch();
  };
  const refSelect = (label: string, value: string | null, items: Opt[], set: (v: string | null) => void, any: string) => (
    <div>
      <Label>{label}</Label>
      <Select value={value ?? ""} disabled={!canEdit} onChange={(e) => { set(e.target.value || null); touch(); }}>
        <option value="">{any}</option>
        {items.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
      </Select>
    </div>
  );

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <Input value={name} disabled={!canEdit} onChange={(e) => { setName(e.target.value); touch(); }} aria-label="Workflow name" className="h-10 max-w-sm text-base font-semibold" />
        {status === "active" ? <Badge tone="success">On</Badge> : status === "paused" ? <Badge tone="warning">Paused</Badge> : <Badge>Draft</Badge>}
        {canEdit ? (
          <div className="ml-auto flex gap-2">
            <Button size="sm" variant="ghost" className="text-danger" onClick={() => setConfirmDelete(true)}><Trash2 /> Delete</Button>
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
              <div>
                <Label>Trigger</Label>
                <Select value={trigger.type} disabled={!canEdit} onChange={(e) => setTriggerType(e.target.value as TriggerType)} aria-label="Trigger">
                  {Object.entries(TRIGGER_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </Select>
              </div>
              {trigger.type === "form_submitted" ? refSelect("Form", trigger.formId, options.forms, (v) => setTrigger({ ...trigger, formId: v }), "Any form") : null}
              {trigger.type === "appointment_booked" ? refSelect("Calendar", trigger.calendarId, options.calendars, (v) => setTrigger({ ...trigger, calendarId: v }), "Any calendar") : null}
              {trigger.type === "order_paid" ? refSelect("Product", trigger.productId, options.products, (v) => setTrigger({ ...trigger, productId: v }), "Any product") : null}
              {"webinarId" in trigger ? refSelect("Webinar", trigger.webinarId, options.webinars, (v) => setTrigger({ ...trigger, webinarId: v } as typeof trigger), "Any webinar") : null}
              {trigger.type === "tag_added" ? (
                <div>
                  <Label htmlFor="trig-tag">Tag</Label>
                  <Input id="trig-tag" value={trigger.tag} disabled={!canEdit} onChange={(e) => { setTrigger({ ...trigger, tag: e.target.value }); touch(); }} placeholder="e.g. hot-lead" />
                </div>
              ) : null}
            </CardBody>
          </Card>

          {steps.map((s, i) => (
            <Card key={s.id} className={cn(open === s.id && "ring-2 ring-brand/40")}>
              <div className="flex items-center gap-2 px-5 py-3">
                <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-brand/10 text-xs font-semibold text-brand">{i + 1}</span>
                <button type="button" onClick={() => setOpen(open === s.id ? null : s.id)} className="min-w-0 flex-1 text-left">
                  <p className="truncate text-sm font-medium text-ink">{describeStep(s)}</p>
                  <p className="text-xs text-muted">{STEP_TYPES[s.type]}{progress.perStep[i + 1] && s.type === "wait" ? ` · ${progress.perStep[i + 1]} waiting here` : ""}</p>
                </button>
                {canEdit ? (
                  <>
                    <IconBtn label="Move up" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp /></IconBtn>
                    <IconBtn label="Move down" disabled={i === steps.length - 1} onClick={() => move(i, 1)}><ArrowDown /></IconBtn>
                    <IconBtn label="Remove step" onClick={() => { setSteps(steps.filter((x) => x.id !== s.id)); touch(); }}><Trash2 /></IconBtn>
                  </>
                ) : null}
              </div>
              {open === s.id ? <StepEditor step={s} options={options} disabled={!canEdit} onChange={(p) => update(s.id, p)} /> : null}
            </Card>
          ))}
          {canEdit ? (
            <DropdownMenu trigger={<Button variant="secondary" className="w-full"><Plus /> Add step</Button>}>
              {(Object.keys(STEP_TYPES) as StepType[])
                .filter((k) => k !== "send_whatsapp_template") // now part of "Send WhatsApp message" (WhatsApp API → template)
                .map((k) => (
                  <DropdownItem
                    key={k}
                    onSelect={() => {
                      let st = newStep(k, newId());
                      if (st.type === "send_whatsapp" && options.whatsapp.includes("api") && !options.whatsapp.includes("qr")) st = { ...st, channel: "api" };
                      setSteps([...steps, st]);
                      setOpen(st.id);
                      touch();
                    }}
                  >
                    {STEP_TYPES[k]}
                  </DropdownItem>
                ))}
            </DropdownMenu>
          ) : null}
          <Card>
            <CardHeader title="Stop early when…" description="End a contact's run as soon as they take action, so they don't get the rest of the sequence." />
            <CardBody className="space-y-2 text-sm">
              {(["appointment_booked", "order_paid", "replied"] as const).map((g) => (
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
            </CardBody>
          </Card>
          <p className="px-1 text-xs text-muted">Use merge tags like {"{{contact.first_name | there}}"}, {"{{location.name}}"} or {"{{custom_values.phone}}"} in messages.</p>
        </div>

        <Card className="h-fit lg:sticky lg:top-6">
          <CardHeader title="Activity" description={`${progress.totals.active ?? 0} in progress · ${progress.totals.completed ?? 0} completed${progress.totals.failed ? ` · ${progress.totals.failed} failed` : ""}`} />
          <ul className="max-h-[560px] divide-y divide-line overflow-y-auto">
            {progress.recent.length === 0 ? <li className="px-5 py-6 text-sm text-muted">Nothing yet. Turn the workflow on, and contacts appear here as they go through it.</li> : null}
            {progress.recent.map((r) => (
              <li key={r.id} className="px-5 py-2.5 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <a href={`/s/${subAccountId}/contacts/${r.contactId}`} className="truncate font-medium text-ink hover:underline">{r.contactName}</a>
                  <Badge tone={KIND_TONE[r.kind] ?? "neutral"}>{r.kind.replace("_", " ")}</Badge>
                </div>
                <p className="truncate text-xs text-muted" title={r.detail ?? ""}>{r.detail} · {TIME.format(new Date(r.createdAt))}</p>
                {canEdit && r.kind === "waiting" ? (
                  <ActionForm action={cancelEnrollmentAction.bind(null, subAccountId, workflow.id, r.enrollmentId)}>
                    <SubmitButton variant="ghost" size="sm" className="-ml-2 h-6 text-xs text-muted">Stop for this contact</SubmitButton>
                  </ActionForm>
                ) : null}
              </li>
            ))}
          </ul>
        </Card>
      </div>

      <Dialog open={confirmDelete} onOpenChange={setConfirmDelete} title="Delete this workflow?" description="Contacts in it stop where they are. Messages already sent stay.">
        <ActionForm action={deleteWorkflowAction.bind(null, subAccountId, workflow.id)}>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setConfirmDelete(false)}>Cancel</Button>
            <SubmitButton variant="danger">Delete workflow</SubmitButton>
          </div>
        </ActionForm>
      </Dialog>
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

function StepEditor({ step: s, options, disabled, onChange }: { step: WorkflowStep; options: Options; disabled: boolean; onChange: (p: Partial<WorkflowStep>) => void }) {
  const box = "space-y-3 border-t border-line bg-surface-muted/50 px-5 py-4";
  const f = (id: string) => `${s.id}-${id}`;
  switch (s.type) {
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
    case "send_email":
      return (
        <div className={box}>
          <div><Label htmlFor={f("sub")}>Subject</Label><Input id={f("sub")} value={s.subject} disabled={disabled} onChange={(e) => onChange({ subject: e.target.value })} /></div>
          <div><Label htmlFor={f("body")}>Email</Label><Textarea id={f("body")} rows={6} value={s.body} disabled={disabled} onChange={(e) => onChange({ body: e.target.value })} /></div>
          <p className="text-xs text-muted">Sent from the email account connected under Conversations → Channels.</p>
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
            <>
              <div className="grid gap-3 sm:grid-cols-[1fr_120px]">
                <div>
                  <Label htmlFor={f("tpl")}>Approved template</Label>
                  <Input id={f("tpl")} value={s.template} disabled={disabled} placeholder="enquiry_thank_you" onChange={(e) => onChange({ template: e.target.value.trim() })} />
                </div>
                <div><Label htmlFor={f("lang")}>Language</Label><Input id={f("lang")} value={s.language} disabled={disabled} onChange={(e) => onChange({ language: e.target.value.trim() })} /></div>
              </div>
              <div>
                <Label htmlFor={f("params")} hint="one per line, in order: {{1}}, {{2}}…">Template variables</Label>
                <Textarea id={f("params")} rows={3} defaultValue={s.params.join("\n")} disabled={disabled} placeholder="{{contact.first_name}}" onBlur={(e) => onChange({ params: e.target.value.split("\n").map((x) => x.trim()).filter(Boolean) })} />
              </div>
              <p className="text-xs text-muted">Type the exact name of a template Meta has approved in WhatsApp Manager. Picking from your approved list here is coming next.</p>
            </>
          ) : (
            <>
              <div>
                <Label htmlFor={f("body")} hint="merge fields like {{contact.first_name}}">Message</Label>
                <Textarea id={f("body")} rows={4} value={s.body} disabled={disabled} onChange={(e) => onChange({ body: e.target.value })} />
              </div>
              {s.channel === "qr" ? (
                <p className="text-xs text-muted">Sent from the WhatsApp linked by QR under Conversations → Channels. No 24-hour limit, but keep it to messages people expect: WhatsApp can restrict numbers that send unsolicited messages.</p>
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
    case "grant_community":
      return (
        <div className={box}>
          <div className="max-w-sm">
            <Label>Community</Label>
            <Select value={s.communityId} disabled={disabled} onChange={(e) => onChange({ communityId: e.target.value })}>
              <option value="">Choose…</option>
              {options.communities.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </div>
        </div>
      );
    case "grant_course":
      return (
        <div className={box}>
          <div className="max-w-sm">
            <Label>Course</Label>
            <Select value={s.courseId} disabled={disabled} onChange={(e) => onChange({ courseId: e.target.value })}>
              <option value="">Choose…</option>
              {options.courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </div>
          <p className="text-xs text-muted">The contact can then sign in to the student portal with their email.</p>
        </div>
      );
    case "create_opportunity": {
      const pipeline = options.pipelines.find((p) => p.id === s.pipelineId);
      return (
        <div className={cn(box, "grid gap-3 sm:grid-cols-2")}>
          <div>
            <Label>Pipeline</Label>
            <Select value={s.pipelineId} disabled={disabled} onChange={(e) => onChange({ pipelineId: e.target.value, stageId: options.pipelines.find((p) => p.id === e.target.value)?.stages[0]?.id ?? "" })}>
              <option value="">Choose…</option>
              {options.pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          </div>
          <div>
            <Label>Stage</Label>
            <Select value={s.stageId} disabled={disabled || !pipeline} onChange={(e) => onChange({ stageId: e.target.value })}>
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
