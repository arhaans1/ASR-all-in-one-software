"use client";

import { Check, Copy, Loader2, ThumbsDown } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { correctVerdictAction } from "@/app/s/[subAccountId]/forms/actions";
import { Button, Label, Textarea } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";
import { MAX_AI_CORRECTION_REASON } from "@asr/core/form-schema";

type Right = "approved" | "rejected";

/** What the two choices say, here and in the form's training section. */
export function RightCallFields({ name, value, onChange, reason, onReason }: { name: string; value: Right; onChange: (v: Right) => void; reason: string; onReason: (v: string) => void }) {
  const id = useId();
  return (
    <>
      <fieldset className="space-y-1">
        <legend className="mb-1 text-sm font-medium text-ink">What was the right call?</legend>
        {([["approved", "Approve: this is a good lead"], ["rejected", "Reject: this isn't the right lead"]] as const).map(([v, label]) => (
          <label key={v} className="flex min-h-9 items-center gap-2 text-sm text-ink">
            <input type="radio" name={name} checked={value === v} onChange={() => onChange(v)} /> {label}
          </label>
        ))}
      </fieldset>
      <div>
        <Label htmlFor={id}>Why? (a short reason)</Label>
        <Textarea id={id} rows={3} maxLength={MAX_AI_CORRECTION_REASON} value={reason} onChange={(e) => onReason(e.target.value)} placeholder="Example: They run a small clinic, but they already spend on ads, so they're a good fit." />
      </div>
    </>
  );
}

/** "Wrong call" on an AI verdict (docs/FORMS.md "AI qualification training"): the AI learns from it on this form. */
export function WrongCallButton({ subAccountId, formId, submissionId, aiCheck, saved }: { subAccountId: string; formId: string; submissionId: string; aiCheck: string; saved?: { shouldBe: Right; reason: string } | null }) {
  const router = useRouter();
  const group = useId();
  const [open, setOpen] = useState(false);
  const [right, setRight] = useState<Right>(saved?.shouldBe ?? (aiCheck === "rejected" ? "approved" : "rejected"));
  const [reason, setReason] = useState(saved?.reason ?? "");
  const [apply, setApply] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  // Right after saving, before the page's fresh copy arrives (a slow or dropped refresh left it on "Wrong call").
  const [corrected, setCorrected] = useState(!!saved);
  const [pending, start] = useTransition();
  // Nothing to change when the lead already stands where the team wants them ("skipped" went through like a pass).
  const changes = right === "approved" ? aiCheck === "rejected" : aiCheck !== "rejected";
  const save = () =>
    start(async () => {
      const res = await correctVerdictAction(subAccountId, formId, submissionId, { shouldBe: right, reason, apply: apply && changes });
      if (!res.ok) return void toast.error(res.error);
      setCorrected(true);
      const sent = res.data.approved;
      if (sent?.link && sent.email !== "sent") return setLink(sent.link);
      toast.success(
        sent ? (sent.email === "sent" ? "Thanks, the AI will learn from this. We emailed them their next step." : "Thanks, the AI will learn from this. They're approved, but we couldn't email them.") : apply && changes ? "Thanks, the AI will learn from this. This lead is now rejected." : "Thanks, the AI will learn from this.",
      );
      setOpen(false);
      router.refresh();
    });
  const close = (next: boolean) => {
    if (!next && link) {
      setLink(null);
      router.refresh();
    }
    setOpen(next);
  };
  return (
    <>
      <Button type="button" size="sm" variant="secondary" onClick={() => setOpen(true)}>
        {corrected ? <Check className="size-4" /> : <ThumbsDown className="size-4" />} {corrected ? "Corrected" : "Wrong call"}
      </Button>
      <Dialog open={open} onOpenChange={close} title={link ? "Approved" : "Was this the wrong call?"} description={link ? undefined : "Tell the AI what it should have said. It uses your corrections the next time someone fills in this form."}>
        {link ? (
          <>
            <p className="text-sm text-muted">We couldn&apos;t email this person. Send them this link yourself, so they can take the next step. It&apos;s only for them.</p>
            <p className="mt-3 rounded-lg border border-line bg-surface-2 p-3 text-xs break-all text-ink">{link}</p>
            <div className="mt-4 flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => close(false)}>Close</Button>
              <Button type="button" onClick={() => void navigator.clipboard.writeText(link).then(() => toast.success("Link copied."))}><Copy className="size-4" /> Copy link</Button>
            </div>
          </>
        ) : (
          <div className="space-y-4">
            <RightCallFields name={group} value={right} onChange={setRight} reason={reason} onReason={setReason} />
            {changes ? (
              <label className="flex items-start gap-2 text-sm text-ink">
                <input type="checkbox" className="mt-0.5" checked={apply} onChange={(e) => setApply(e.target.checked)} />
                <span>
                  {right === "approved" ? "Also approve this lead now" : "Also reject this lead now"}
                  <span className="block text-muted">
                    {right === "approved" ? "They're emailed their next step, like Approve anyway." : "They get the ai-rejected tag, your “rejected by AI” automations start and they can't book any more. They aren't told."}
                  </span>
                </span>
              </label>
            ) : null}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
              <Button type="button" onClick={save} disabled={pending || !reason.trim()}>{pending ? <Loader2 className="size-4 animate-spin" /> : null} Save</Button>
            </div>
          </div>
        )}
      </Dialog>
    </>
  );
}
