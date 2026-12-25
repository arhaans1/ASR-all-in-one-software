"use client";

import {
  fieldShown,
  withQuestionFiles,
  INTAKE_SECTIONS,
  intakeProgress,
  sectionShown,
  type IntakeAnswers,
  type IntakeField,
  type IntakeSecretKind,
  type IntakeSection,
  type IntakeQuestionFile,
  type IntakeUpload,
  type IntakeUploadKind,
  INTAKE_UPLOAD_KINDS,
} from "@asr/core/client-intake-form";
import { ArrowLeft, ArrowRight, Check, CheckCircle2, ExternalLink, Loader2, Lock, Plus, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Badge, Button, buttonClass, Card, Checkbox, Input, Label, Select, Textarea } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { QuestionFiles, type QuestionFileActions } from "./intake-question-files";
import { IntakeUploads, type IntakeFileActions } from "./intake-uploads";
import { META_PARTNERS_URL, MetaAccessGuide } from "./meta-guide";

type Result<T> = { ok: true; data: T } | { ok?: false; error: string };
type SaveResult = { status: string; completion: number; ticked: string[]; note?: string; unlocked?: boolean };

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

/** Short names for the wizard's row of steps (the full title heads each step). */
const SHORT_TITLES: Record<string, string> = {
  contact: "Your details",
  business: "Business",
  domain: "Domain",
  payment: "Payment",
  meta: "Meta access",
  audience: "A. Who you help",
  method: "B. Your method",
  positioning: "C. Difference",
  offer: "D. Offer & proof",
  starting: "E. Getting started",
};

/**
 * The onboarding intake as a step-by-step wizard: sections that save themselves a moment after the client stops typing. Logins are typed into
 * their own boxes and sealed on save; they are never shown again, only "saved".
 */
export function IntakeForm({
  initial,
  onSaveSection,
  onSaveSecret,
  onConnectGateway,
  onSubmit,
  files,
  subAccountId,
  startStep,
  meta,
  form = INTAKE_SECTIONS,
  uploadKinds = INTAKE_UPLOAD_KINDS,
  questionFiles,
}: {
  initial: { answers: IntakeAnswers; status: string; secretsSaved: { kind: IntakeSecretKind; updatedAt: string }[]; uploads: IntakeUpload[] };
  onSaveSection: (section: string, values: Record<string, unknown>) => Promise<Result<SaveResult>>;
  onSaveSecret: (kind: IntakeSecretKind, value: string) => Promise<Result<{ ticked: string[] }>>;
  onConnectGateway: (keyId: string, keySecret: string) => Promise<Result<{ status: "connected" | "sent"; ticked: string[] }>>;
  onSubmit: () => Promise<Result<SaveResult>>;
  files: IntakeFileActions;
  subAccountId: string;
  /** A section to open first (the Onboarding checklist links here with ?step=); "files" is the uploads part. */
  startStep?: string;
  /** The Meta step's partner link and guide: the agency's name and Meta Business ID (Agency settings › Client onboarding). */
  meta?: { agencyName: string; businessId: string | null; instructions?: string | null; videoUrl?: string | null };
  /** The account's form: the agency's sections and questions (docs/ONBOARDING-REVAMP.md §9), the built-in ones by default. */
  form?: readonly IntakeSection[];
  /** The uploads the agency's onboarding steps ask for; no Files step without any. */
  uploadKinds?: readonly IntakeUploadKind[];
  /** Files on the agency's own file questions, and how to add and remove them. */
  questionFiles?: { initial: IntakeQuestionFile[]; actions: QuestionFileActions };
}) {
  const [answers, setAnswers] = useState<IntakeAnswers>(initial.answers);
  const [status, setStatus] = useState(initial.status);
  const [saved, setSaved] = useState(() => new Map(initial.secretsSaved.map((s) => [s.kind, s.updatedAt])));
  const [saving, setSaving] = useState<Record<string, "saving" | "saved" | "error">>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [uploads, setUploads] = useState(initial.uploads);
  const [qFiles, setQFiles] = useState<IntakeQuestionFile[]>(questionFiles?.initial ?? []);
  // File questions count by their files (never saved with the answers); conditions read the same view.
  const shownAnswers = withQuestionFiles(answers, qFiles);
  const filesDone = uploadKinds.every((k) => uploads.some((u) => u.kind === k));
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

  const progress = intakeProgress(shownAnswers, [...saved.keys()], form);
  const sections = form.filter((s) => sectionShown(s, shownAnswers, form));
  const [submitting, startSubmit] = useTransition();
  const submit = () =>
    startSubmit(async () => {
      if (!(await flush())) return void toast.error("Some answers couldn't be saved. Check the sections marked in red.");
      const res = await onSubmit();
      if (!res.ok) return void toast.error(res.error);
      setStatus(res.data.status);
      announce(res.data.ticked);
      toast.success(
        res.data.unlocked
          ? "Thank you! Onboarding is complete and the whole app is open now. You can still change your answers here."
          : "Thank you! Our team has your answers. You can still change them here.",
      );
    });

  // The wizard (docs/ONBOARDING-REVAMP.md §3): one step at a time, in order, with the files last. Answers save as
  // they're typed, so the client can leave and come back: the form reopens where they left off (?step= or the first
  // step that isn't complete).
  type Step = { key: string; title: string; short: string; complete: boolean };
  const steps: Step[] = [
    ...sections.map((sec) => {
      const p = progress.sections.find((x) => x.key === sec.key);
      // A built-in section keeps its short name unless the agency renamed it.
      const builtin = INTAKE_SECTIONS.find((b) => b.key === sec.key);
      return { key: sec.key, title: sec.title, short: builtin && builtin.title === sec.title ? (SHORT_TITLES[sec.key] ?? sec.title) : sec.title, complete: Boolean(p?.complete) };
    }),
    ...(uploadKinds.length ? [{ key: "files", title: "Your files", short: "Files", complete: filesDone }] : []),
  ];
  const [stepKey, setStepKey] = useState<string>(() => {
    const wanted = startStep === "uploads" ? "files" : startStep;
    if (wanted && steps.some((x) => x.key === wanted)) return wanted;
    return steps.find((x) => !x.complete)?.key ?? steps[0]!.key;
  });
  const index = Math.max(0, steps.findIndex((x) => x.key === stepKey));
  const step = steps[index]!;
  const section = sections.find((x) => x.key === step.key) ?? null;
  const top = useRef<HTMLDivElement>(null);
  const go = (key: string) => {
    void flush();
    setStepKey(key);
    const url = new URL(window.location.href);
    url.searchParams.set("step", key);
    window.history.replaceState(window.history.state, "", url);
    top.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  };
  const p = section ? progress.sections.find((x) => x.key === section.key) : null;
  // Keep the open step in view in the row of steps (it scrolls sideways on phones).
  useEffect(() => {
    top.current?.querySelector<HTMLElement>('[aria-current="step"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [stepKey]);

  return (
    <div ref={top} className="scroll-mt-20 space-y-5" data-testid="intake-wizard">
      <div className="rounded-xl border border-line bg-surface p-4 shadow-xs">
        <div className="mb-3 flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="text-sm font-medium text-ink">
            Part {index + 1} of {steps.length}
          </span>
          <span className="text-sm text-muted">{step.title}</span>
          <span className="ml-auto text-sm text-muted">
            <span className="font-semibold text-ink tabular-nums">{progress.percent}%</span> {status === "submitted" ? "· sent to our team" : "answered"}
          </span>
        </div>
        <div className="h-1.5 overflow-hidden rounded-full bg-line" role="progressbar" aria-label="Answered" aria-valuenow={progress.percent} aria-valuemin={0} aria-valuemax={100}>
          <div className="h-full rounded-full bg-brand transition-all" style={{ width: `${progress.percent}%` }} />
        </div>
        <ol className="-mx-1 mt-4 flex snap-x gap-1 overflow-x-auto px-1 pb-1" aria-label="Steps">
          {steps.map((x, n) => (
            <li key={x.key} className="min-w-[7.5rem] flex-1 snap-start">
              <button
                type="button"
                onClick={() => go(x.key)}
                title={x.title}
                aria-current={x.key === step.key ? "step" : undefined}
                className={cn(
                  "group flex w-full flex-col items-start gap-1.5 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-surface-muted",
                  x.key === step.key && "bg-brand-soft hover:bg-brand-soft",
                )}
              >
                <span className={cn("h-1 w-full rounded-full", x.complete ? "bg-success" : x.key === step.key ? "bg-brand" : "bg-line")} aria-hidden />
                <span className="flex w-full items-center gap-1.5 text-xs">
                  {x.complete ? (
                    <CheckCircle2 className="size-3.5 shrink-0 text-success" aria-label="Complete" />
                  ) : (
                    <span className={cn("flex size-3.5 shrink-0 items-center justify-center rounded-full text-[9px] font-semibold", x.key === step.key ? "bg-action text-on-action" : "bg-line text-muted")}>{n + 1}</span>
                  )}
                  <span className={cn("min-w-0 truncate", x.key === step.key ? "font-medium text-brand" : "text-ink")}>{x.short}</span>
                  {errors[x.key] ? <span className="size-2 shrink-0 rounded-full bg-danger" aria-label="Not saved" /> : null}
                </span>
              </button>
            </li>
          ))}
        </ol>
      </div>

      {section ? (
        <Card key={section.key}>
          <div id={section.key} className="scroll-mt-20 border-b border-line px-5 py-4">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="min-w-0 flex-1 text-lg font-semibold text-ink">{section.title}</h2>
              <SaveState state={saving[section.key]} />
              {p && p.total ? <Badge tone={p.complete ? "success" : "neutral"}>{p.answered}/{p.total}</Badge> : null}
            </div>
            {section.description ? <p className="mt-1 text-sm text-muted">{section.description}</p> : null}
            {errors[section.key] ? <p className="mt-2 text-sm text-danger" role="alert">{errors[section.key]}</p> : null}
          </div>
          {section.key === "meta" && meta ? (
            <div className="flex flex-col gap-3 border-b border-line bg-surface-muted px-5 py-3 text-sm sm:flex-row sm:flex-wrap sm:items-center">
              <span className="min-w-0 text-ink sm:flex-1">
                Add {meta.agencyName} as a partner in Meta Business settings
                {meta.businessId ? (
                  <>
                    {" "}with our Business ID <span className="font-mono font-medium">{meta.businessId}</span>
                  </>
                ) : null}
                .
              </span>
              <a href={META_PARTNERS_URL} target="_blank" rel="noreferrer" className={buttonClass("primary", "sm")}>
                Open Meta Business settings <ExternalLink className="size-3.5" />
              </a>
              <MetaAccessGuide agencyName={meta.agencyName} businessId={meta.businessId} />
              {meta.videoUrl ? (
                <a href={meta.videoUrl} target="_blank" rel="noreferrer" className={buttonClass("secondary", "sm")}>
                  Watch how to do it <ExternalLink className="size-3.5" />
                </a>
              ) : null}
              {meta.instructions ? <p className="w-full whitespace-pre-line text-muted" data-testid="meta-instructions">{meta.instructions}</p> : null}
            </div>
          ) : null}
          <div className="space-y-4 px-5 py-4">
            {section.fields
              .filter((f) => fieldShown(section, f, shownAnswers))
              .map((f) =>
              f.kind === "file" ? (
                questionFiles ? (
                  <QuestionFiles
                    key={f.key}
                    id={`intake-${section.key}-${f.key}`}
                    sectionKey={section.key}
                    field={f}
                    hint={f.counted ? undefined : "Optional"}
                    files={qFiles.filter((x) => x.section === section.key && x.field === f.key)}
                    subAccountId={subAccountId}
                    actions={questionFiles.actions}
                    onAdded={(res) => {
                      setQFiles((list) => [...list, res.file]);
                      announce(res.ticked);
                    }}
                    onRemoved={(id) => setQFiles((list) => list.filter((x) => x.id !== id))}
                  />
                ) : null
              ) : (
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
      ) : (
        <IntakeUploads subAccountId={subAccountId} initial={uploads} actions={files} onChange={setUploads} onTicked={announce} kinds={uploadKinds} />
      )}

      <div className="sticky bottom-[var(--bottom-tabs,0px)] z-10 -mx-1 flex flex-wrap items-center gap-3 rounded-xl border border-line bg-surface/95 p-3 shadow-sm backdrop-blur">
        <Button type="button" variant="ghost" disabled={index === 0} onClick={() => go(steps[index - 1]!.key)}>
          <ArrowLeft className="size-4" /> Back
        </Button>
        <p className="min-w-0 flex-1 text-center text-xs text-muted">
          {status === "submitted" ? "Our team has your answers. Changes save automatically." : "Your answers save as you type."}
        </p>
        {index < steps.length - 1 ? (
          <Button type="button" onClick={() => go(steps[index + 1]!.key)}>
            Next <ArrowRight className="size-4" />
          </Button>
        ) : (
          <Button type="button" onClick={submit} disabled={submitting}>
            {submitting ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />}
            {status === "submitted" ? "Submit again" : "Submit"}
          </Button>
        )}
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
          {field.help ? <p className="mt-1 text-xs text-muted">{field.help}</p> : null}
        </div>
      );
    case "multiselect": {
      const picked = Array.isArray(value) ? (value as string[]) : [];
      return (
        <fieldset>
          <legend className="mb-1.5 text-sm font-medium text-ink">
            {field.label} {hint ? <span className="font-normal text-muted">({hint.toLowerCase()})</span> : null}
          </legend>
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            {field.options.map((o) => (
              <Checkbox key={o.value} id={`${id}-${o.value}`} label={o.label} checked={picked.includes(o.value)} onChange={(e) => onChange(e.target.checked ? [...picked, o.value] : picked.filter((v) => v !== o.value))} />
            ))}
          </div>
          {field.help ? <p className="mt-1 text-xs text-muted">{field.help}</p> : null}
        </fieldset>
      );
    }
    case "checkbox":
      return (
        <div>
          <Checkbox id={id} label={field.label} checked={value === true} onChange={(e) => onChange(e.target.checked)} />
          {field.help ? <p className="mt-1 text-xs text-muted">{field.help}</p> : null}
        </div>
      );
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
  // As many rows as there are examples show from the start (four on the pillar map), each with its example.
  const minRows = Math.max(1, field.examples?.length ?? 0);
  const shown = rows.length >= minRows ? rows : [...rows, ...Array.from({ length: minRows - rows.length }, (): Record<string, string> => ({}))];
  const update = (i: number, key: string, v: string) => onChange(shown.map((r, j) => (j === i ? { ...r, [key]: v } : r)));
  return (
    <div>
      <Label htmlFor={`${id}-0-${field.columns[0]!.key}`}>{field.label}</Label>
      {field.help ? <p className="mb-2 text-xs text-muted">{field.help}</p> : null}
      <div className="overflow-x-auto rounded-lg border border-line">
        <table className={cn("w-full text-sm", field.columns.length > 3 && "min-w-[720px]")}>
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
                    <Input id={`${id}-${i}-${c.key}`} aria-label={`${c.label}, row ${i + 1}`} value={r[c.key] ?? ""} placeholder={field.examples?.[i]?.[c.key] ?? c.placeholder} maxLength={1000} onChange={(e) => update(i, c.key, e.target.value)} className="h-8" />
                  </td>
                ))}
                <td className="p-1 text-center">
                  <button type="button" aria-label={`Remove row ${i + 1}`} className={cn("rounded p-1 text-muted hover:text-danger", shown.length <= minRows && !Object.values(r).some(Boolean) && "invisible")} onClick={() => onChange(shown.filter((_, j) => j !== i))}>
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
          <Plus className="size-4" /> {field.key === "pillars" ? "Add a pillar" : "Add a row"}
        </Button>
      ) : null}
    </div>
  );
}
