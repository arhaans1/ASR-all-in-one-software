"use client";

import { isHtmlDesign, renderEmailHtml, type EmailDesign } from "@asr/core/email-design";
import type { EmailTemplateChoice } from "@asr/core";
import { BookmarkPlus, LayoutTemplate } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { emailTemplateChoicesAction, saveEmailTemplateAction } from "@/app/email-template-actions";
import { Button, Input, Label } from "@/components/ui";
import { cn } from "@/components/ui/cn";

/**
 * "Start from a template" and "Save as template" above the email designer. Using a template copies its design (and
 * subject, when the email has none yet), so later edits to the template don't change this email.
 */
export function EmailTemplateBar({ subAccountId, design, subject, onPick }: { subAccountId: string; design: EmailDesign; subject?: string; onPick: (design: EmailDesign, subject: string, templateId: string | null) => void }) {
  const [mode, setMode] = useState<"pick" | "save" | null>(null);
  const [choices, setChoices] = useState<EmailTemplateChoice[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [pending, start] = useTransition();

  const openPicker = () => {
    setMode(mode === "pick" ? null : "pick");
    if (choices) return;
    start(async () => {
      const res = await emailTemplateChoicesAction(subAccountId);
      if (res.ok) {
        setChoices(res.data);
        setSelected(res.data[0]?.id ?? null);
      } else toast.error(res.error);
    });
  };
  const save = () =>
    start(async () => {
      const res = await saveEmailTemplateAction(subAccountId, { name, subject: subject ?? "", design });
      if (!res.ok) return void toast.error(res.error);
      toast.success(`Saved "${name.trim()}" to your email templates.`);
      setChoices(null);
      setName("");
      setMode(null);
    });
  const current = choices?.find((c) => c.id === selected) ?? null;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="secondary" onClick={openPicker} aria-expanded={mode === "pick"}>
          <LayoutTemplate /> Start from a template
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => setMode(mode === "save" ? null : "save")} aria-expanded={mode === "save"}>
          <BookmarkPlus /> Save as template
        </Button>
      </div>
      {mode === "save" ? (
        <div className="flex flex-wrap items-end gap-2 rounded-lg border border-line p-3">
          <div className="min-w-0 flex-1">
            <Label htmlFor="tpl-name">Template name</Label>
            <Input id="tpl-name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} placeholder="e.g. Monthly newsletter" autoFocus />
          </div>
          <Button type="button" size="sm" disabled={pending || !name.trim() || (isHtmlDesign(design) ? !design.html.trim() : !design.blocks.length)} onClick={save}>Save template</Button>
        </div>
      ) : null}
      {mode === "pick" ? (
        <div className="rounded-lg border border-line p-3">
          {!choices ? (
            <p className="text-sm text-muted">Loading templates…</p>
          ) : (
            <div className="grid gap-3 md:grid-cols-[minmax(0,220px)_minmax(0,1fr)]">
              <ul className="max-h-80 space-y-1 overflow-y-auto" role="listbox" aria-label="Email templates">
                {choices.map((c) => (
                  <li key={c.id}>
                    <button
                      type="button"
                      role="option"
                      aria-selected={c.id === selected}
                      onClick={() => setSelected(c.id)}
                      className={cn("w-full rounded-md px-2.5 py-1.5 text-left text-sm", c.id === selected ? "bg-brand/10 font-medium text-brand" : "text-ink hover:bg-subtle")}
                    >
                      {c.name}
                      {isHtmlDesign(c.design) ? <span className="ml-1 text-xs text-muted">(HTML)</span> : null}
                      {c.starter ? <span className="ml-1 text-xs text-muted">(starter)</span> : null}
                    </button>
                  </li>
                ))}
              </ul>
              {current ? (
                <div className="space-y-2">
                  <p className="truncate text-xs text-muted">Subject: {current.subject || "(none)"}</p>
                  <iframe title={`Preview of ${current.name}`} sandbox="" srcDoc={renderEmailHtml(current.design, (s) => s, { subject: current.subject })} className="h-72 w-full rounded-md border border-line bg-white" />
                  <div className="flex justify-end">
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => {
                        onPick(current.design, current.subject, current.id.startsWith("starter:") ? null : current.id);
                        setMode(null);
                        toast.success(`Started from "${current.name}".`);
                      }}
                    >
                      Use this template
                    </Button>
                  </div>
                  <p className="text-xs text-muted">This replaces the design you have now.</p>
                </div>
              ) : null}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
