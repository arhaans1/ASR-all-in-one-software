"use client";

import { RotateCcw, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { cancelJobAction, reviseJobAction } from "@/app/generator-actions";
import { Button, Textarea } from "@/components/ui";

/** Revise (free-text feedback; re-runs from the last accepted point) or cancel. */
export function JobActions({ subAccountId, jobId, status, cancelOnly }: { subAccountId: string; jobId: string; status: string; cancelOnly?: boolean }) {
  const [feedback, setFeedback] = useState("");
  const [busy, start] = useTransition();
  const router = useRouter();
  const canRevise = !cancelOnly && ["needs_review", "completed", "failed"].includes(status);
  const canCancel = ["queued", "running", "revising", "needs_review"].includes(status);
  return (
    <div className="space-y-2 border-t border-line pt-3">
      {canRevise ? (
        <>
          <Textarea aria-label="What to change" rows={3} value={feedback} onChange={(e) => setFeedback(e.target.value)} placeholder="What should change? e.g. Make the hero punchier and add the guarantee earlier." />
          <Button
            size="sm"
            disabled={busy || !feedback.trim()}
            onClick={() =>
              start(async () => {
                const res = await reviseJobAction(subAccountId, jobId, feedback);
                if (!res.ok) return void toast.error(res.error);
                setFeedback("");
                router.refresh();
              })
            }
          >
            <RotateCcw /> Revise
          </Button>
        </>
      ) : null}
      {canCancel ? (
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() =>
            start(async () => {
              const res = await cancelJobAction(subAccountId, jobId);
              if (!res.ok) return void toast.error(res.error);
              router.refresh();
            })
          }
        >
          <X /> Cancel
        </Button>
      ) : null}
    </div>
  );
}
