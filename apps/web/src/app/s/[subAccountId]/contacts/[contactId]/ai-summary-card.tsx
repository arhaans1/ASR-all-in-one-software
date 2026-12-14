"use client";

import { RefreshCw, Sparkles, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui";
import { zoneTime } from "@/lib/zone-time";
import { saveSummaryNoteAction, summarizeContactAction } from "./ai-summary-actions";

/**
 * "Summarise with AI": who the contact is, where things stand and a suggested next step, from what the person can see
 * on this contact, written by the account's own AI key. Shown here only; "Save as note" keeps it.
 */
export function AiSummaryCard({ subAccountId, contactId, tz }: { subAccountId: string; contactId: string; tz?: string }) {
  const [hidden, setHidden] = useState(false);
  const [at, setAt] = useState<Date | null>(null);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [result, setResult] = useState<{ summary: string; nextStep: string } | null>(null);
  const run = async () => {
    setBusy(true);
    try {
      const res = await summarizeContactAction(subAccountId, contactId);
      if (!res.ok) return void toast.error(res.error);
      setResult(res.data);
      setAt(new Date());
      setSaved(false);
    } finally {
      setBusy(false);
    }
  };
  const save = async () => {
    if (!result) return;
    setSaving(true);
    try {
      const body = `AI summary\n${result.summary}${result.nextStep ? `\n\nNext step: ${result.nextStep}` : ""}`;
      const res = await saveSummaryNoteAction(subAccountId, contactId, body);
      if (!res.ok) return void toast.error(res.error);
      setSaved(true);
      toast.success("Saved as a note.");
    } finally {
      setSaving(false);
    }
  };
  if (hidden) return null;
  return (
    <section data-testid="ai-summary" className="rounded-xl border border-brand/20 bg-gradient-to-br from-brand-soft/70 to-surface px-4 py-3 shadow-xs">
      <div className="flex items-center gap-2">
        <Sparkles className="size-4 shrink-0 text-brand" aria-hidden />
        <h2 className="min-w-0 flex-1 truncate text-sm">
          <span className="font-semibold text-ink">Catch-up</span>
          <span className="text-muted">{at ? ` · generated ${zoneTime(at, tz ?? null, { hour: "numeric", minute: "2-digit" })}` : " · AI summary"}</span>
        </h2>
        {result ? (
          <Button type="button" size="icon" variant="ghost" disabled={busy} onClick={() => void run()} aria-label="Refresh the catch-up" title="Refresh">
            <RefreshCw className={busy ? "animate-spin" : undefined} />
          </Button>
        ) : (
          <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => void run()}>
            {busy ? "Summarising…" : "Summarise with AI"}
          </Button>
        )}
        <Button type="button" size="icon" variant="ghost" onClick={() => setHidden(true)} aria-label="Hide the catch-up" title="Hide">
          <X />
        </Button>
      </div>
      {result ? (
        <div className="mt-2 space-y-2.5 text-sm">
          <div className="whitespace-pre-line text-ink" role="status">
            {result.summary}
          </div>
          {result.nextStep ? (
            <p className="rounded-lg bg-surface/70 px-3 py-2 text-ink ring-1 ring-brand/15">
              <span className="font-medium">Next step: </span>
              {result.nextStep}
            </p>
          ) : null}
          <div className="flex justify-end">
            <Button type="button" size="sm" variant="ghost" disabled={saving || saved} onClick={() => void save()}>
              {saved ? "Saved as a note" : saving ? "Saving…" : "Save as note"}
            </Button>
          </div>
        </div>
      ) : (
        <p className="mt-1 text-xs text-muted">Where things stand and what to do next, from their messages, notes, deals, bookings and orders. Uses your AI key.</p>
      )}
    </section>
  );
}
