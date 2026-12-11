"use client";

import { Check, Copy, Loader2, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button, Input, Label } from "@/components/ui";
import { inboundWebhookAction, regenerateInboundWebhookAction } from "../actions";

type Info = { url: string | null; sample: Record<string, string> | null; receivedAt: string | null };

/**
 * The "Inbound webhook" trigger's panel: the workflow's own URL (after the first save), a sample request, and the
 * fields of the last request it received, each with the {{webhook.…}} tag to use in the steps.
 */
export function InboundWebhookPanel({ subAccountId, workflowId, canEdit, savedTick, dirty }: { subAccountId: string; workflowId: string; canEdit: boolean; savedTick: number; dirty: boolean }) {
  const [info, setInfo] = useState<Info | null>(null);
  const [loading, start] = useTransition();
  const [copied, setCopied] = useState<string | null>(null);

  const load = useCallback(
    (quiet = true) =>
      start(async () => {
        const res = await inboundWebhookAction(subAccountId, workflowId);
        if (!res.ok) return void toast.error(res.error);
        setInfo(res.data);
        if (!quiet) toast.success(res.data.receivedAt ? "Loaded the last request." : "Nothing received yet.");
      }),
    [subAccountId, workflowId],
  );
  useEffect(() => load(), [load, savedTick]);

  const copy = (text: string, what: string) => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(what);
      setTimeout(() => setCopied(null), 1500);
    });
  };
  const regenerate = () => {
    if (!confirm("Make a new URL? The current one stops working at once, so update it wherever you pasted it.")) return;
    start(async () => {
      const res = await regenerateInboundWebhookAction(subAccountId, workflowId);
      if (!res.ok) return void toast.error(res.error);
      setInfo((i) => ({ sample: i?.sample ?? null, receivedAt: i?.receivedAt ?? null, url: res.data.url }));
      toast.success("New webhook URL made.");
    });
  };

  if (!info) return <p className="flex items-center gap-2 text-xs text-muted"><Loader2 className="h-3 w-3 animate-spin" /> Loading the webhook URL…</p>;
  if (!info.url) return <p className="text-xs text-muted">{dirty ? "Save the automation" : "Save the automation with this trigger"} to get its webhook URL.</p>;

  const sample = `curl -X POST '${info.url}' \\\n  -H 'Content-Type: application/json' \\\n  -d '{"email":"asha@example.com","name":"Asha Rao","phone":"+919876543210","city":"Pune"}'`;
  const fields = Object.entries(info.sample ?? {});
  return (
    <div className="space-y-3">
      <div>
        <Label htmlFor="inbound-url">Webhook URL</Label>
        <div className="flex gap-2">
          <Input id="inbound-url" readOnly value={info.url} onFocus={(e) => e.currentTarget.select()} className="font-mono text-xs" />
          <Button type="button" variant="secondary" onClick={() => copy(info.url!, "url")} aria-label="Copy webhook URL">
            {copied === "url" ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
          </Button>
        </div>
        <p className="mt-1 text-xs text-muted">
          Send a POST with JSON or form fields from Zapier, Make, Pabbly, your website or another CRM. Include an email or phone so the contact can be found or created; fields named like one of your contact fields fill it. Keep the URL private: anyone with it can add contacts.
        </p>
      </div>
      <details className="text-xs">
        <summary className="cursor-pointer text-muted">Sample request</summary>
        <pre className="mt-2 overflow-x-auto rounded-md bg-surface-muted p-2 font-mono text-[11px]">{sample}</pre>
      </details>
      <div>
        <div className="flex items-center justify-between">
          <span className="text-sm font-medium text-ink">Last request</span>
          <Button type="button" size="sm" variant="ghost" onClick={() => load(false)} disabled={loading}>
            {loading ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />} Refresh
          </Button>
        </div>
        {fields.length ? (
          <>
            <p className="mb-1 text-xs text-muted">Received {new Date(info.receivedAt!).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}. Click a tag to copy it into a step.</p>
            <ul className="max-h-56 divide-y divide-line overflow-y-auto rounded-md border border-line text-xs">
              {fields.map(([k, v]) => (
                <li key={k} className="flex items-center gap-2 px-2 py-1">
                  <button type="button" className="shrink-0 font-mono text-brand hover:underline" onClick={() => copy(`{{webhook.${k}}}`, k)}>
                    {copied === k ? "Copied" : `{{webhook.${k}}}`}
                  </button>
                  <span className="truncate text-muted">{v}</span>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="text-xs text-muted">Nothing received yet. Send a test request (it is saved here even while the automation is off), then click Refresh.</p>
        )}
      </div>
      {canEdit ? (
        <Button type="button" size="sm" variant="ghost" onClick={regenerate} disabled={loading}>
          Make a new URL
        </Button>
      ) : null}
    </div>
  );
}
