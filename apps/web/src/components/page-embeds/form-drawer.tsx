"use client";

import { Loader2, Plus, Trash2 } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "../ui/button";
import { Input, Label, Select, Textarea } from "../ui/form";
import { Sheet } from "../ui/overlay";
import { createFormInPlaceAction, type FormDraftField, type FormEmbedTarget } from "./actions";
import { usePageEmbeds } from "./embeds-context";

const KINDS: { kind: string; label: string; defaultLabel: string }[] = [
  { kind: "full_name", label: "Full name", defaultLabel: "Full name" },
  { kind: "first_name", label: "First name", defaultLabel: "First name" },
  { kind: "last_name", label: "Last name", defaultLabel: "Last name" },
  { kind: "email", label: "Email", defaultLabel: "Email" },
  { kind: "phone", label: "Phone / WhatsApp", defaultLabel: "WhatsApp number" },
  { kind: "company", label: "Company", defaultLabel: "Company" },
  { kind: "text", label: "Short answer", defaultLabel: "Your question" },
  { kind: "textarea", label: "Paragraph", defaultLabel: "Your question" },
  { kind: "select", label: "Dropdown", defaultLabel: "Pick one" },
  { kind: "radio", label: "Single choice", defaultLabel: "Pick one" },
  { kind: "checkboxes", label: "Checkboxes", defaultLabel: "Pick any" },
  { kind: "date", label: "Date", defaultLabel: "Date" },
  { kind: "number", label: "Number", defaultLabel: "Number" },
  { kind: "consent", label: "Consent tick box", defaultLabel: "I agree to be contacted on WhatsApp and email" },
];
const CHOICES = new Set(["select", "radio", "checkboxes"]);
const UTM = ["utm_source", "utm_medium", "utm_campaign"];

type Row = FormDraftField & { key: number; optionsText?: string };
let nextKey = 1;
const row = (kind: string, required = true): Row => ({ key: nextKey++, kind, label: KINDS.find((k) => k.kind === kind)?.defaultLabel ?? kind, required });

/**
 * "Create new form" inside the page builder (docs/FUNNELS.md "Create in place"): fields with labels and required, hidden
 * UTM fields, tags, the button text and what happens after it's sent (the funnel's next step by default). Saving creates
 * the real form (listed under Forms) and puts it on the page where it was asked for (`embed`).
 */
export function FormDrawer({
  open,
  onOpenChange,
  embed,
  title = "Create a new form",
  defaultName = "Sign-up form",
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  embed: FormEmbedTarget | null;
  title?: string;
  defaultName?: string;
  onCreated?: (r: { formId: string; popupHref: string | null }) => void;
}) {
  const embeds = usePageEmbeds();
  const [name, setName] = useState(defaultName);
  const [rows, setRows] = useState<Row[]>(() => [row("full_name"), row("email"), row("phone")]);
  const [utm, setUtm] = useState(false);
  const [tags, setTags] = useState("");
  const [submitLabel, setSubmitLabel] = useState("Continue");
  const [after, setAfter] = useState<"next_step" | "message" | "redirect" | null>(null);
  const [message, setMessage] = useState("Thank you! We'll be in touch soon.");
  const [url, setUrl] = useState("");
  const [busy, start] = useTransition();
  const funnel = embeds?.info?.funnel ?? null;
  const afterChoice = after ?? (funnel?.nextUrl ? "next_step" : "message");

  const set = (key: number, patch: Partial<Row>) => setRows((list) => list.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const save = () =>
    start(async () => {
      if (!embeds) return;
      const fields: FormDraftField[] = rows.map((r) => ({
        kind: r.kind,
        label: r.label?.trim() || undefined,
        required: r.required,
        ...(CHOICES.has(r.kind) ? { options: (r.optionsText ?? "").split(/\n|,/).map((o) => o.trim()).filter(Boolean) } : {}),
      }));
      if (utm) for (const p of UTM) fields.push({ kind: "hidden", label: p, param: p });
      if (!fields.some((f) => f.kind === "email" || f.kind === "phone")) return void toast.error("Add an email or phone field, so each lead becomes a contact.");
      if (!(await embeds.saveFirst())) return;
      const res = await createFormInPlaceAction(embeds.subAccountId, embeds.pageId, {
        name: name.trim() || defaultName,
        fields,
        submitLabel: submitLabel.trim() || undefined,
        tags: tags.split(",").map((t) => t.trim()).filter(Boolean),
        submitAction: afterChoice === "next_step" ? { type: "next_step" } : afterChoice === "redirect" ? { type: "redirect", url: url.trim() } : { type: "message", message: message.trim() || undefined },
        embed,
      });
      if (!res.ok) return void toast.error(res.error);
      toast.success(res.data.note ?? "Form created. It's listed under Forms too.");
      onOpenChange(false);
      onCreated?.(res.data);
      embeds.reload();
    });

  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={title} description="Saved under Forms and placed on this page. Each submission becomes a contact." wide>
      <div className="space-y-5" data-embed-drawer="form">
        <div>
          <Label htmlFor="embed-form-name" hint="for you; visitors don't see it">Form name</Label>
          <Input id="embed-form-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
        </div>

        <div className="space-y-2">
          <Label>Fields</Label>
          {rows.map((r, i) => (
            <div key={r.key} className="space-y-2 rounded-lg border border-line p-3" data-field-row={i}>
              <div className="flex flex-wrap items-center gap-2">
                <Select aria-label="Field type" value={r.kind} onChange={(e) => set(r.key, { kind: e.target.value, label: KINDS.find((k) => k.kind === e.target.value)?.defaultLabel })} className="w-auto">
                  {KINDS.map((k) => (
                    <option key={k.kind} value={k.kind}>
                      {k.label}
                    </option>
                  ))}
                </Select>
                <Input aria-label="Label" value={r.label ?? ""} onChange={(e) => set(r.key, { label: e.target.value })} className="min-w-40 flex-1" />
                <label className="flex items-center gap-1.5 text-sm text-ink">
                  <input type="checkbox" className="size-4 accent-brand" checked={r.required ?? false} onChange={(e) => set(r.key, { required: e.target.checked })} />
                  Required
                </label>
                <button type="button" aria-label="Remove field" onClick={() => setRows((l) => l.filter((x) => x.key !== r.key))} className="rounded p-1 text-muted hover:text-danger">
                  <Trash2 className="size-4" />
                </button>
              </div>
              {CHOICES.has(r.kind) ? (
                <Textarea aria-label="Choices" rows={2} placeholder="One choice per line" value={r.optionsText ?? ""} onChange={(e) => set(r.key, { optionsText: e.target.value })} />
              ) : null}
            </div>
          ))}
          <div className="flex flex-wrap gap-2">
            {[
              ["full_name", "Name"],
              ["email", "Email"],
              ["phone", "WhatsApp"],
              ["text", "Question"],
              ["consent", "Consent"],
            ].map(([kind, label]) => (
              <Button key={kind} type="button" size="sm" variant="secondary" onClick={() => setRows((l) => [...l, row(kind!, kind !== "text")])}>
                <Plus /> {label}
              </Button>
            ))}
          </div>
          <label className="flex items-start gap-2 text-sm text-ink">
            <input type="checkbox" className="mt-0.5 size-4 accent-brand" checked={utm} onChange={(e) => setUtm(e.target.checked)} />
            <span>
              Hidden UTM fields (utm_source, utm_medium, utm_campaign) as answers too
              <span className="block text-xs text-muted">The visitor&apos;s UTMs and ad clicks are saved on the contact either way.</span>
            </span>
          </label>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <Label htmlFor="embed-form-button">Button text</Label>
            <Input id="embed-form-button" value={submitLabel} onChange={(e) => setSubmitLabel(e.target.value)} maxLength={60} />
          </div>
          <div>
            <Label htmlFor="embed-form-tags" hint="comma separated">Tags to add</Label>
            <Input id="embed-form-tags" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="lead, guide" />
          </div>
        </div>

        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-ink">After it&apos;s sent</legend>
          {funnel ? (
            <label className="flex items-start gap-2 text-sm text-ink">
              <input type="radio" name="embed-after" className="mt-0.5 accent-brand" checked={afterChoice === "next_step"} onChange={() => setAfter("next_step")} />
              <span>
                Go to the next step of &ldquo;{funnel.funnelName}&rdquo;
                <span className="block text-xs text-muted">{funnel.nextStepName ? `Now: ${funnel.nextStepName}. It follows the steps if you reorder them.` : "There's no next step yet: it shows the message until you add one."}</span>
              </span>
            </label>
          ) : null}
          <label className="flex items-center gap-2 text-sm text-ink">
            <input type="radio" name="embed-after" className="accent-brand" checked={afterChoice === "message"} onChange={() => setAfter("message")} />
            Show a message
          </label>
          {afterChoice === "message" ? <Textarea aria-label="Message" rows={2} value={message} onChange={(e) => setMessage(e.target.value)} /> : null}
          <label className="flex items-center gap-2 text-sm text-ink">
            <input type="radio" name="embed-after" className="accent-brand" checked={afterChoice === "redirect"} onChange={() => setAfter("redirect")} />
            Go to a link
          </label>
          {afterChoice === "redirect" ? <Input aria-label="Link" type="url" placeholder="https://…" value={url} onChange={(e) => setUrl(e.target.value)} /> : null}
        </fieldset>

        <div className="flex justify-end gap-2 border-t border-line pt-4">
          <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="button" onClick={save} disabled={busy || !embeds} data-embed-save>
            {busy ? <Loader2 className="animate-spin" /> : null} Save form
          </Button>
        </div>
      </div>
    </Sheet>
  );
}
