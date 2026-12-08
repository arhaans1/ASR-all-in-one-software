"use client";

import { Sparkles } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button, Card, CardBody, CardHeader } from "@/components/ui";
import { saveSummaryNoteAction, summarizeContactAction } from "./ai-summary-actions";

/**
 * "Summarise with AI": who the contact is, where things stand and a suggested next step, from what the person can see
 * on this contact, written by the account's own AI key. Shown here only; "Save as note" keeps it.
 */
export function AiSummaryCard({ subAccountId, contactId }: { subAccountId: string; contactId: string }) {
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
  return (
    <Card data-testid="ai-summary">
      <CardHeader
        title="AI summary"
        description="Where things stand with this contact and what to do next, from their messages, notes, deals, bookings and orders. Uses your AI key."
        actions={
          <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => void run()}>
            <Sparkles /> {busy ? "Summarising…" : result ? "Refresh" : "Summarise with AI"}
          </Button>
        }
      />
      {result ? (
        <CardBody className="space-y-3 text-sm">
          <div className="whitespace-pre-line text-ink" role="status">
            {result.summary}
          </div>
          {result.nextStep ? (
            <p className="rounded-lg bg-brand/5 px-3 py-2 text-ink">
              <span className="font-medium">Next step: </span>
              {result.nextStep}
            </p>
          ) : null}
          <div className="flex justify-end">
            <Button type="button" size="sm" variant="ghost" disabled={saving || saved} onClick={() => void save()}>
              {saved ? "Saved as a note" : saving ? "Saving…" : "Save as note"}
            </Button>
          </div>
        </CardBody>
      ) : null}
    </Card>
  );
}
