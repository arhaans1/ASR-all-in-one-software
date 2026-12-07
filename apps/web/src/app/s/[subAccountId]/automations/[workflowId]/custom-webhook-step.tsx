"use client";

import { CUSTOM_WEBHOOK_METHODS, UPDATABLE_FIELDS, type WorkflowStep } from "@asr/core/workflow-schema";
import { Plus, Trash2 } from "lucide-react";
import { Button, Input, Label, Select, Textarea } from "@/components/ui";

type CustomWebhookStep = Extract<WorkflowStep, { type: "custom_webhook" }>;
type FieldOpt = { id: string; name: string };

const BODY_PLACEHOLDER = {
  json: '{\n  "email": "{{contact.email}}",\n  "name": "{{contact.name}}"\n}',
  form: "email={{contact.email}}&name={{contact.name}}",
  text: "New lead: {{contact.name}} ({{contact.phone}})",
} as const;

/** The "Custom webhook" step's settings: method, address, headers, body, and response values to save. */
export function CustomWebhookEditor({ step: s, contactFields, disabled, onChange }: { step: CustomWebhookStep; contactFields: FieldOpt[]; disabled: boolean; onChange: (p: Partial<CustomWebhookStep>) => void }) {
  const f = (id: string) => `${s.id}-${id}`;
  const setHeader = (i: number, patch: Partial<{ key: string; value: string }>) => onChange({ headers: s.headers.map((h, j) => (j === i ? { ...h, ...patch } : h)) });
  const setSave = (i: number, patch: Partial<{ path: string; field: string }>) => onChange({ saveTo: s.saveTo.map((m, j) => (j === i ? { ...m, ...patch } : m)) });
  const known = (field: string) => field === "" || field in UPDATABLE_FIELDS || contactFields.some((c) => c.id === field);

  return (
    <div className="space-y-4 border-t border-line bg-surface-muted/50 px-5 py-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-28">
          <Label htmlFor={f("method")}>Method</Label>
          <Select id={f("method")} value={s.method} disabled={disabled} onChange={(e) => onChange({ method: e.target.value as CustomWebhookStep["method"] })}>
            {CUSTOM_WEBHOOK_METHODS.map((m) => <option key={m} value={m}>{m}</option>)}
          </Select>
        </div>
        <div className="min-w-0 flex-1">
          <Label htmlFor={f("url")} hint="https; merge fields work">Address</Label>
          <Input id={f("url")} value={s.url} disabled={disabled} maxLength={2000} placeholder="https://api.example.com/v1/leads?email={{contact.email}}" onChange={(e) => onChange({ url: e.target.value.trim() })} />
        </div>
      </div>

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Headers</legend>
        {s.headers.map((h, i) => (
          <div key={i} className="flex flex-wrap items-end gap-2">
            <div className="w-48">
              <Input id={f(`hk${i}`)} aria-label="Header name" value={h.key} disabled={disabled} maxLength={64} placeholder="Authorization" onChange={(e) => setHeader(i, { key: e.target.value.trim() })} />
            </div>
            <div className="min-w-0 flex-1">
              <Input id={f(`hv${i}`)} aria-label="Header value" value={h.value} disabled={disabled} maxLength={2000} placeholder="Bearer …" autoComplete="off" onChange={(e) => setHeader(i, { value: e.target.value })} />
            </div>
            <Button type="button" variant="ghost" size="sm" disabled={disabled} aria-label={`Remove header ${h.key || i + 1}`} onClick={() => onChange({ headers: s.headers.filter((_, j) => j !== i) })}>
              <Trash2 className="size-4" aria-hidden />
            </Button>
          </div>
        ))}
        {s.headers.length < 10 ? (
          <Button type="button" variant="secondary" size="sm" disabled={disabled} onClick={() => onChange({ headers: [...s.headers, { key: "", value: "" }] })}>
            <Plus className="size-4" aria-hidden /> Add header
          </Button>
        ) : null}
        <p className="text-xs text-muted">Header values (an API key, for example) are saved with this automation: anyone who can edit it can see them.</p>
      </fieldset>

      {s.method !== "GET" ? (
        <div className="space-y-2">
          <div className="w-56">
            <Label htmlFor={f("ct")}>Body</Label>
            <Select id={f("ct")} value={s.contentType} disabled={disabled} onChange={(e) => onChange({ contentType: e.target.value as CustomWebhookStep["contentType"] })}>
              <option value="json">JSON</option>
              <option value="form">Form (x-www-form-urlencoded)</option>
              <option value="text">Plain text</option>
            </Select>
          </div>
          <Textarea id={f("body")} aria-label="Body" rows={6} className="font-mono text-xs" value={s.body} disabled={disabled} maxLength={10000} placeholder={BODY_PLACEHOLDER[s.contentType]} onChange={(e) => onChange({ body: e.target.value })} />
          <p className="text-xs text-muted">
            Merge fields work. In JSON, put them inside quotes (&quot;{"{{contact.email}}"}&quot;); quotes and line breaks in the values are escaped for you. In a form body and in the address, values are URL-encoded.
          </p>
        </div>
      ) : null}

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Save from the response</legend>
        {s.saveTo.map((m, i) => (
          <div key={i} className="flex flex-wrap items-end gap-2">
            <div className="w-56">
              <Input id={f(`sp${i}`)} aria-label="Response field" value={m.path} disabled={disabled} maxLength={200} placeholder="data.id" onChange={(e) => setSave(i, { path: e.target.value.trim().toLowerCase() })} />
            </div>
            <span className="pb-2 text-sm text-muted" aria-hidden>→</span>
            <div className="min-w-48">
              <Select id={f(`sf${i}`)} aria-label="Contact field" value={m.field} disabled={disabled} onChange={(e) => setSave(i, { field: e.target.value })}>
                <option value="">Choose a contact field…</option>
                <optgroup label="Contact">
                  {Object.entries(UPDATABLE_FIELDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </optgroup>
                {contactFields.length ? (
                  <optgroup label="Custom fields">
                    {contactFields.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </optgroup>
                ) : null}
                {!known(m.field) ? <option value={m.field}>{m.field} (not found)</option> : null}
              </Select>
            </div>
            <Button type="button" variant="ghost" size="sm" disabled={disabled} aria-label={`Remove saved field ${m.path || i + 1}`} onClick={() => onChange({ saveTo: s.saveTo.filter((_, j) => j !== i) })}>
              <Trash2 className="size-4" aria-hidden />
            </Button>
          </div>
        ))}
        {s.saveTo.length < 10 ? (
          <Button type="button" variant="secondary" size="sm" disabled={disabled} onClick={() => onChange({ saveTo: [...s.saveTo, { path: "", field: "" }] })}>
            <Plus className="size-4" aria-hidden /> Save a value
          </Button>
        ) : null}
        <p className="text-xs text-muted">
          Later steps can use the answer: {"{{webhook_response.http_status}}"} and the JSON&apos;s fields in lower case, with dots for nesting and numbers for lists, e.g. {"{{webhook_response.data.id}}"} or{" "}
          {"{{webhook_response.items.0.name}}"}. A plain-text answer is {"{{webhook_response.body}}"}. Only public https addresses, no redirects, 10 seconds; if it fails, the automation carries on and the activity log says why.
        </p>
      </fieldset>
    </div>
  );
}
