"use client";

import { Check, Copy, Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";
import { approveSubmissionAction } from "../../../actions";

/** "Approve anyway" (docs/FORMS.md "AI answer check"): lets a rejected lead through and sends them their next step. */
export function ApproveAnywayButton({ subAccountId, formId, submissionId }: { subAccountId: string; formId: string; submissionId: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  /** The email couldn't go: the team sends the link themselves. */
  const [link, setLink] = useState<string | null>(null);
  const approve = () =>
    start(async () => {
      const res = await approveSubmissionAction(subAccountId, formId, submissionId);
      if (!res.ok) return void toast.error(res.error);
      if (res.data.email === "sent") toast.success(res.data.link ? "Approved. We emailed them their next step." : "Approved. We emailed them the good news.");
      else if (res.data.link) return setLink(res.data.link);
      else toast.success("Approved. We couldn't email them, so please get in touch yourself.");
      router.refresh();
    });
  const close = () => {
    setLink(null);
    router.refresh();
  };
  return (
    <>
      <Button type="button" size="sm" onClick={approve} disabled={pending}>
        {pending ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />} Approve anyway
      </Button>
      <Dialog open={link !== null} onOpenChange={(open) => !open && close()} title="Approved">
        <p className="text-sm text-muted">We couldn&apos;t email this person. Send them this link yourself, so they can take the next step. It&apos;s only for them.</p>
        <p className="mt-3 rounded-lg border border-line bg-surface-2 p-3 text-xs break-all text-ink">{link}</p>
        <div className="mt-4 flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={close}>Close</Button>
          <Button type="button" onClick={() => void navigator.clipboard.writeText(link ?? "").then(() => toast.success("Link copied."))}>
            <Copy className="size-4" /> Copy link
          </Button>
        </div>
      </Dialog>
    </>
  );
}
