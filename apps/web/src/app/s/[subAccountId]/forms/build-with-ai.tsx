"use client";

import { Sparkles } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Button, Label, Textarea } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";
import { buildFormWithAiAction } from "./actions";

const EXAMPLES = [
  "A free consultation request for a dental clinic: name, WhatsApp number, email, the treatment they want and the best time to call.",
  "A 5-question assessment that scores how ready someone is to start a home bakery, with Hot, Warm and Cold outcomes.",
  "A webinar registration with name, email and phone, and a tick box to get reminders on WhatsApp.",
];

/**
 * "Build with AI": describe the form; the account's own AI key drafts the questions and settings, the form builder's
 * checks run on it, and it opens in the form builder to review (docs/FORMS.md "Build with AI").
 */
export function BuildFormWithAi({ subAccountId }: { subAccountId: string }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  const build = async () => {
    setBusy(true);
    try {
      const res = await buildFormWithAiAction(subAccountId, { description: text });
      if (!res.ok) return void toast.error(res.error);
      toast.success(`Built "${res.data.name}". ${res.data.summary}`, { duration: 12_000 });
      router.push(`/s/${subAccountId}/forms/${res.data.id}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !busy && setOpen(o)}
      title="Build a form with AI"
      description="Describe the form. Your AI key drafts the questions, choices and thank-you message; it opens in the builder to check before you add it to a page."
      trigger={
        <Button type="button" variant="secondary">
          <Sparkles /> Build with AI
        </Button>
      }
    >
      <div className="space-y-3">
        <div>
          <Label htmlFor="form-ai">What should the form ask?</Label>
          <Textarea id="form-ai" rows={5} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. A course enquiry form: name, WhatsApp number, email, which course and their budget." />
        </div>
        <div className="flex flex-wrap gap-1.5" aria-label="Examples">
          {EXAMPLES.map((e) => (
            <button key={e} type="button" className="rounded-full border border-line px-2.5 py-1 text-left text-xs text-muted hover:bg-surface-muted" onClick={() => setText(e)}>
              {e.length > 70 ? `${e.slice(0, 68)}…` : e}
            </button>
          ))}
        </div>
        <p className="text-xs text-muted">It uses your contact custom fields where a question matches one, and leaves [placeholders] for details it doesn&apos;t know. One AI request from your plan.</p>
        <div className="flex justify-end">
          <Button type="button" disabled={busy || text.trim().length < 10} onClick={() => void build()}>
            {busy ? "Building…" : "Build form"}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
