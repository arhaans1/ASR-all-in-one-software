"use client";

import {
  fieldShown,
  INTAKE_SECTIONS,
  intakeProgress,
  sectionShown,
  type IntakeAnswers,
  type IntakeField,
  type IntakeSecretKind,
  type IntakeSection,
  type IntakeUpload,
  INTAKE_UPLOAD_KINDS,
} from "@asr/core/client-intake-form";
import { Check, CheckCircle2, Circle, Loader2, Lock, Plus, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Badge, Button, Card, Checkbox, Input, Label, Select, Textarea } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { IntakeUploads, type IntakeFileActions } from "./intake-uploads";

type Result<T> = { ok: true; data: T } | { ok?: false; error: string };
type SaveResult = { status: string; completion: number; ticked: string[]; note?: string };

const STEP_NAMES: Record<string, string> = {
  fill_worksheet: "Fill in the onboarding form",
  domain_access: "Share domain access",
  payment_gateway: "Share payment gateway details",
  meta_access: "Give Meta access",
  upload_logo: "Upload your logo",
  upload_images: "Upload your photos",
  upload_testimonials: "Upload testimonials",
};

const SAVE_DELAY = 900;

/**
 * The onboarding intake: sections that save themselves a moment after the client stops typing. Logins are typed into
 * their own boxes and sealed on save; they are never shown again, only "saved".
 */
export function IntakeForm({
  initial,
  onSaveSection,
  onSaveSecret,
  onConnectGateway,
  onSubmit,
  files,
  startStep,
}: {
  initial: { answers: IntakeAnswers; status: string; secretsSaved: { kind: IntakeSecretKind; updatedAt: string }[]; uploads: IntakeUpload[] };
  onSaveSection: (section: string, values: Record<string, unknown>) => Promise<Result<SaveResult>>;
  onSaveSecret: (kind: IntakeSecretKind, value: string) => Promise<Result<{ ticked: string[] }>>;
  onConnectGateway: (keyId: string, keySecret: string) => Promise<Result<{ status: "connected" | "sent"; ticked: string[] }>>;
  onSubmit: () => Promise<Result<SaveResult>>;
  files: IntakeFileActions;
  /** A section to open first (the Onboarding checklist links here with ?step=); "files" is the uploads part. */
  startStep?: string;
}) {
  const [answers, setAnswers] = useState<IntakeAnswers>(initial.answers);
  const [status, setStatus] = useState(initial.status);
  const [saved, setSaved] = useState(() => new Map(initial.secretsSaved.map((s) => [s.kind, s.updatedAt])));
  const [saving, setSaving] = useState<Record<string, "saving" | "saved" | "error">>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [uploads, setUploads] = useState(initial.uploads);
  const filesDone = INTAKE_UPLOAD_KINDS.every((k) => uploads.some((u) => u.kind === k));
  const timers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const latest = useRef(answers);
  latest.current = answers;

  const announce = (ticked: string[]) => {
    for (const k of ticked) toast.success(`Step done: ${STEP_NAMES[k] ?? k}`);
  };

  const save = useCallback(
    async (sectionKey: string) => {
      delete timers.current[sectionKey];
      setSaving((s) => ({ ...s, [sectionKey]: "saving" }));
      const res = await onSaveSection(sectionKey, latest.current[sectionKey] ?? {});
      if (!res.ok) {
        setSaving((s) => ({ ...s, [sectionKey]: "error" }));
        setErrors((e) => ({ ...e, [sectionKey]: res.error }));
        return false;
      }
      setErrors((e) => ({ ...e, [sectionKey]: "" }));
      setSaving((s) => ({ ...s, [sectionKey]: "saved" }));
      setStatus(res.data.status);
      if (res.data.note) toast(res.data.note);
      announce(res.data.ticked);
      return true;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [onSaveSection],
  );

  const flush = async () => {
    const pending = Object.keys(timers.current);
    for (const k of pending) clearTimeout(timers.current[k]);
    const results = await Promise.all(pending.map((k) => save(k)));
    return results.every(Boolean);
  };

  useEffect(() => {
    if (!startStep) return;
    document.getElementById(startStep === "files" ? "uploads" : startStep)?.scrollIntoView({ block: "start" });
  }, [startStep]);

  // Warn before leaving with a save still waiting.
  useEffect(() => {
    const onLeave = (e: BeforeUnloadEvent) => {
      if (Object.keys(timers.current).length) e.preventDefault();
    };
    window.addEventListener("beforeunload", onLeave);
    return () => window.removeEventListener("beforeunload", onLeave);
  }, []);

  const set = (sectionKey: string, fieldKey: string, value: unknown) => {
    setAnswers((a) => ({ ...a, [sectionKey]: { ...(a[sectionKey] ?? {}), [fieldKey]: value } }));
    setSaving((s) => ({ ...s, [sectionKey]: "saving" }));
    clearTimeout(timers.current[sectionKey]);
    timers.current[sectionKey] = setTimeout(() => void save(sectionKey), SAVE_DELAY);
  };

  const progress = intakeProgress(answers, [...saved.keys()]);
  const sections = INTAKE_SECTIONS.filter((s) => sectionShown(s, answers));
  const [submitting, startSubmit] = useTransition();
  const submit = () =>
    startSubmit(async () => {
      if (!(await flush())) return void toast.error("Some answers couldn't be saved. Check the sections marked in red.");
      const res = await onSubmit();
      if (!res.ok) return void toast.error(res.error);
      setStatus(res.data.status);
      announce(res.data.ticked);
      toast.success("Thank you! Our team has your answers. You can still change them here.");
    });

  return (
    <div className="grid gap-6 lg:grid-cols-[220px_minmax(0,1fr)]">
      <nav className="lg:sticky lg:top-20 lg:self-start" aria-label="Sections">
        <div className="mb-3 rounded-xl border border-line bg-surface p-4 shadow-xs">
          <div className="flex items-baseline justify-between">
            <span className="text-2xl font-bold text-ink tabular-nums">{progress.percent}%</span>
            <span className="text-xs text-muted">{status === "submitted" ? "Sent to our team" : "answered"}</span>
          </div>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-line" role="progressbar" aria-valuenow={progress.percent} aria-valuemin={0} aria-valuemax={100}>
            <div className="h-full rounded-full bg-brand transition-all" style={{ width: `${progress.percent}%` }} />
          </div>
        </div>
        <ul className="hidden space-y-0.5 lg:block">
          {progress.sections.map((s) => (
            <li key={s.key}>
              <a href={`#${s.key}`} className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm text-ink hover:bg-surface-muted">
                {s.complete ? <CheckCircle2 className="size-4 shrink-0 text-success" /> : <Circle className="size-4 shrink-0 text-subtle" />}
                <span className="min-w-0 flex-1 truncate">{s.title}</span>
                {errors[s.key] ? <span className="size-2 rounded-full bg-danger" aria-label="Not saved" /> : null}
              </a>
            </li>
          ))}
          <li>
            <a href="#uploads" className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm text-ink hover:bg-surface-muted">
              {filesDone ? <CheckCircle2 className="size-4 shrink-0 text-success" /> : <Circle className="size-4 shrink-0 text-subtle" />}
              <span className="min-w-0 flex-1 truncate">Your files</span>
            </a>
          </li>
        </ul>
      </nav>

      <div className="space-y-6">
        {sections.map((section) => {
          const p = progress.sections.find((s) => s.key === section.key);
          return (
            <Card key={section.key} className="scroll-mt-20">
              <div id={section.key} className="scroll-mt-20 border-b border-line px-5 py-4">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="min-w-0 flex-1 text-base font-semibold text-ink">{section.title}</h2>
                  <SaveState state={saving[section.key]} />
                  {p && p.total ? <Badge tone={p.complete ? "success" : "neutral"}>{p.answered}/{p.total}</Badge> : null}
                </div>
                {section.description ? <p className="mt-1 text-sm text-muted">{section.description}</p> : null}
                {errors[section.key] ? <p className="mt-2 text-sm text-danger" role="alert">{errors[section.key]}</p> : null}
              </div>
              <div className="space-y-4 px-5 py-4">
                {section.fields
                  .filter((f) => fieldShown(section, f, answers))
                  .map((f) => (
                    <FieldInput
                      key={f.key}
                      section={section}
                      field={f}
                      value={answers[section.key]?.[f.key]}
                      answers={answers}
                      onChange={(v) => set(section.key, f.key, v)}
                      savedAt={f.kind === "secret" ? saved.get(f.secret) : f.kind === "gateway_secret" ? saved.get("gateway_key_secret") : undefined}
                      onSaveSecret={async (kind, value) => {
                        const res = await onSaveSecret(kind, value);
                        if (!res.ok) return void toast.error(res.error);
                        setSaved((m) => {
                          const next = new Map(m);
                          if (value.trim()) next.set(kind, new Date().toISOString());
                          else next.delete(kind);
                          return next;
                        });
                        toast.success(value.trim() ? "Saved securely" : "Removed");
                        announce(res.data.ticked);
                      }}
                      onConnectGateway={async (keySecret) => {
                        if (!(await flush())) return;
                        const keyId = String(latest.current.payment?.keyId ?? "");
                        const res = await onConnectGateway(keyId, keySecret);
                        if (!res.ok) return void toast.error(res.error);
                        setAnswers((a) => ({ ...a, payment: { ...(a.payment ?? {}), provider: "razorpay", gatewayStatus: res.data.status } }));
                        if (res.data.status === "sent") setSaved((m) => new Map(m).set("gateway_key_secret", new Date().toISOString()));
                        toast.success(res.data.status === "connected" ? "Razorpay is connected" : "Sent securely to our team");
                        announce(res.data.ticked);
                      }}
                    />
                  ))}
              </div>
            </Card>
          );
        })}

        <IntakeUploads initial={initial.uploads} actions={files} onChange={setUploads} onTicked={announce} />

        <div className="flex flex-wrap items-center justify-end gap-3 rounded-xl border border-line bg-surface p-4">
          <p className="min-w-0 flex-1 text-sm text-muted">
            {status === "submitted" ? "Our team has your answers. Anything you change here saves automatically." : "Your answers save as you type. Press Submit when you're done."}
          </p>
          <Button type="button" onClick={submit} disabled={submitting}>
            {submitting ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />}
            {status === "submitted" ? "Submit again" : "Submit"}
          </Button>
        </div>
      </div>
    </div>
  );
}

function SaveState({ state }: { state?: "saving" | "saved" | "error" }) {
  if (state === "saving") return <span className="flex items-center gap-1 text-xs text-muted"><Loader2 className="size-3 animate-spin" /> Saving</span>;
  if (state === "saved") return <span className="flex items-center gap-1 text-xs text-success"><Check className="size-3" /> Saved</span>;
  if (state === "error") return <span className="text-xs text-danger">Not saved</span>;
  return null;
}

function FieldInput({
  section,
  field,
  value,
  answers,
  onChange,
  savedAt,
  onSaveSecret,
  onConnectGateway,
}: {
  section: IntakeSection;
  field: IntakeField;
  value: unknown;
  answers: IntakeAnswers;
  onChange: (v: unknown) => void;
  savedAt?: string;
  onSaveSecret: (kind: IntakeSecretKind, value: string) => Promise<void>;
  onConnectGateway: (keySecret: string) => Promise<void>;
}) {
  const id = `intake-${section.key}-${field.key}`;
  const str = typeof value === "string" ? value : "";
  // In the payment section the client shares the keys or a login, so neither is marked optional.
  const hint = field.counted || section.key === "payment" ? undefined : "Optional";
  switch (field.kind) {
    case "text":
    case "email":
    case "tel":
    case "url":
      return (
        <div>
          <Label htmlFor={id} hint={hint}>{field.label}</Label>
          <Input id={id} type={field.kind === "text" ? "text" : field.kind} inputMode={field.kind === "tel" ? "tel" : undefined} value={str} placeholder={field.placeholder ?? (field.kind === "url" ? "https://" : undefined)} maxLength={field.kind === "url" ? 1000 : 500} onChange={(e) => onChange(e.target.value)} />
          {field.help ? <p className="mt-1 text-xs text-muted">{field.help}</p> : null}
        </div>
      );
    case "textarea":
      return (
        <div>
          <Label htmlFor={id} hint={hint}>{field.label}</Label>
          <Textarea id={id} value={str} rows={4} maxLength={8000} placeholder={field.placeholder} onChange={(e) => onChange(e.target.value)} />
          {field.help ? <p className="mt-1 text-xs text-muted">{field.help}</p> : null}
        </div>
      );
    case "select":
      return (
        <div>
          <Label htmlFor={id}>{field.label}</Label>
          <Select id={id} value={str || field.defaultValue || ""} onChange={(e) => onChange(e.target.value)}>
            {field.defaultValue ? null : <option value="">Choose…</option>}
            {field.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </Select>
        </div>
      );
    case "checkbox":
      return <Checkbox id={id} label={field.label} checked={value === true} onChange={(e) => onChange(e.target.checked)} />;
    case "table":
      return <PillarTable id={id} field={field} rows={Array.isArray(value) ? (value as Record<string, string>[]) : []} onChange={onChange} />;
    case "secret":
      return <SecretInput id={id} label={field.label} optional={!field.counted && section.key !== "payment"} password={!!field.password} savedAt={savedAt} onSave={(v) => onSaveSecret(field.secret, v)} />;
    case "gateway_secret":
      return <GatewaySecret id={id} label={field.label} status={answers.payment?.gatewayStatus} savedAt={savedAt} onConnect={onConnectGateway} />;
  }
}

function SecretInput({ id, label, optional, password, savedAt, onSave }: { id: string; label: string; optional: boolean; password: boolean; savedAt?: string; onSave: (v: string) => Promise<void> }) {
  const [value, setValue] = useState("");
  const [editing, setEditing] = useState(!savedAt);
  const [pending, start] = useTransition();
  if (savedAt && !editing) {
    return (
      <div>
        <Label>{label}</Label>
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface-muted px-3 py-2 text-sm">
          <Lock className="size-4 text-success" />
          <span className="min-w-0 flex-1 text-ink">Saved securely. Only our team can see it.</span>
          <Button type="button" size="sm" variant="secondary" onClick={() => setEditing(true)}>Replace</Button>
          <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => start(() => onSave(""))}>Remove</Button>
        </div>
      </div>
    );
  }
  return (
    <div>
      <Label htmlFor={id} hint={optional ? "Optional" : undefined}>{label}</Label>
      <div className="flex gap-2">
        <Input id={id} type={password ? "password" : "text"} autoComplete="off" value={value} maxLength={500} onChange={(e) => setValue(e.target.value)} />
        <Button
          type="button"
          variant="secondary"
          disabled={pending || !value.trim()}
          onClick={() =>
            start(async () => {
              await onSave(value);
              setValue("");
              setEditing(false);
            })
          }
        >
          {pending ? <Loader2 className="size-4 animate-spin" /> : <Lock className="size-4" />} Save
        </Button>
      </div>
      <p className="mt-1 text-xs text-muted">Encrypted when you save. Nobody can read it back here, including you.</p>
    </div>
  );
}

function GatewaySecret({ id, label, status, savedAt, onConnect }: { id: string; label: string; status: unknown; savedAt?: string; onConnect: (secret: string) => Promise<void> }) {
  const [value, setValue] = useState("");
  const [pending, start] = useTransition();
  const done = status === "connected" ? "Razorpay is connected." : status === "sent" || savedAt ? "Key Secret sent securely to our team." : null;
  return (
    <div>
      <Label htmlFor={id}>{label}</Label>
      {done ? (
        <p className="mb-2 flex items-center gap-2 text-sm text-success"><Lock className="size-4" /> {done} You can send new keys below if they change.</p>
      ) : null}
      <div className="flex gap-2">
        <Input id={id} type="password" autoComplete="off" value={value} maxLength={200} onChange={(e) => setValue(e.target.value)} />
        <Button
          type="button"
          disabled={pending || value.trim().length < 10}
          onClick={() =>
            start(async () => {
              await onConnect(value);
              setValue("");
            })
          }
        >
          {pending ? <Loader2 className="size-4 animate-spin" /> : <Lock className="size-4" />} Connect
        </Button>
      </div>
      <p className="mt-1 text-xs text-muted">Find both in Razorpay › Account &amp; Settings › API Keys. We check them with Razorpay and store the secret encrypted.</p>
    </div>
  );
}

function PillarTable({ id, field, rows, onChange }: { id: string; field: Extract<IntakeField, { kind: "table" }>; rows: Record<string, string>[]; onChange: (v: unknown) => void }) {
  const shown = rows.length ? rows : [{}];
  const update = (i: number, key: string, v: string) => onChange(shown.map((r, j) => (j === i ? { ...r, [key]: v } : r)));
  return (
    <div>
      <Label htmlFor={`${id}-0-${field.columns[0]!.key}`}>{field.label}</Label>
      {field.help ? <p className="mb-2 text-xs text-muted">{field.help}</p> : null}
      <div className="overflow-x-auto rounded-lg border border-line">
        <table className="w-full min-w-[720px] text-sm">
          <thead className="bg-surface-muted text-left text-xs text-muted">
            <tr>
              {field.columns.map((c) => <th key={c.key} className="px-2 py-2 font-medium">{c.label}</th>)}
              <th className="w-10"><span className="sr-only">Remove</span></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {shown.map((r, i) => (
              <tr key={i}>
                {field.columns.map((c) => (
                  <td key={c.key} className="p-1">
                    <Input id={`${id}-${i}-${c.key}`} aria-label={`${c.label}, row ${i + 1}`} value={r[c.key] ?? ""} maxLength={1000} onChange={(e) => update(i, c.key, e.target.value)} className="h-8" />
                  </td>
                ))}
                <td className="p-1 text-center">
                  <button type="button" aria-label={`Remove row ${i + 1}`} className={cn("rounded p-1 text-muted hover:text-danger", shown.length === 1 && "invisible")} onClick={() => onChange(shown.filter((_, j) => j !== i))}>
                    <Trash2 className="size-4" />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {shown.length < field.maxRows ? (
        <Button type="button" size="sm" variant="ghost" className="mt-2" onClick={() => onChange([...shown, {}])}>
          <Plus className="size-4" /> Add a pillar
        </Button>
      ) : null}
    </div>
  );
}
