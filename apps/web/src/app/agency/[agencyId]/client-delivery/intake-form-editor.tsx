"use client";

import { INTAKE_FILE_ACCEPT_LABELS, INTAKE_FILE_ACCEPTS, INTAKE_SECTIONS, type IntakeFileAccept } from "@asr/core/client-intake-form";
import { builtinIntakeField, CONDITION_SOURCE_KINDS, CUSTOM_FIELD_KINDS, INTAKE_FIELD_KIND_LABELS, INTAKE_MAX_FILES, isBuiltinIntakeSection, isLockedIntakeField, type CustomFieldKind, type StoredIntakeField, type StoredIntakeSection } from "@asr/core/intake-form-builder";
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Badge, Button, Input, Textarea } from "@/components/ui";
import { saveIntakeFormAction } from "./actions";
import { useUnsavedChanges } from "@/components/unsaved-changes";

const select = "h-8 rounded-lg border border-line bg-surface px-2 text-sm text-ink";
const BUILTIN_KIND_LABELS: Record<string, string> = { ...INTAKE_FIELD_KIND_LABELS, secret: "Login (encrypted)", gateway_secret: "Razorpay key secret" };
const TYPED = new Set(["text", "textarea", "email", "tel", "url"]);

function moved<T>(list: T[], i: number, by: number): T[] {
  const j = i + by;
  if (j < 0 || j >= list.length) return list;
  const next = [...list];
  [next[i], next[j]] = [next[j]!, next[i]!];
  return next;
}

/**
 * The agency's onboarding form (docs/ONBOARDING-REVAMP.md §9): sections in order, each with its questions. Built-in
 * questions keep what they do (the logins, the payment hookup, the steps they tick); the agency changes their wording,
 * help, example and whether they're required, and adds its own sections and questions.
 */
export function IntakeFormEditor({ agencyId, initial, customised }: { agencyId: string; initial: StoredIntakeSection[]; customised: boolean }) {
  const router = useRouter();
  const [sections, setSections] = useState(initial);
  const [open, setOpen] = useState<number | null>(null);
  const [dirty, setDirty] = useState(false);
  useUnsavedChanges(dirty);
  const [pending, start] = useTransition();
  const update = (next: StoredIntakeSection[]) => {
    setSections(next);
    setDirty(true);
  };
  const patchSection = (i: number, p: Partial<StoredIntakeSection>) => update(sections.map((s, n) => (n === i ? { ...s, ...p } : s)));
  const patchField = (i: number, j: number, p: Partial<StoredIntakeField>) => patchSection(i, { fields: sections[i]!.fields.map((f, n) => (n === j ? { ...f, ...p } : f)) });

  const missingSections = INTAKE_SECTIONS.filter((b) => !sections.some((s) => s.key === b.key));
  const addSection = (value: string) => {
    const builtin = INTAKE_SECTIONS.find((b) => b.key === value);
    const next: StoredIntakeSection = builtin
      ? { key: builtin.key, title: builtin.title, ...(builtin.description ? { description: builtin.description } : {}), fields: builtin.fields.map((f) => ({ key: f.key, label: f.label, kind: f.kind, counted: Boolean(f.counted), ...(f.help ? { help: f.help } : {}), ...(f.placeholder ? { placeholder: f.placeholder } : {}) })) }
      : { key: "", title: "New section", fields: [] };
    update([...sections, next]);
    setOpen(sections.length);
  };
  const addField = (i: number, value: string) => {
    const sec = sections[i]!;
    const builtin = builtinIntakeField(sec.key, value);
    const field: StoredIntakeField = builtin
      ? { key: builtin.key, label: builtin.label, kind: builtin.kind, counted: Boolean(builtin.counted), ...(builtin.help ? { help: builtin.help } : {}), ...(builtin.placeholder ? { placeholder: builtin.placeholder } : {}) }
      : {
          key: "",
          label: "New question",
          kind: value,
          counted: false,
          ...(value === "select" || value === "multiselect" ? { options: [{ value: "", label: "First choice" }] } : {}),
          ...(value === "table" ? { columns: [{ key: "", label: "Column" }], maxRows: 10 } : {}),
          ...(value === "file" ? { accept: "any" as const, maxFiles: 5 } : {}),
        };
    patchSection(i, { fields: [...sec.fields, field] });
  };

  const save = (list: StoredIntakeSection[] | null, done: string) =>
    start(async () => {
      const res = await saveIntakeFormAction(agencyId, list);
      if ("error" in res) return void toast.error(res.error);
      setSections(res.data.sections);
      setDirty(false);
      toast.success(done);
      router.refresh();
    });

  return (
    <div className="space-y-3">
      {!customised ? <Badge>Built-in form: your first save makes it your own</Badge> : null}
      <ol className="space-y-2">
        {sections.map((s, i) => {
          const isOpen = open === i;
          const builtinFields = INTAKE_SECTIONS.find((b) => b.key === s.key)?.fields ?? [];
          const missingFields = builtinFields.filter((b) => !s.fields.some((f) => f.key === b.key));
          return (
            <li key={`${s.key}-${i}`} className="rounded-xl border border-line" data-testid={`intake-section-${i}`}>
              <div className="flex flex-wrap items-center gap-2 p-3">
                <Button type="button" variant="ghost" size="sm" aria-expanded={isOpen} aria-label={`${isOpen ? "Hide" : "Edit"} the questions of ${s.title}`} onClick={() => setOpen(isOpen ? null : i)}>
                  {isOpen ? <ChevronDown /> : <ChevronRight />}
                </Button>
                <Input aria-label="Section title" value={s.title} onChange={(e) => patchSection(i, { title: e.target.value })} className="h-8 min-w-48 flex-1" maxLength={120} />
                <span className="text-xs text-muted">
                  {s.fields.length} question{s.fields.length === 1 ? "" : "s"}
                  {isBuiltinIntakeSection(s.key) ? " · built-in" : ""}
                </span>
                <span className="flex items-center gap-1">
                  <Button type="button" variant="ghost" size="sm" aria-label={`Move ${s.title} up`} disabled={i === 0} onClick={() => update(moved(sections, i, -1))}>
                    <ArrowUp />
                  </Button>
                  <Button type="button" variant="ghost" size="sm" aria-label={`Move ${s.title} down`} disabled={i === sections.length - 1} onClick={() => update(moved(sections, i, 1))}>
                    <ArrowDown />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-label={`Remove section ${s.title}`}
                    onClick={() => {
                      update(sections.filter((_, n) => n !== i));
                      setOpen(null);
                    }}
                  >
                    <Trash2 />
                  </Button>
                </span>
              </div>
              {isOpen ? (
                <div className="space-y-3 border-t border-line p-3">
                  <Input aria-label={`Description of ${s.title}`} value={s.description ?? ""} onChange={(e) => patchSection(i, { description: e.target.value || undefined })} className="h-8" maxLength={500} placeholder="Optional line under the section title" />
                  <ol className="space-y-2">
                    {s.fields.map((f, j) => {
                      const builtin = builtinIntakeField(s.key, f.key);
                      const locked = isLockedIntakeField(s.key, f.key);
                      return (
                        <li key={`${f.key}-${j}`} className="space-y-2 rounded-lg bg-surface-muted p-2" data-testid={`intake-field-${i}-${j}`}>
                          <div className="flex flex-wrap items-center gap-2">
                            <Input aria-label="Question label" value={f.label} onChange={(e) => patchField(i, j, { label: e.target.value })} className="h-8 min-w-48 flex-1" maxLength={300} />
                            {builtin ? (
                              <span className="text-xs text-muted">{BUILTIN_KIND_LABELS[f.kind] ?? f.kind} · built-in</span>
                            ) : (
                              <select aria-label={`Answer type for ${f.label}`} className={select} value={f.kind} onChange={(e) => patchField(i, j, { kind: e.target.value, ...(e.target.value === "select" || e.target.value === "multiselect" ? { options: f.options ?? [{ value: "", label: "First choice" }] } : {}), ...(e.target.value === "table" ? { columns: f.columns ?? [{ key: "", label: "Column" }], maxRows: f.maxRows ?? 10 } : {}), ...(e.target.value === "file" ? { accept: f.accept ?? "any", maxFiles: f.maxFiles ?? 5 } : {}) })}>
                                {CUSTOM_FIELD_KINDS.map((k) => (
                                  <option key={k} value={k}>
                                    {INTAKE_FIELD_KIND_LABELS[k]}
                                  </option>
                                ))}
                              </select>
                            )}
                            {f.kind === "secret" || f.kind === "gateway_secret" ? null : (
                              <label className="flex items-center gap-1 text-xs text-muted">
                                <input type="checkbox" checked={f.counted} onChange={(e) => patchField(i, j, { counted: e.target.checked })} aria-label={`${f.label} is required`} /> Required
                              </label>
                            )}
                            <span className="flex items-center gap-1">
                              <Button type="button" variant="ghost" size="sm" aria-label={`Move ${f.label} up`} disabled={j === 0} onClick={() => patchSection(i, { fields: moved(s.fields, j, -1) })}>
                                <ArrowUp />
                              </Button>
                              <Button type="button" variant="ghost" size="sm" aria-label={`Move ${f.label} down`} disabled={j === s.fields.length - 1} onClick={() => patchSection(i, { fields: moved(s.fields, j, 1) })}>
                                <ArrowDown />
                              </Button>
                              {locked ? null : (
                                <Button type="button" variant="ghost" size="sm" aria-label={`Remove ${f.label}`} onClick={() => patchSection(i, { fields: s.fields.filter((_, n) => n !== j) })}>
                                  <Trash2 />
                                </Button>
                              )}
                            </span>
                          </div>
                          <div className="grid gap-2 sm:grid-cols-2">
                            <Input aria-label={`Help for ${f.label}`} value={f.help ?? ""} onChange={(e) => patchField(i, j, { help: e.target.value || undefined })} className="h-8" maxLength={500} placeholder="Optional help under the question" />
                            {TYPED.has(f.kind) ? <Input aria-label={`Example for ${f.label}`} value={f.placeholder ?? ""} onChange={(e) => patchField(i, j, { placeholder: e.target.value || undefined })} className="h-8" maxLength={500} placeholder="Optional example shown in the empty box" /> : null}
                          </div>
                          {!builtin && (f.kind === "select" || f.kind === "multiselect") ? (
                            <Textarea
                              aria-label={`Choices for ${f.label}`}
                              rows={3}
                              value={(f.options ?? []).map((o) => o.label).join("\n")}
                              onChange={(e) => patchField(i, j, { options: e.target.value.split("\n").map((label) => ({ value: f.options?.find((o) => o.label === label)?.value ?? "", label })) })}
                              placeholder="One choice per line"
                            />
                          ) : null}
                          {!builtin && f.kind === "table" ? (
                            <div className="grid gap-2 sm:grid-cols-[1fr_auto]">
                              <Textarea aria-label={`Columns for ${f.label}`} rows={3} value={(f.columns ?? []).map((c) => c.label).join("\n")} onChange={(e) => patchField(i, j, { columns: e.target.value.split("\n").map((label) => ({ key: f.columns?.find((c) => c.label === label)?.key ?? "", label })) })} placeholder="One column per line" />
                              <label className="text-xs text-muted">
                                Up to rows
                                <Input aria-label={`Rows for ${f.label}`} type="number" min={1} max={50} value={f.maxRows ?? 10} onChange={(e) => patchField(i, j, { maxRows: Math.max(1, Math.min(50, Number(e.target.value) || 1)) })} className="mt-1 h-8 w-20" />
                              </label>
                            </div>
                          ) : null}
                          {!builtin && f.kind === "file" ? (
                            <div className="flex flex-wrap items-end gap-3">
                              <label className="text-xs text-muted">
                                Takes
                                <select aria-label={`File types for ${f.label}`} className={`${select} mt-1 block`} value={f.accept ?? "any"} onChange={(e) => patchField(i, j, { accept: e.target.value as IntakeFileAccept })}>
                                  {INTAKE_FILE_ACCEPTS.map((a) => (
                                    <option key={a} value={a}>
                                      {INTAKE_FILE_ACCEPT_LABELS[a]}
                                    </option>
                                  ))}
                                </select>
                              </label>
                              <label className="text-xs text-muted">
                                Up to files
                                <Input aria-label={`Most files for ${f.label}`} type="number" min={1} max={INTAKE_MAX_FILES} value={f.maxFiles ?? 5} onChange={(e) => patchField(i, j, { maxFiles: Math.max(1, Math.min(INTAKE_MAX_FILES, Number(e.target.value) || 1)) })} className="mt-1 h-8 w-20" />
                              </label>
                            </div>
                          ) : null}
                          {!builtin ? <ConditionEditor field={f} above={s.fields.slice(0, j)} sectionKey={s.key} onChange={(showIf) => patchField(i, j, { showIf })} /> : null}
                        </li>
                      );
                    })}
                  </ol>
                  <select aria-label={`Add a question to ${s.title}`} className={select} value="" onChange={(e) => e.target.value && addField(i, e.target.value)}>
                    <option value="">Add a question…</option>
                    {CUSTOM_FIELD_KINDS.map((k) => (
                      <option key={k} value={k}>
                        {INTAKE_FIELD_KIND_LABELS[k as CustomFieldKind]}
                      </option>
                    ))}
                    {missingFields.length ? (
                      <optgroup label="Put back a built-in question">
                        {missingFields.map((b) => (
                          <option key={b.key} value={b.key}>
                            {b.label}
                          </option>
                        ))}
                      </optgroup>
                    ) : null}
                  </select>
                </div>
              ) : null}
            </li>
          );
        })}
      </ol>
      {!sections.length ? <p className="text-sm text-muted">No sections: the Onboarding tab only asks for the files your onboarding steps need.</p> : null}
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label="Add a section" className={select} value="" onChange={(e) => e.target.value && addSection(e.target.value)}>
          <option value="">Add a section…</option>
          <option value="new">New section</option>
          {missingSections.length ? (
            <optgroup label="Put back a built-in section">
              {missingSections.map((b) => (
                <option key={b.key} value={b.key}>
                  {b.title}
                </option>
              ))}
            </optgroup>
          ) : null}
        </select>
        <span className="ml-auto flex items-center gap-2">
          {customised ? (
            <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={() => save(null, "Back to the built-in form.")}>
              Use the built-in form
            </Button>
          ) : null}
          <Button type="button" size="sm" disabled={pending || !dirty} onClick={() => save(sections, "Onboarding form saved.")}>
            Save form
          </Button>
        </span>
      </div>
      <p className="text-xs text-muted">Clients see the new form straight away. Answers they already gave stay saved, even for questions you remove.</p>
    </div>
  );
}

/** How the editor refers to a question above: its key, or its label until the form is saved. */
const ref = (f: StoredIntakeField) => f.key || f.label;

/**
 * "Show only when": one of the agency's own questions can depend on a choice or tick box above it in the same section
 * (docs/ONBOARDING-REVAMP.md "Onboarding form: file questions and conditions").
 */
function ConditionEditor({ field, above, sectionKey, onChange }: { field: StoredIntakeField; above: StoredIntakeField[]; sectionKey: string; onChange: (showIf: StoredIntakeField["showIf"]) => void }) {
  const sources = above.filter((f) => (CONDITION_SOURCE_KINDS as readonly string[]).includes(f.kind));
  const choices = (f: StoredIntakeField) => {
    if (f.options) return f.options.map((o) => ({ value: o.value || o.label, label: o.label }));
    const b = builtinIntakeField(sectionKey, f.key);
    return b && (b.kind === "select" || b.kind === "multiselect") ? b.options : [];
  };
  const cond = field.showIf;
  const src = cond ? sources.find((f) => ref(f) === cond.field || f.key === cond.field || f.label === cond.field) : undefined;
  if (!sources.length && !cond) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted" data-testid="intake-condition">
      <span>Show</span>
      <select
        aria-label={`When to show ${field.label}`}
        className={select}
        value={src ? ref(src) : ""}
        onChange={(e) => {
          const next = sources.find((f) => ref(f) === e.target.value);
          if (!next) return onChange(undefined);
          onChange({ field: ref(next), equals: next.kind === "checkbox" ? ["true"] : choices(next).slice(0, 1).map((o) => o.value) });
        }}
      >
        <option value="">always</option>
        {sources.map((f) => (
          <option key={ref(f)} value={ref(f)}>
            only when “{f.label}” is…
          </option>
        ))}
      </select>
      {src && cond ? (
        src.kind === "checkbox" ? (
          <select aria-label={`Answer of ${src.label} that shows ${field.label}`} className={select} value={cond.equals.includes("true") ? "true" : "false"} onChange={(e) => onChange({ field: ref(src), equals: e.target.value === "true" ? ["true"] : ["false", ""] })}>
            <option value="true">ticked</option>
            <option value="false">not ticked</option>
          </select>
        ) : (
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {choices(src).map((o) => (
              <label key={o.value} className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={cond.equals.includes(o.value)}
                  onChange={(e) => onChange({ field: ref(src), equals: e.target.checked ? [...cond.equals, o.value] : cond.equals.filter((v) => v !== o.value) })}
                  aria-label={`Show ${field.label} when ${src.label} is ${o.label}`}
                />
                {o.label}
              </label>
            ))}
          </span>
        )
      ) : cond ? (
        <span className="text-danger">The question it depended on isn&apos;t above it any more.</span>
      ) : null}
    </div>
  );
}
