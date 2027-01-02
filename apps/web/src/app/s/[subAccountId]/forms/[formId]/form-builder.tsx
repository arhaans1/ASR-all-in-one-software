"use client";

import {
  CONTACT_FIELD_KINDS,
  FIELD_KIND_LABELS,
  FORM_PURPOSE_EVENTS,
  FORM_PURPOSE_LABELS,
  FORM_PURPOSES,
  JUMP_KINDS,
  JUMP_TO_END,
  MAX_AI_INSTRUCTIONS,
  newField,
  OPTION_KINDS,
  QUESTION_KINDS,
  RATING_SCALE_LABELS,
  RATING_SCALES,
  ratingScale,
  type RatingScale,
  type FieldKind,
  type FormField,
  type FormSettings,
  type ScoringOutcome,
} from "@asr/core/form-schema";
import type { LeadCheckStatus } from "@asr/core";
import { ArrowDown, ArrowUp, Check, Copy, Loader2, Lock, Plus, Trash2 } from "lucide-react";
import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { PublicForm, type PublicFormData } from "@/components/forms/public-form";
import { QrButton } from "@/components/qr-code";
import { Badge, Button, Card, CardBody, CardHeader, Input, Label, Select, Textarea } from "@/components/ui";
import { MetaEventPicker } from "@/components/tracking/meta-event-picker";
import { cn } from "@/components/ui/cn";
import { Dialog, DropdownItem, DropdownLabel, DropdownMenu, DropdownSeparator } from "@/components/ui/overlay";
import { PaidChecksNote } from "./paid-checks-note";
import { FormTabs } from "./form-tabs";
import { createScoreFieldAction, deleteFormAction, duplicateFormAction, saveFormAction, setFormStatusAction } from "../actions";
import { DuplicateButton } from "@/components/duplicate-button";
import { FormThemePanel } from "./form-theme-panel";
import { PopupHeaderPanel } from "./popup-header-panel";
import { hasFormTheme, resolveFormTheme } from "@asr/core/form-theme";
import { FORM_FILE_TYPES, FORM_FILE_TYPE_LABELS, formFileTypes } from "@asr/core/form-file";
import { prefillLink, prefillParam } from "@asr/core/form-prefill";

type Def = PublicFormData["customDefs"][number];

/** Answers a choice-type field can have (for show-if and disqualify rules). */
function choicesFor(f: FormField, defs: Def[]): string[] | null {
  if (f.kind === "consent") return ["yes"];
  if (["select", "radio", "checkboxes", "rating"].includes(f.kind)) return f.options;
  if (f.kind === "custom") {
    const def = defs.find((d) => d.key === f.customFieldKey);
    return def && ["select", "radio", "multi_select"].includes(def.type) ? def.options : null;
  }
  return null;
}
const newId = () => Math.random().toString(16).slice(2, 10);

export function FormBuilder({
  subAccountId,
  form,
  customDefs: initialDefs,
  shareUrl,
  embedOrigin: origin,
  brandColor,
  team,
  paidChecks,
  agencyId,
  aiReady,
}: {
  subAccountId: string;
  /** An AI key is connected (the account's own or the agency's), for the AI answer check. */
  aiReady: boolean;
  form: { id: string; name: string; status: string; fields: FormField[]; settings: FormSettings };
  customDefs: Def[];
  shareUrl: string;
  /** The app's address, for code pasted on other sites (forms.js, the iframe). */
  embedOrigin: string;
  brandColor: string;
  team: { userId: string; name: string; email: string }[];
  /** Whether this account's forms use the agency's paid email and phone checks (Agency settings). */
  paidChecks: LeadCheckStatus | null;
  agencyId: string;
}) {
  const [name, setName] = useState(form.name);
  // Grows when the scoring card adds a Number field inline.
  const [customDefs, setCustomDefs] = useState(initialDefs);
  const [fields, setFields] = useState(form.fields);
  const [settings, setSettings] = useState(form.settings);
  const [status, setStatus] = useState(form.status);
  const [dirty, setDirty] = useState(false);
  const [open, setOpen] = useState<string | null>(form.fields[0]?.id ?? null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [saving, startSave] = useTransition();

  const touch = <T,>(setter: (v: T) => void) => (v: T) => {
    setter(v);
    setDirty(true);
  };
  const setF = touch(setFields);
  const setS = touch(setSettings);
  const update = (id: string, patch: Partial<FormField>) => setF(fields.map((f) => (f.id === id ? { ...f, ...patch } : f)));
  const add = (kind: FieldKind, customKey?: string) => {
    const f = newField(kind, newId());
    if (customKey) {
      const def = customDefs.find((d) => d.key === customKey);
      Object.assign(f, { customFieldKey: customKey, label: def?.label ?? customKey });
    }
    setF([...fields, f]);
    setOpen(f.id);
  };
  const move = (i: number, d: -1 | 1) => {
    const next = [...fields];
    const [f] = next.splice(i, 1);
    next.splice(i + d, 0, f!);
    setF(next);
  };
  const save = () =>
    startSave(async () => {
      const res = await saveFormAction(subAccountId, form.id, { name, fields, settings });
      if (!res.ok) return void toast.error(res.error);
      // The server links each question to its contact field (customFieldKey) when answers are saved on the contact.
      if (res.data) setFields(res.data);
      setDirty(false);
      toast.success("Form saved.");
    });
  const toggleStatus = () =>
    startSave(async () => {
      const next = status === "active" ? "paused" : "active";
      const res = await setFormStatusAction(subAccountId, form.id, next);
      if (!res.ok) return void toast.error(res.error);
      setStatus(next);
      toast.success(next === "active" ? "Form is accepting responses." : "Form paused.");
    });

  const usedKeys = new Set(fields.map((f) => f.customFieldKey).filter(Boolean));
  const embed = `<iframe src="${origin}/f/${form.id}?embed=1" style="width:100%;min-height:560px;border:0" title="${name.replace(/"/g, "&quot;")}"></iframe>`;
  const preview: PublicFormData = { id: form.id, fields, settings: { ...settings, aiCheck: settings.aiCheck.enabled }, customDefs, status: "active" };
  // The preview sits on the form's own background (as in a pop-up), never the app's light or dark colours.
  const previewLook = hasFormTheme(settings.theme) ? resolveFormTheme(settings.theme, settings.primaryColor ?? brandColor) : null;
  const previewShell = previewLook
    ? { backgroundColor: previewLook.background === "transparent" ? (previewLook.dark ? "#0b0b10" : "#ffffff") : previewLook.background, color: previewLook.text }
    : undefined;
  // The forms script (docs/CUSTOM-PAGES.md): a pop-up button and an auto-height embed for any website.
  const popupCode = `<script src="${origin}/forms.js" defer></script>\n<button data-asr-popup="${form.id}">Get started</button>`;
  const scriptEmbed = `<script src="${origin}/forms.js" defer></script>\n<div data-asr-embed="${form.id}"></div>`;
  // docs/FORMS.md "Fill in from the link": the hosted link with merge tags for the fields the contact has values for.
  const fillLink = prefillLink(shareUrl, fields, customDefs);

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <Input value={name} onChange={(e) => touch(setName)(e.target.value)} aria-label="Form name" className="h-10 max-w-sm text-base font-semibold" />
        {status === "active" ? <Badge tone="success">Accepting</Badge> : <Badge>Paused</Badge>}
        <div className="ml-auto flex items-center gap-2">
          <Button variant="secondary" size="sm" onClick={toggleStatus} disabled={saving}>
            {status === "active" ? "Pause" : "Start accepting"}
          </Button>
          <Button variant="ghost" size="sm" className="text-danger" onClick={() => setConfirmDelete(true)}>
            <Trash2 /> Delete
          </Button>
          <DuplicateButton action={duplicateFormAction.bind(null, subAccountId, form.id)} dirty={dirty} />
          <Button size="sm" onClick={save} disabled={saving || !dirty}>
            {saving ? <Loader2 className="animate-spin" /> : <Check />} {dirty ? "Save changes" : "Saved"}
          </Button>
        </div>
      </div>
      <FormTabs subAccountId={subAccountId} formId={form.id} current="" />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,420px)]">
        <div className="space-y-6">
          <Card>
            <CardHeader
              title="Fields"
              description="Contact fields fill the contact record; every question is saved with the submission and in its own field on the contact."
              actions={
                <DropdownMenu trigger={<Button size="sm" variant="secondary"><Plus /> Add field</Button>}>
                  <DropdownLabel>Contact</DropdownLabel>
                  {CONTACT_FIELD_KINDS.map((k) => (
                    <DropdownItem key={k} onSelect={() => add(k)}>{FIELD_KIND_LABELS[k]}</DropdownItem>
                  ))}
                  {customDefs.filter((d) => !usedKeys.has(d.key)).length ? (
                    <>
                      <DropdownSeparator />
                      <DropdownLabel>Contact custom fields</DropdownLabel>
                      {customDefs.filter((d) => !usedKeys.has(d.key)).map((d) => (
                        <DropdownItem key={d.key} onSelect={() => add("custom", d.key)}>{d.label}</DropdownItem>
                      ))}
                    </>
                  ) : null}
                  <DropdownSeparator />
                  <DropdownLabel>Questions</DropdownLabel>
                  {[...QUESTION_KINDS, "hidden" as const, "heading" as const, "page_break" as const].map((k) => (
                    <DropdownItem key={k} onSelect={() => add(k)}>{FIELD_KIND_LABELS[k]}</DropdownItem>
                  ))}
                </DropdownMenu>
              }
            />
            <ul className="divide-y divide-line">
              {fields.map((f, i) => (
                <li key={f.id}>
                  <div className="flex items-center gap-2 px-5 py-3">
                    <button type="button" onClick={() => setOpen(open === f.id ? null : f.id)} className="min-w-0 flex-1 text-left">
                      <p className="truncate text-sm font-medium text-ink">
                        {f.label || FIELD_KIND_LABELS[f.kind]}
                        {f.required ? <span className="text-danger"> *</span> : null}
                      </p>
                      <p className="text-xs text-muted">
                        {FIELD_KIND_LABELS[f.kind]}
                        {f.showIf ? " · shown conditionally" : ""}
                        {f.jumps?.length ? " · jumps ahead" : ""}
                      </p>
                    </button>
                    <IconBtn label="Move up" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp /></IconBtn>
                    <IconBtn label="Move down" disabled={i === fields.length - 1} onClick={() => move(i, 1)}><ArrowDown /></IconBtn>
                    <IconBtn
                      label="Remove field"
                      onClick={() =>
                        setF(
                          fields
                            .filter((x) => x.id !== f.id && x.showIf?.fieldId !== f.id)
                            // Jumps to a removed step are dropped too.
                            .map((x) => (x.jumps?.some((j) => j.to === f.id) ? { ...x, jumps: x.jumps.filter((j) => j.to !== f.id) } : x)),
                        )
                      }
                    >
                      <Trash2 />
                    </IconBtn>
                  </div>
                  {open === f.id ? <FieldEditor field={f} earlier={fields.slice(0, i)} later={fields.slice(i + 1)} defs={customDefs} onChange={(patch) => update(f.id, patch)} /> : null}
                </li>
              ))}
              {fields.length === 0 ? <li className="px-5 py-6 text-sm text-muted">No fields yet. Add one above.</li> : null}
              {/* Locked: the native tracker captures these on every form (docs/FORMS.md "Tracking"). */}
              <li className="flex items-start gap-2 bg-surface-muted/60 px-5 py-3" data-testid="tracking-row">
                <Lock className="mt-0.5 size-3.5 shrink-0 text-muted" aria-hidden />
                <div className="min-w-0">
                  <p className="text-sm font-medium text-ink">Tracking fields are captured automatically</p>
                  <p className="text-xs text-muted">
                    UTMs, ad and click ids (fbclid, gclid), Meta&apos;s fbc and fbp, landing page, referrer, IP and browser, first and latest touch. They&apos;re saved with each submission and in the contact&apos;s Tracking details. Add a hidden field only for your own link parameters.
                  </p>
                </div>
              </li>
            </ul>
          </Card>

          <DisqualifyCard
            fields={fields}
            defs={customDefs}
            value={settings.disqualify}
            onChange={(disqualify) => setS({ ...settings, disqualify })}
          />

          <ScoringCard
            subAccountId={subAccountId}
            fields={fields}
            defs={customDefs}
            value={settings.scoring}
            onChange={(scoring) => setS({ ...settings, scoring })}
            onFieldAdded={(d) => setCustomDefs((all) => (all.some((x) => x.key === d.key) ? all : [...all, d]))}
          />

          <Card>
            <CardHeader title="Notify the team" description="Each new response is emailed to the people you tick (from this account's team and the agency team)." />
            <CardBody className="space-y-2">
              {team.length === 0 ? <p className="text-sm text-muted">No team members yet.</p> : null}
              {team.map((m) => (
                <label key={m.userId} className="flex items-center gap-2 text-sm text-ink">
                  <input
                    type="checkbox"
                    className="size-4 accent-brand"
                    checked={settings.notify.userIds.includes(m.userId)}
                    onChange={(e) =>
                      setS({ ...settings, notify: { userIds: e.target.checked ? [...settings.notify.userIds, m.userId] : settings.notify.userIds.filter((id) => id !== m.userId) } })
                    }
                  />
                  {m.name} {m.email && m.email !== m.name ? <span className="text-muted">({m.email})</span> : null}
                </label>
              ))}
            </CardBody>
          </Card>

          <Card>
            <CardHeader
              title="Confirmation email"
              description="Emails the person who filled the form in, from this account's own email address (built-in email unless you've connected your own). For longer follow-ups, use a “Form submitted” automation."
            />
            <CardBody className="space-y-3">
              <label className="flex items-start gap-2 text-sm text-ink">
                <input
                  type="checkbox"
                  className="mt-0.5 size-4 accent-brand"
                  checked={settings.confirmation.enabled}
                  onChange={(e) => setS({ ...settings, confirmation: { ...settings.confirmation, enabled: e.target.checked } })}
                />
                <span>
                  Send a confirmation email
                  <span className="block text-muted">Within a minute of each response. Not sent to disqualified people, or twice in an hour to the same person for this form.</span>
                </span>
              </label>
              {settings.confirmation.enabled ? (
                <>
                  <div>
                    <Label htmlFor="confirmSubject">Subject</Label>
                    <Input
                      id="confirmSubject"
                      maxLength={200}
                      placeholder="Thanks, {{contact.first_name | there}}!"
                      value={settings.confirmation.subject}
                      onChange={(e) => setS({ ...settings, confirmation: { ...settings.confirmation, subject: e.target.value } })}
                    />
                  </div>
                  <div>
                    <Label htmlFor="confirmBody">Message</Label>
                    <Textarea
                      id="confirmBody"
                      rows={7}
                      maxLength={5000}
                      placeholder={"Hi {{contact.first_name | there}},\n\nThanks for getting in touch. Here's what you sent us:\n\n{{form.answers}}\n\nWe'll be in touch soon.\n{{location.name}}"}
                      value={settings.confirmation.body}
                      onChange={(e) => setS({ ...settings, confirmation: { ...settings.confirmation, body: e.target.value } })}
                    />
                    <p className="mt-1 text-xs text-muted">
                      Tags: {"{{contact.first_name}}"}, {"{{contact.name}}"}, {"{{contact.email}}"}, {"{{form.name}}"}, {"{{form.answers}}"} (every answer, one per line), {"{{location.name}}"}. Add {"| fallback"} for empty values.
                    </p>
                  </div>
                </>
              ) : null}
            </CardBody>
          </Card>

          <Card>
            <CardHeader title="Contact fields" description="Where the answers to your questions are kept on the contact." />
            <CardBody className="space-y-3">
              <p className="text-sm text-muted">
                Every question (short and long answers, choices, dates, numbers) gets its own contact field, made when you save, so the answers show on the contact&apos;s page. Renaming a question keeps its field. Consent and hidden fields aren&apos;t saved this way.
              </p>
              <div>
                <Label htmlFor="answersGroup">Show them on the contact under</Label>
                <Select id="answersGroup" value={settings.answersGroup} onChange={(e) => setS({ ...settings, answersGroup: e.target.value === "qualifying" ? "qualifying" : "form" })}>
                  <option value="form">A group named after this form</option>
                  <option value="qualifying">Qualifying details</option>
                </Select>
              </div>
            </CardBody>
          </Card>

          <Card>
            <CardHeader title="Lead quality" description="Stops fake and mistyped emails and phone numbers before they reach your contacts." />
            <CardBody>
              <label className="flex items-start gap-2 text-sm text-ink">
                <input type="checkbox" className="mt-0.5" checked={settings.validateLeads} onChange={(e) => setS({ ...settings, validateLeads: e.target.checked })} />
                <span>
                  Validate emails and phone numbers
                  <span className="block text-muted">
                    Emails must be from a real provider or a domain that receives mail, never a throwaway address or a lookalike like gmaio.com (visitors get a one-tap “Did you mean …@gmail.com?” fix). Phones must be real numbers (mobiles in India), not 9999999999 or 1234567890. Checked as people type and again on submit.
                  </span>
                </span>
              </label>
              {settings.validateLeads && paidChecks ? <PaidChecksNote status={paidChecks} agencyId={agencyId} /> : null}
              <label className="mt-3 flex items-start gap-2 text-sm text-ink">
                <input type="checkbox" className="mt-0.5" checked={settings.aiCheck.enabled} onChange={(e) => setS({ ...settings, aiCheck: { ...settings.aiCheck, enabled: e.target.checked } })} />
                <span>
                  AI answer check
                  <span className="block text-muted">
                    After they submit, AI reads the answers for a few seconds. Real, qualified leads go on to the next step. Others see what to fix and can try again up to 3 times. If they don&apos;t pass, they can&apos;t book a call. You can still approve anyone yourself in Submissions.
                  </span>
                </span>
              </label>
              {settings.aiCheck.enabled ? (
                <div className="mt-3 ml-6 space-y-2">
                  <Label htmlFor="aiInstructions">What counts as a qualified lead</Label>
                  <Textarea
                    id="aiInstructions"
                    rows={4}
                    maxLength={MAX_AI_INSTRUCTIONS}
                    value={settings.aiCheck.instructions}
                    onChange={(e) => setS({ ...settings, aiCheck: { ...settings.aiCheck, instructions: e.target.value } })}
                    placeholder="Example: They run a coaching or service business, already have paying clients, and can tell us clearly what is holding them back."
                  />
                  <p className="text-xs text-muted">Write it the way you would explain it to a new team member. People filling in the form never see this. It uses your AI key and counts toward your AI usage.</p>
                  {aiReady ? null : (
                    <p className="rounded-lg bg-warning/10 px-3 py-2 text-xs text-warning" data-ai-key-missing>
                      No AI key is connected yet, so every lead will be let through without a check. Add a key in <a href={`/s/${subAccountId}/settings/ai`} className="font-medium underline">Settings → AI</a>.
                    </p>
                  )}
                </div>
              ) : null}
              <label className="mt-3 flex items-start gap-2 text-sm text-ink">
                <input type="checkbox" className="mt-0.5" checked={settings.saveFirstStep} onChange={(e) => setS({ ...settings, saveFirstStep: e.target.checked })} />
                <span>
                  Save the lead after the first step
                  <span className="block text-muted">
                    For forms with steps: the contact is saved as soon as they finish step 1 (put name, phone and email there), so you can follow up if they don&apos;t finish. Use the &ldquo;Started a form&rdquo; automation trigger with the goal &ldquo;They submit a form&rdquo;.
                    {settings.saveFirstStep && !fields.some((f) => f.kind === "page_break") ? <span className="mt-1 block text-warning">Add a &ldquo;New step&rdquo; field: this form has only one step.</span> : null}
                  </span>
                </span>
              </label>
            </CardBody>
          </Card>

          <Card>
            <CardHeader title="Meta event" description="The event a submission sends to Meta: the Pixel in the browser and the Conversions API from the server, with the same event id." />
            <CardBody className="space-y-3">
              <div>
                <Label htmlFor="formPurpose">Form type</Label>
                <Select
                  id="formPurpose"
                  className="w-full sm:w-80"
                  value={settings.purpose}
                  onChange={(e) => {
                    const purpose = e.target.value as FormSettings["purpose"];
                    setS({ ...settings, purpose, metaEvent: FORM_PURPOSE_EVENTS[purpose] ?? settings.metaEvent });
                  }}
                >
                  {FORM_PURPOSES.map((p) => (
                    <option key={p} value={p}>
                      {FORM_PURPOSE_LABELS[p]}
                    </option>
                  ))}
                </Select>
                <p className="mt-1 text-xs text-muted">Sets the usual event for this kind of form; you can still pick another below.</p>
              </div>
              <MetaEventPicker key={settings.purpose} id="metaEvent" label="Browser and server event" value={settings.metaEvent} onChange={(metaEvent) => setS({ ...settings, metaEvent })} />
              <p className="text-xs text-muted">
                Opt-in forms send Lead, an assessment or application SubmitApplication, registrations CompleteRegistration, enquiries Contact; or pick any standard event or a custom name. In a funnel only the person&apos;s first opt-in in 24 hours sends Lead, so a second Lead form after it doesn&apos;t count them twice. Sent when the page&apos;s funnel (or the site) has a Meta dataset and &ldquo;Lead on form submit&rdquo; is on.
              </p>
            </CardBody>
          </Card>

          <FormThemePanel theme={settings.theme} onChange={(theme) => setS({ ...settings, theme })} />
          <PopupHeaderPanel header={settings.popup ?? {}} onChange={(popup) => setS({ ...settings, popup })} />

          <Card>
            <CardHeader title="After submitting" />
            <CardBody className="grid gap-4 sm:grid-cols-2">
              <div>
                <Label htmlFor="submitLabel">Button text</Label>
                <Input id="submitLabel" value={settings.submitLabel} onChange={(e) => setS({ ...settings, submitLabel: e.target.value })} />
              </div>
              <div>
                <Label htmlFor="tags" hint="comma-separated">Tag new contacts</Label>
                <Input
                  id="tags"
                  defaultValue={settings.tags.join(", ")}
                  onBlur={(e) => setS({ ...settings, tags: [...new Set(e.target.value.split(",").map((t) => t.trim()).filter(Boolean))] })}
                  placeholder="website-lead"
                />
              </div>
              <div className="sm:col-span-2">
                <Label htmlFor="success">Thank-you message</Label>
                <Textarea id="success" rows={2} value={settings.successMessage} onChange={(e) => setS({ ...settings, successMessage: e.target.value })} />
              </div>
              <div className="sm:col-span-2">
                <Label htmlFor="redirect" hint="optional">Or send them to a page</Label>
                <Input id="redirect" value={settings.redirectUrl ?? ""} placeholder="https://…" onChange={(e) => setS({ ...settings, redirectUrl: e.target.value.trim() || null })} />
              </div>
              <label className="flex items-center gap-2 text-sm text-ink">
                Button colour
                <input
                  type="color"
                  value={settings.primaryColor ?? brandColor}
                  onChange={(e) => setS({ ...settings, primaryColor: e.target.value })}
                  className="h-7 w-9 cursor-pointer rounded border border-line"
                />
              </label>
              <div>
                <Label htmlFor="layout">Layout</Label>
                <Select id="layout" value={settings.layout} onChange={(e) => setS({ ...settings, layout: e.target.value === "one_per_screen" ? "one_per_screen" : "steps" })}>
                  <option value="steps">All questions, or one screen per step break</option>
                  <option value="one_per_screen">One question per screen</option>
                </Select>
              </div>
              <div className="sm:col-span-2">
                <Label htmlFor="css" hint="optional">Custom CSS</Label>
                <Textarea
                  id="css"
                  rows={5}
                  spellCheck={false}
                  className="font-mono text-xs"
                  value={settings.customCss}
                  placeholder={".asr-form .asr-input { border-radius: 0; }\n.asr-form .asr-submit { background: #111 !important; }"}
                  onChange={(e) => setS({ ...settings, customCss: e.target.value.slice(0, 20_000) })}
                />
                <p className="mt-1 text-xs text-muted">
                  Start selectors with <code>.asr-form</code>. Parts: <code>.asr-field</code>, <code>.asr-label</code>, <code>.asr-input</code>, <code>.asr-field-error</code>, <code>.asr-progress</code>, <code>.asr-submit</code>, <code>.asr-next</code>, <code>.asr-back</code>, <code>.asr-success</code>.
                </p>
              </div>
            </CardBody>
          </Card>
        </div>

        <div className="space-y-6 lg:sticky lg:top-6 lg:self-start">
          <Card>
            <CardHeader title="Preview" description="Try the show/hide rules here. Nothing is submitted." />
            <CardBody>
              <div data-form-preview="" className="-m-2 rounded-xl bg-white p-4 text-[#0b0b10]" style={previewShell}>
                <PublicForm form={preview} preview color={brandColor} />
              </div>
            </CardBody>
          </Card>
          <Card>
            <CardHeader title="Share" description={dirty ? "Save first so visitors see your changes." : "Use it on a page (Form section), as a link, or on any website."} />
            <CardBody className="space-y-3 text-sm">
              <CopyRow label="Link" value={shareUrl} qrName={name} />
              <CopyRow label="Embed code" value={embed} />
              <CopyRow label="Pop-up button" value={popupCode} />
              <CopyRow label="Embed (fits its height)" value={scriptEmbed} />
              {fillLink ? (
                <div data-testid="prefill-link">
                  <CopyRow label="Link with the contact's details filled in" value={fillLink} />
                  <p className="mt-1 text-xs text-muted">
                    Paste it in an email, WhatsApp message or automation: each contact gets the form with their own details already typed in. Any question can be filled from a
                    link: its parameter is shown when you open it.
                  </p>
                </div>
              ) : null}
              <p className="text-xs text-muted">
                Pop-ups and embeds carry the page&apos;s ad tracking (UTMs, fbclid, gclid) into the form. To use your own form design instead, see Custom pages in the docs.
              </p>
            </CardBody>
          </Card>
        </div>
      </div>

      <Dialog open={confirmDelete} onOpenChange={setConfirmDelete} title="Delete this form?" description="Its submissions are deleted too. Contacts it created stay.">
        <ActionForm action={deleteFormAction.bind(null, subAccountId, form.id)}>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setConfirmDelete(false)}>Cancel</Button>
            <SubmitButton variant="danger">Delete form</SubmitButton>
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

function CopyRow({ label, value, qrName }: { label: string; value: string; qrName?: string }) {
  const [copied, setCopied] = useState(false);
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-xs font-medium text-muted">{label}</label>
      <div className="flex gap-2">
        <input id={id} readOnly value={value} onFocus={(e) => e.currentTarget.select()} className="h-9 min-w-0 flex-1 rounded-lg border border-line bg-surface-muted px-2 font-mono text-xs text-ink" />
        <Button
          type="button"
          size="sm"
          variant="secondary"
          onClick={async () => {
            await navigator.clipboard.writeText(value);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          {copied ? <Check /> : <Copy />} {copied ? "Copied" : "Copy"}
        </Button>
        {qrName ? <QrButton url={value} name={qrName} iconOnly className="h-9 border border-line px-2.5 hover:bg-surface-muted [&_svg]:size-4" /> : null}
      </div>
    </div>
  );
}

function FieldEditor({ field: f, earlier, later, defs, onChange }: { field: FormField; earlier: FormField[]; later: FormField[]; defs: Def[]; onChange: (p: Partial<FormField>) => void }) {
  const conditionSource = earlier.filter((e) => ["select", "radio", "checkboxes", "rating", "consent"].includes(e.kind) || (e.kind === "custom" && ["select", "radio", "multi_select"].includes(defs.find((d) => d.key === e.customFieldKey)?.type ?? "")));
  const source = earlier.find((e) => e.id === f.showIf?.fieldId);
  const sourceOptions = source ? (source.kind === "consent" ? ["yes"] : source.kind === "custom" ? (defs.find((d) => d.key === source.customFieldKey)?.options ?? []) : source.options) : [];
  return (
    <div className="space-y-4 border-t border-line bg-surface-muted/50 px-5 py-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className={cn((f.kind === "heading" || f.kind === "page_break") && "sm:col-span-2")}>
          <Label htmlFor={`l-${f.id}`} hint={f.kind === "page_break" ? "shown above the next step; optional" : undefined}>
            {f.kind === "heading" ? "Text" : f.kind === "page_break" ? "Next step's title" : "Label"}
          </Label>
          {f.kind === "heading" || f.kind === "consent" ? (
            <Textarea id={`l-${f.id}`} rows={2} value={f.label} onChange={(e) => onChange({ label: e.target.value })} />
          ) : (
            <Input id={`l-${f.id}`} value={f.label} onChange={(e) => onChange({ label: e.target.value })} />
          )}
        </div>
        {f.kind !== "heading" && f.kind !== "page_break" && f.kind !== "consent" && f.kind !== "hidden" && !["radio", "checkboxes", "signature", "file", "rating"].includes(f.kind) ? (
          <div>
            <Label htmlFor={`p-${f.id}`} hint="optional">Placeholder</Label>
            <Input id={`p-${f.id}`} value={f.placeholder ?? ""} onChange={(e) => onChange({ placeholder: e.target.value || null })} />
          </div>
        ) : null}
        {f.kind === "file" ? (
          <div>
            <Label htmlFor={`m-${f.id}`} hint="up to 25">Largest file (MB)</Label>
            <Input
              id={`m-${f.id}`}
              type="number"
              min={1}
              max={25}
              value={f.maxMb ?? 10}
              onChange={(e) => {
                const n = Math.round(Number(e.target.value));
                onChange({ maxMb: Number.isFinite(n) && n >= 1 ? Math.min(25, n) : undefined });
              }}
            />
            <div className="mt-3" />
            <Label htmlFor={`n-${f.id}`} hint="up to 5">Allow up to (files)</Label>
            <Input
              id={`n-${f.id}`}
              type="number"
              min={1}
              max={5}
              value={f.maxFiles ?? 1}
              onChange={(e) => {
                const n = Math.round(Number(e.target.value));
                onChange({ maxFiles: Number.isFinite(n) && n > 1 ? Math.min(5, n) : undefined });
              }}
            />
            <fieldset className="mt-3">
              <legend className="mb-1 text-sm font-medium text-ink">File types</legend>
              {FORM_FILE_TYPES.map((t) => {
                const on = !f.fileTypes?.length || f.fileTypes.includes(t);
                return (
                  <label key={t} className="flex items-center gap-2 text-sm text-ink">
                    <input
                      type="checkbox"
                      className="size-4 accent-brand"
                      checked={on}
                      onChange={(e) => {
                        const now = formFileTypes(f).filter((x) => x !== t);
                        const next = e.target.checked ? FORM_FILE_TYPES.filter((x) => x === t || now.includes(x)) : now;
                        // At least one; all of them is the same as none chosen.
                        if (!next.length) return;
                        onChange({ fileTypes: next.length === FORM_FILE_TYPES.length ? undefined : next });
                      }}
                    />
                    {FORM_FILE_TYPE_LABELS[t]}
                  </label>
                );
              })}
            </fieldset>
            <p className="mt-1 text-xs text-muted">Photos are stored as WebP. Each file is checked when the form is sent.</p>
          </div>
        ) : null}
        {prefillParam(f, defs) ? (
          <p className="text-xs text-muted sm:col-span-2" data-testid="prefill-param">
            Fills in from the link: <code className="rounded bg-surface px-1 font-mono">?{prefillParam(f, defs)}=…</code>
          </p>
        ) : null}
        {f.kind === "hidden" ? (
          <div>
            <Label htmlFor={`q-${f.id}`}>Link parameter</Label>
            <Input id={`q-${f.id}`} value={f.param ?? ""} onChange={(e) => onChange({ param: e.target.value.replace(/[^\w-]/g, "") || null })} placeholder="utm_source" />
          </div>
        ) : null}
        {f.kind === "custom" ? (
          <div>
            <Label>Fills custom field</Label>
            <Select value={f.customFieldKey ?? ""} onChange={(e) => onChange({ customFieldKey: e.target.value || null })}>
              <option value="">Choose…</option>
              {defs.map((d) => (
                <option key={d.key} value={d.key}>{d.label}</option>
              ))}
            </Select>
          </div>
        ) : null}
      </div>
      {OPTION_KINDS.includes(f.kind) ? (
        <div>
          <Label htmlFor={`o-${f.id}`} hint="one per line">Choices</Label>
          <Textarea
            id={`o-${f.id}`}
            rows={3}
            defaultValue={f.options.join("\n")}
            onBlur={(e) => {
              const options = [...new Set(e.target.value.split("\n").map((o) => o.trim()).filter(Boolean))];
              // Jumps for choices that were removed go too.
              onChange({ options, ...(f.jumps?.length ? { jumps: f.jumps.filter((j) => options.includes(j.equals)) } : {}) });
            }}
          />
        </div>
      ) : null}
      {f.kind === "rating" ? (
        <div>
          <Label htmlFor={`s-${f.id}`}>Scale</Label>
          <Select
            id={`s-${f.id}`}
            className="w-auto"
            value={ratingScale(f)}
            onChange={(e) => {
              const options = [...RATING_SCALES[e.target.value as RatingScale]];
              onChange({ options, ...(f.jumps?.length ? { jumps: f.jumps.filter((j) => options.includes(j.equals)) } : {}) });
            }}
          >
            {(Object.keys(RATING_SCALES) as RatingScale[]).map((k) => (
              <option key={k} value={k}>
                {RATING_SCALE_LABELS[k]}
              </option>
            ))}
          </Select>
        </div>
      ) : null}
      {f.kind !== "heading" && f.kind !== "page_break" && f.kind !== "hidden" ? (
        <label className="flex items-center gap-2 text-sm text-ink">
          <input type="checkbox" checked={f.required} onChange={(e) => onChange({ required: e.target.checked })} className="size-4 accent-brand" /> Required
        </label>
      ) : null}
      {JUMP_KINDS.includes(f.kind) && f.options.length ? <JumpEditor field={f} later={later} onChange={onChange} /> : null}
      {conditionSource.length ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted">Show only if</span>
          <Select className="w-auto" value={f.showIf?.fieldId ?? ""} onChange={(e) => onChange({ showIf: e.target.value ? { fieldId: e.target.value, equals: "" } : null })} aria-label="Depends on field">
            <option value="">(always show)</option>
            {conditionSource.map((c) => (
              <option key={c.id} value={c.id}>{c.label || FIELD_KIND_LABELS[c.kind]}</option>
            ))}
          </Select>
          {f.showIf ? (
            <>
              <span className="text-muted">is</span>
              <Select className="w-auto" value={f.showIf.equals} onChange={(e) => onChange({ showIf: { fieldId: f.showIf!.fieldId, equals: e.target.value } })} aria-label="Value">
                <option value="">Choose…</option>
                {sourceOptions.map((o) => (
                  <option key={o} value={o}>{o === "yes" && source?.kind === "consent" ? "ticked" : o}</option>
                ))}
              </Select>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}


/**
 * "Jump ahead" for a single-choice question: per answer, go to a later step (its "New step" break) or
 * straight to the end, skipping the steps between (docs/FORMS.md "Jump to a step").
 */
function JumpEditor({ field: f, later, onChange }: { field: FormField; later: FormField[]; onChange: (p: Partial<FormField>) => void }) {
  const breaks = later.filter((x) => x.kind === "page_break");
  const target = (answer: string) => f.jumps?.find((j) => j.equals === answer)?.to ?? "";
  const set = (answer: string, to: string) => {
    const rest = (f.jumps ?? []).filter((j) => j.equals !== answer);
    onChange({ jumps: to ? [...rest, { equals: answer, to }] : rest });
  };
  return (
    <div className="space-y-2 text-sm">
      <p className="text-muted">
        Jump ahead <span className="text-xs">(after this step, an answer can skip to a later step or finish the form)</span>
      </p>
      {breaks.length === 0 ? <p className="text-xs text-muted">Add a “New step” below this question to jump to it, or finish the form early.</p> : null}
      <div className="space-y-1.5">
        {f.options.map((o) => (
          <div key={o} className="flex flex-wrap items-center gap-2">
            <span className="min-w-24 text-ink">{o}</span>
            <span className="text-muted">→</span>
            <Select className="w-auto" value={target(o)} onChange={(e) => set(o, e.target.value)} aria-label={`When the answer is ${o}`}>
              <option value="">Continue as normal</option>
              {breaks.map((b, i) => (
                <option key={b.id} value={b.id}>
                  Go to step: {b.label.trim() || `New step ${i + 1}`}
                </option>
              ))}
              <option value={JUMP_TO_END}>Finish: submit the form</option>
            </Select>
          </div>
        ))}
      </div>
    </div>
  );
}

function DisqualifyCard({ fields, defs, value, onChange }: { fields: FormField[]; defs: Def[]; value: FormSettings["disqualify"]; onChange: (v: FormSettings["disqualify"]) => void }) {
  const choiceFields = fields.filter((f) => choicesFor(f, defs)?.length);
  const set = (patch: Partial<FormSettings["disqualify"]>) => onChange({ ...value, ...patch });
  return (
    <Card>
      <CardHeader title="Disqualify leads" description="If an answer means someone isn't a fit, tag them and show a different message or page. Calendars can refuse bookings from tagged contacts." />
      <CardBody className="space-y-4">
        {value.rules.length === 0 ? <p className="text-sm text-muted">No rules. Everyone who submits is treated as a lead.</p> : null}
        {value.rules.map((r, i) => {
          const field = fields.find((f) => f.id === r.fieldId);
          const options = field ? (choicesFor(field, defs) ?? []) : [];
          const update = (patch: Partial<typeof r>) => set({ rules: value.rules.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
          return (
            <div key={i} className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-muted">Disqualify if</span>
              <Select className="w-auto" aria-label="Question" value={r.fieldId} onChange={(e) => update({ fieldId: e.target.value, equals: "" })}>
                <option value="">Choose a question…</option>
                {choiceFields.map((f) => (
                  <option key={f.id} value={f.id}>{f.label || FIELD_KIND_LABELS[f.kind]}</option>
                ))}
              </Select>
              <span className="text-muted">is</span>
              <Select className="w-auto" aria-label="Answer" value={r.equals} onChange={(e) => update({ equals: e.target.value })}>
                <option value="">Choose…</option>
                {options.map((o) => (
                  <option key={o} value={o}>{o === "yes" && field?.kind === "consent" ? "ticked" : o}</option>
                ))}
              </Select>
              <button type="button" aria-label="Remove rule" onClick={() => set({ rules: value.rules.filter((_, j) => j !== i) })} className="rounded p-1 text-muted hover:text-danger">
                <Trash2 className="size-4" />
              </button>
            </div>
          );
        })}
        {choiceFields.length ? (
          <Button type="button" size="sm" variant="secondary" onClick={() => set({ rules: [...value.rules, { fieldId: choiceFields[0]!.id, equals: "" }] })}>
            <Plus /> Add rule
          </Button>
        ) : (
          <p className="text-xs text-muted">Add a dropdown, choice or consent question to create rules.</p>
        )}
        {value.rules.length ? (
          <div className="grid gap-4 border-t border-line pt-4 sm:grid-cols-2">
            <div>
              <Label htmlFor="dq-tags" hint="comma-separated">Tag disqualified contacts</Label>
              <Input id="dq-tags" defaultValue={value.tags.join(", ")} onBlur={(e) => set({ tags: [...new Set(e.target.value.split(",").map((t) => t.trim()).filter(Boolean))] })} />
            </div>
            <div>
              <Label htmlFor="dq-redirect" hint="optional">Send them to a page</Label>
              <Input id="dq-redirect" value={value.redirectUrl ?? ""} placeholder="https://…" onChange={(e) => set({ redirectUrl: e.target.value.trim() || null })} />
            </div>
            <div className="sm:col-span-2">
              <Label htmlFor="dq-message">Message for disqualified leads</Label>
              <Textarea id="dq-message" rows={2} value={value.message} onChange={(e) => set({ message: e.target.value })} />
            </div>
          </div>
        ) : null}
      </CardBody>
    </Card>
  );
}

function ScoringCard({
  subAccountId,
  fields,
  defs,
  value,
  onChange,
  onFieldAdded,
}: {
  subAccountId: string;
  fields: FormField[];
  defs: Def[];
  value: FormSettings["scoring"];
  onChange: (v: FormSettings["scoring"]) => void;
  onFieldAdded: (d: Def) => void;
}) {
  const set = (patch: Partial<FormSettings["scoring"]>) => onChange({ ...value, ...patch });
  const [newField, setNewField] = useState<string | null>(null);
  const [adding, startAdding] = useTransition();
  const addField = () =>
    startAdding(async () => {
      const r = await createScoreFieldAction(subAccountId, newField ?? "");
      if ("error" in r) {
        toast.error(r.error);
        return;
      }
      onFieldAdded(r.data);
      set({ scoreFieldKey: r.data.key });
      setNewField(null);
      toast.success(`"${r.data.label}" added. Save the form to keep the choice.`);
    });
  const choiceFields = fields.filter((f) => f.kind !== "consent" && choicesFor(f, defs)?.length);
  const numberDefs = defs.filter((d) => d.type === "number");
  const setPoints = (fieldId: string, option: string, n: number | null) => {
    const table = { ...(value.points[fieldId] ?? {}) };
    if (n === null || n === 0) delete table[option];
    else table[option] = n;
    const points = { ...value.points, [fieldId]: table };
    if (Object.keys(table).length === 0) delete points[fieldId];
    set({ points });
  };
  const setOutcome = (i: number, patch: Partial<ScoringOutcome>) => set({ outcomes: value.outcomes.map((o, j) => (j === i ? { ...o, ...patch } : o)) });
  const int = (s: string) => (s.trim() === "" || !Number.isFinite(Number(s)) ? null : Math.trunc(Number(s)));
  return (
    <Card>
      <CardHeader
        title="Scoring (quiz or assessment)"
        description="Give answers points. The total picks an outcome: its own thank-you message or page, and tags for automations. The score is added to the response and can be saved on the contact."
      />
      <CardBody className="space-y-4">
        <label className="flex items-center gap-2 text-sm text-ink">
          <input type="checkbox" className="size-4 accent-brand" checked={value.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
          Score this form
        </label>
        {value.enabled ? (
          <>
            {choiceFields.length === 0 ? <p className="text-sm text-muted">Add a dropdown, choice or rating question to give its answers points.</p> : null}
            {choiceFields.map((f) => (
              <fieldset key={f.id} className="rounded-lg border border-line p-3">
                <legend className="px-1 text-sm font-medium text-ink">{f.label || FIELD_KIND_LABELS[f.kind]}</legend>
                <div className="grid gap-2 sm:grid-cols-2">
                  {(choicesFor(f, defs) ?? []).map((o) => (
                    <label key={o} className="flex items-center justify-between gap-2 text-sm">
                      <span className="truncate">{o}</span>
                      <Input
                        type="number"
                        className="w-24"
                        aria-label={`Points for ${o}`}
                        value={value.points[f.id]?.[o] ?? ""}
                        placeholder="0"
                        min={-1000}
                        max={1000}
                        onChange={(e) => setPoints(f.id, o, int(e.target.value))}
                      />
                    </label>
                  ))}
                </div>
              </fieldset>
            ))}

            <div className="space-y-3 border-t border-line pt-4">
              <p className="text-sm font-medium text-ink">Outcomes</p>
              {value.outcomes.length === 0 ? <p className="text-sm text-muted">No outcomes: everyone sees the usual thank-you, with the score saved.</p> : null}
              {value.outcomes.map((o, i) => (
                <div key={i} className="grid gap-3 rounded-lg border border-line p-3 sm:grid-cols-6">
                  <div className="sm:col-span-2">
                    <Label htmlFor={`sc-l-${i}`}>Name</Label>
                    <Input id={`sc-l-${i}`} value={o.label} onChange={(e) => setOutcome(i, { label: e.target.value })} />
                  </div>
                  <div>
                    <Label htmlFor={`sc-min-${i}`}>From</Label>
                    <Input id={`sc-min-${i}`} type="number" value={o.min} onChange={(e) => setOutcome(i, { min: int(e.target.value) ?? 0 })} />
                  </div>
                  <div>
                    <Label htmlFor={`sc-max-${i}`}>To</Label>
                    <Input id={`sc-max-${i}`} type="number" value={o.max} onChange={(e) => setOutcome(i, { max: int(e.target.value) ?? 0 })} />
                  </div>
                  <div className="sm:col-span-2">
                    <Label htmlFor={`sc-t-${i}`} hint="comma-separated">Tags</Label>
                    <Input id={`sc-t-${i}`} defaultValue={o.tags.join(", ")} onBlur={(e) => setOutcome(i, { tags: [...new Set(e.target.value.split(",").map((t) => t.trim()).filter(Boolean))].slice(0, 10) })} />
                  </div>
                  <div className="sm:col-span-3">
                    <Label htmlFor={`sc-m-${i}`} hint="optional">Message</Label>
                    <Textarea id={`sc-m-${i}`} rows={2} value={o.message} placeholder="You scored {{score}}: {{outcome}}." onChange={(e) => setOutcome(i, { message: e.target.value })} />
                  </div>
                  <div className="sm:col-span-3">
                    <Label htmlFor={`sc-r-${i}`} hint="optional">Send them to a page</Label>
                    <Input id={`sc-r-${i}`} value={o.redirectUrl ?? ""} placeholder="https://…" onChange={(e) => setOutcome(i, { redirectUrl: e.target.value.trim() || null })} />
                    <button type="button" onClick={() => set({ outcomes: value.outcomes.filter((_, j) => j !== i) })} className="mt-2 inline-flex items-center gap-1 text-xs text-muted hover:text-danger">
                      <Trash2 className="size-3.5" /> Remove outcome
                    </button>
                  </div>
                </div>
              ))}
              {value.outcomes.length < 10 ? (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    const last = value.outcomes[value.outcomes.length - 1];
                    const from = last ? Math.max(last.min, last.max) + 1 : 0;
                    set({ outcomes: [...value.outcomes, { label: `Outcome ${value.outcomes.length + 1}`, min: from, max: from + 10, tags: [], message: "", redirectUrl: null }] });
                  }}
                >
                  <Plus /> Add outcome
                </Button>
              ) : null}
              <p className="text-xs text-muted">The first outcome whose range holds the score wins. Disqualified leads see the disqualify message instead. Messages can use {"{{score}}"} and {"{{outcome}}"}.</p>
            </div>

            <div className="border-t border-line pt-4">
              <Label htmlFor="sc-field">Save the score on the contact</Label>
              <Select
                id="sc-field"
                value={newField !== null ? "__new" : (value.scoreFieldKey ?? "")}
                onChange={(e) => {
                  if (e.target.value === "__new") return setNewField(numberDefs.some((d) => d.label === "Assessment score") ? "" : "Assessment score");
                  setNewField(null);
                  set({ scoreFieldKey: e.target.value || null });
                }}
              >
                <option value="">Don&apos;t save it in a field</option>
                {numberDefs.map((d) => (
                  <option key={d.key} value={d.key}>{d.label}</option>
                ))}
                <option value="__new">+ New Number field…</option>
              </Select>
              {newField !== null ? (
                <div className="mt-2 flex items-end gap-2">
                  <div className="flex-1">
                    <Label htmlFor="sc-new-field">New field name</Label>
                    <Input
                      id="sc-new-field"
                      value={newField}
                      maxLength={60}
                      placeholder="Assessment score"
                      onChange={(e) => setNewField(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          addField();
                        }
                      }}
                    />
                  </div>
                  <Button type="button" size="sm" onClick={addField} disabled={adding || !newField.trim()}>
                    {adding ? <Loader2 className="animate-spin" /> : <Plus />} Add field
                  </Button>
                  <Button type="button" size="sm" variant="ghost" onClick={() => setNewField(null)} disabled={adding}>
                    Cancel
                  </Button>
                </div>
              ) : null}
              <p className="mt-1 text-xs text-muted">
                {numberDefs.length
                  ? "A Number contact field. Smart lists and automations can then use the score."
                  : "There's no Number contact field yet: pick “New Number field…” to add one here (for example “Assessment score”). Smart lists and automations can then use the score."}
              </p>
            </div>
          </>
        ) : null}
      </CardBody>
    </Card>
  );
}
