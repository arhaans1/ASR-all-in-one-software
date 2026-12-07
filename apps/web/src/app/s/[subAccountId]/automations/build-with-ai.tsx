"use client";

import { Sparkles } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Button, Label, Textarea } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";
import { buildWorkflowWithAiAction } from "./actions";

const EXAMPLES = [
  "When someone fills the webinar form, send a confirmation email, a WhatsApp reminder a day before and one an hour before, and tag them registered.",
  "When a deal is won, thank the customer by email, wait 7 days and ask for a review.",
  "When someone abandons checkout, WhatsApp them after 1 hour and email them after a day, stopping if they pay.",
];

/**
 * "Build with AI": describe the automation; the account's own AI key drafts the trigger, steps and messages, and it's
 * saved as a draft (off) that opens in the builder to review (docs/AUTOMATIONS-MCP.md "Build with AI").
 */
export function BuildWithAi({ subAccountId, folder }: { subAccountId: string; folder: string | null }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  const build = async () => {
    setBusy(true);
    try {
      const res = await buildWorkflowWithAiAction(subAccountId, { description: text, folder });
      if (!res.ok) return void toast.error(res.error);
      toast.success(`Drafted "${res.data.name}". ${res.data.summary} It's off until you turn it on.`, { duration: 12_000 });
      router.push(`/s/${subAccountId}/automations/${res.data.id}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !busy && setOpen(o)}
      title="Build with AI"
      description="Describe what should happen. Your AI key drafts the trigger, steps and messages; it's saved switched off so you can check it first."
      trigger={
        <Button type="button" variant="secondary">
          <Sparkles /> Build with AI
        </Button>
      }
    >
      <div className="space-y-3">
        <div>
          <Label htmlFor="wf-ai">What should it do?</Label>
          <Textarea id="wf-ai" rows={5} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. When someone books a call, send a confirmation email and a WhatsApp reminder 2 hours before." />
        </div>
        <div className="flex flex-wrap gap-1.5" aria-label="Examples">
          {EXAMPLES.map((e) => (
            <button key={e} type="button" className="rounded-full border border-line px-2.5 py-1 text-left text-xs text-muted hover:bg-surface-muted" onClick={() => setText(e)}>
              {e.length > 70 ? `${e.slice(0, 68)}…` : e}
            </button>
          ))}
        </div>
        <p className="text-xs text-muted">It uses your forms, calendars, products, pipelines and tags, and leaves [placeholders] for links or details it doesn&apos;t know. One AI request from your plan.</p>
        <div className="flex justify-end">
          <Button type="button" disabled={busy || text.trim().length < 10} onClick={() => void build()}>
            {busy ? "Building…" : "Build draft"}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
