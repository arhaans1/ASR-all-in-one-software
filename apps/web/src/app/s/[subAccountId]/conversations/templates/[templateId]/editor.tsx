"use client";

import { fillTemplate, TEMPLATE_CATEGORIES, TEMPLATE_STATUS_LABEL, templateInput, templateVariables, type TemplateButtonInput, type TemplateInput } from "@asr/core/whatsapp-template-schema";
import { ExternalLink, Phone, Plus, Reply, Send, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { LibraryLinkPicker } from "@/components/library-link-picker";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, Button, Card, CardBody, CardHeader, Input, Label, Select, Textarea } from "@/components/ui";
import { deleteTemplateAction, saveTemplateAction } from "../actions";
import { STATUS_TONE } from "../status";

type Editable = TemplateInput & { id?: string; status?: string; rejectionReason?: string | null };

const EMPTY: Editable = { name: "", language: "en", category: "UTILITY", headerText: "", headerExample: "", body: "Hi {{1}}, thank you for your enquiry. We'll get back to you shortly.", bodyExamples: ["Priya"], footer: "", buttons: [] };

export function TemplateEditor({ subAccountId, canEdit, template, folderId = null }: { subAccountId: string; canEdit: boolean; template: Editable | null; folderId?: string | null }) {
  const router = useRouter();
  const [t, setT] = useState<Editable>(template ?? EMPTY);
  const [pending, start] = useTransition();
  const editable = canEdit && (!t.status || t.status === "draft" || t.status === "rejected");
  const set = (patch: Partial<Editable>) => setT((x) => ({ ...x, ...patch }));
  const vars = templateVariables(t.body);
  const headVar = templateVariables(t.headerText).length > 0;
  const setButton = (i: number, b: TemplateButtonInput) => set({ buttons: t.buttons.map((x, j) => (j === i ? b : x)) });
  const check = templateInput.safeParse(t);
  const problem = check.success ? null : check.error.issues[0]?.message ?? "Check the template";

  const save = (submit: boolean) =>
    start(async () => {
      const res = await saveTemplateAction(subAccountId, t.id ?? null, t, submit, t.id ? null : folderId);
      if (!res.ok) return void toast.error(res.error);
      toast.success(submit ? (res.data.status === "approved" ? "Approved by Meta." : "Sent to Meta for review. You'll see the result here.") : "Draft saved.");
      if (!t.id) router.replace(`/s/${subAccountId}/conversations/templates/${res.data.id}`);
      else router.refresh();
      set({ id: res.data.id, status: res.data.status });
    });

  const addVariable = () => {
    const n = vars.length + 1;
    set({ body: `${t.body.replace(/\s+$/, "")} {{${n}}}.`, bodyExamples: [...t.bodyExamples, ""] });
  };

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
      <div className="space-y-6">
        <Card>
          <CardHeader
            title={t.id ? t.name : "New WhatsApp template"}
            description={editable ? "Write it, then submit to Meta. Approved templates can't be edited; make a new one to change it." : "Submitted templates can't be edited. Make a new template to change the wording."}
            actions={t.status ? <Badge tone={STATUS_TONE[t.status] ?? "neutral"}>{TEMPLATE_STATUS_LABEL[t.status] ?? t.status}</Badge> : null}
          />
          <CardBody className="space-y-4 text-sm">
            {t.status === "rejected" ? (
              <p className="rounded-lg bg-danger/10 p-3 text-danger">
                Meta rejected it{t.rejectionReason ? `: ${t.rejectionReason.replace(/_/g, " ").toLowerCase()}` : ""}. Fix the wording and submit again.
              </p>
            ) : null}
            <div className="grid gap-3 sm:grid-cols-[1fr_120px_1fr]">
              <div>
                <Label htmlFor="t-name" hint="lowercase_with_underscores">Name</Label>
                <Input id="t-name" value={t.name} disabled={!editable || !!t.status && t.status !== "draft"} placeholder="enquiry_thank_you" onChange={(e) => set({ name: e.target.value.toLowerCase().replace(/[^a-z0-9_]+/g, "_") })} />
              </div>
              <div>
                <Label htmlFor="t-lang">Language</Label>
                <Input id="t-lang" value={t.language} disabled={!editable} placeholder="en" onChange={(e) => set({ language: e.target.value.trim() })} />
              </div>
              <div>
                <Label htmlFor="t-cat">Category</Label>
                <Select id="t-cat" value={t.category} disabled={!editable} onChange={(e) => set({ category: e.target.value as "UTILITY" })}>
                  {Object.entries(TEMPLATE_CATEGORIES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </Select>
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <Label htmlFor="t-head" hint="optional, 60 characters">Header</Label>
                <Input id="t-head" value={t.headerText} disabled={!editable} maxLength={60} placeholder="Thanks for reaching out" onChange={(e) => set({ headerText: e.target.value })} />
              </div>
              {headVar ? (
                <div>
                  <Label htmlFor="t-headx">Sample for the header's {"{{1}}"}</Label>
                  <Input id="t-headx" value={t.headerExample} disabled={!editable} onChange={(e) => set({ headerExample: e.target.value })} />
                </div>
              ) : null}
            </div>
            <div>
              <div className="flex items-end justify-between">
                <Label htmlFor="t-body" hint="{{1}}, {{2}}… are filled in when sending">Message</Label>
                {editable ? <Button size="sm" variant="ghost" onClick={addVariable}><Plus /> Add variable</Button> : null}
              </div>
              <Textarea id="t-body" rows={6} value={t.body} disabled={!editable} maxLength={1024} onChange={(e) => set({ body: e.target.value })} />
              {editable ? <LibraryLinkPicker className="mt-1.5" target={() => document.getElementById("t-body")} ariaLabel="Insert a link to a Library file in the message" /> : null}
            </div>
            {vars.length ? (
              <div className="space-y-2 rounded-lg bg-surface-muted p-3">
                <p className="text-xs text-muted">Sample values: Meta reviews the template with these. Use realistic examples.</p>
                <div className="grid gap-2 sm:grid-cols-2">
                  {vars.map((n) => (
                    <div key={n}>
                      <Label htmlFor={`t-ex-${n}`}>{`{{${n}}}`}</Label>
                      <Input
                        id={`t-ex-${n}`}
                        value={t.bodyExamples[n - 1] ?? ""}
                        disabled={!editable}
                        placeholder={n === 1 ? "Priya" : "teeth whitening"}
                        onChange={(e) => {
                          const next = [...t.bodyExamples];
                          next[n - 1] = e.target.value;
                          set({ bodyExamples: next });
                        }}
                      />
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
            <div>
              <Label htmlFor="t-foot" hint="optional, 60 characters, no variables">Footer</Label>
              <Input id="t-foot" value={t.footer} disabled={!editable} maxLength={60} placeholder="Smile Dental, Pune" onChange={(e) => set({ footer: e.target.value })} />
            </div>
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label>Buttons (optional, up to 10)</Label>
                {editable && t.buttons.length < 10 ? (
                  <div className="flex gap-1">
                    <Button size="sm" variant="ghost" onClick={() => set({ buttons: [...t.buttons, { type: "QUICK_REPLY", text: "" }] })}><Reply /> Quick reply</Button>
                    <Button size="sm" variant="ghost" onClick={() => set({ buttons: [...t.buttons, { type: "URL", text: "", url: "https://" }] })}><ExternalLink /> Link</Button>
                    <Button size="sm" variant="ghost" onClick={() => set({ buttons: [...t.buttons, { type: "PHONE_NUMBER", text: "Call us", phone: "+91" }] })}><Phone /> Call</Button>
                  </div>
                ) : null}
              </div>
              {t.buttons.map((b, i) => (
                <div key={i} className="flex flex-wrap items-end gap-2 rounded-lg border border-line p-2">
                  <div className="w-40">
                    <Label htmlFor={`t-b${i}`}>{b.type === "QUICK_REPLY" ? "Quick reply" : b.type === "URL" ? "Link button" : "Call button"}</Label>
                    <Input id={`t-b${i}`} value={b.text} maxLength={25} disabled={!editable} onChange={(e) => setButton(i, { ...b, text: e.target.value })} />
                  </div>
                  {b.type === "URL" ? (
                    <>
                      <div className="min-w-48 flex-1">
                        <Label htmlFor={`t-bu${i}`} hint="may end with {{1}}">Link</Label>
                        <Input id={`t-bu${i}`} value={b.url} disabled={!editable} onChange={(e) => setButton(i, { ...b, url: e.target.value.trim() })} />
                        {editable ? <LibraryLinkPicker className="mt-1.5" onLink={(url) => setButton(i, { ...b, url })} ariaLabel={`Link button ${i + 1} to a Library file`} /> : null}
                      </div>
                      {b.url.endsWith("{{1}}") ? (
                        <div className="min-w-48 flex-1">
                          <Label htmlFor={`t-bx${i}`}>Sample link</Label>
                          <Input id={`t-bx${i}`} value={b.example ?? ""} disabled={!editable} placeholder="https://yoursite.in/book/abc" onChange={(e) => setButton(i, { ...b, example: e.target.value.trim() })} />
                        </div>
                      ) : null}
                    </>
                  ) : b.type === "PHONE_NUMBER" ? (
                    <div className="w-48">
                      <Label htmlFor={`t-bp${i}`}>Phone</Label>
                      <Input id={`t-bp${i}`} value={b.phone} disabled={!editable} onChange={(e) => setButton(i, { ...b, phone: e.target.value.replace(/[^\d+]/g, "") })} />
                    </div>
                  ) : null}
                  {editable ? (
                    <button type="button" aria-label="Remove button" className="rounded-md p-2 text-muted hover:text-danger" onClick={() => set({ buttons: t.buttons.filter((_, j) => j !== i) })}>
                      <Trash2 className="size-4" />
                    </button>
                  ) : null}
                </div>
              ))}
            </div>
          </CardBody>
        </Card>
        {editable ? (
          <div className="flex flex-wrap items-center justify-end gap-2">
            {problem ? <p className="mr-auto text-sm text-warning">{problem}</p> : null}
            <Button variant="secondary" disabled={pending || !t.name || !t.body} onClick={() => save(false)}>Save draft</Button>
            <Button disabled={pending || !!problem} onClick={() => save(true)}><Send /> {pending ? "Sending…" : "Submit to Meta"}</Button>
          </div>
        ) : null}
        {canEdit && t.id ? (
          <ActionForm action={deleteTemplateAction.bind(null, subAccountId, t.id)}>
            <SubmitButton variant="ghost" size="sm" className="text-danger" confirm={t.status && t.status !== "draft" ? "Delete this template here and at Meta? Messages using it can't be sent any more." : "Delete this draft template?"}>{t.status && t.status !== "draft" ? "Delete here and at Meta" : "Delete draft"}</SubmitButton>
          </ActionForm>
        ) : null}
      </div>

      <div className="lg:sticky lg:top-6 lg:self-start">
        <p className="mb-2 text-xs font-medium text-muted">Preview (with your samples)</p>
        <div className="rounded-xl bg-[#e5ddd5] p-4">
          <div className="max-w-[280px] rounded-lg rounded-tl-none bg-white p-2.5 text-sm text-[#111] shadow-sm">
            {t.headerText ? <p className="mb-1 font-semibold">{fillTemplate(t.headerText, [t.headerExample])}</p> : null}
            <p className="whitespace-pre-wrap">{fillTemplate(t.body, t.bodyExamples) || "Your message"}</p>
            {t.footer ? <p className="mt-1 text-xs text-[#667781]">{t.footer}</p> : null}
            <p className="mt-0.5 text-right text-[10px] text-[#667781]">12:00</p>
          </div>
          {t.buttons.map((b, i) => (
            <div key={i} className="mt-1 max-w-[280px] rounded-lg bg-white py-2 text-center text-sm font-medium text-[#027eb5] shadow-sm">
              {b.type === "URL" ? <ExternalLink className="mr-1 inline size-3.5" /> : b.type === "PHONE_NUMBER" ? <Phone className="mr-1 inline size-3.5" /> : <Reply className="mr-1 inline size-3.5" />}
              {b.text || "Button"}
            </div>
          ))}
        </div>
        <p className="mt-3 text-xs text-muted">Tip: Utility templates (confirmations, updates) are approved fastest and cost less than Marketing ones. Meta bills conversations to your account.</p>
      </div>
    </div>
  );
}
