"use client";

import { BarChart3, Check, MessageSquare, RotateCcw, Trash2, Unplug, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button, Textarea } from "@/components/ui";
import { ConfirmButton } from "@/components/confirm-button";
import { decideSocialPostAction, deleteSocialPostAction, refreshSocialInsightsAction, removeSocialAccountAction, retrySocialPostAction, turnOnSocialWebhooksAction } from "./actions";

type Result = { ok: true } | { error: string };

function useRun() {
  const router = useRouter();
  const [busy, start] = useTransition();
  const run = (fn: () => Promise<Result>, ok: string, then?: () => void) =>
    start(async () => {
      const r = await fn();
      if ("error" in r) return void toast.error(r.error);
      toast.success(ok);
      if (then) then();
      else router.refresh();
    });
  return { busy, run, router };
}

/** Approve, or reject with a note (the note goes to whoever sent it). */
export function ApprovalButtons({ subAccountId, postId, override }: { subAccountId: string; postId: string; override: boolean }) {
  const { busy, run } = useRun();
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState("");
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={busy} onClick={() => run(() => decideSocialPostAction(subAccountId, postId, "approve", null), override ? "Approved (override recorded)." : "Approved. It will go out as scheduled.")}>
          <Check /> {override ? "Approve (agency override)" : "Approve"}
        </Button>
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => setRejecting((v) => !v)}>
          <X /> Ask for changes
        </Button>
      </div>
      {rejecting ? (
        <div className="space-y-2">
          <Textarea aria-label="What should change?" rows={3} value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} placeholder="What should change?" />
          <Button size="sm" variant="danger" disabled={busy || !note.trim()} onClick={() => run(() => decideSocialPostAction(subAccountId, postId, "reject", note.trim()), "Sent back with your note.")}>
            Send back
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export function RetryButton({ subAccountId, postId }: { subAccountId: string; postId: string }) {
  const { busy, run } = useRun();
  return (
    <Button size="sm" disabled={busy} onClick={() => run(() => retrySocialPostAction(subAccountId, postId), "Trying again now.")}>
      <RotateCcw /> Retry failed accounts
    </Button>
  );
}

export function DeletePostButton({ subAccountId, postId }: { subAccountId: string; postId: string }) {
  const { busy, run, router } = useRun();
  return (
    <ConfirmButton
      disabled={busy}
      title="Delete this post?"
      description="It's removed from the planner. Anything already published stays on Facebook and Instagram."
      confirmLabel="Delete"
      onConfirm={() => run(() => deleteSocialPostAction(subAccountId, postId), "Deleted.", () => router.push(`/s/${subAccountId}/social`))}
    >
      <Trash2 /> Delete
    </ConfirmButton>
  );
}

export function RemoveAccountButton({ subAccountId, accountId, name }: { subAccountId: string; accountId: string; name: string }) {
  const { busy, run } = useRun();
  return (
    <ConfirmButton
      disabled={busy}
      title={`Disconnect ${name}?`}
      description="Posts waiting to go out to it are removed from those posts. You can connect it again later."
      confirmLabel="Disconnect"
      onConfirm={() => run(() => removeSocialAccountAction(subAccountId, accountId), "Disconnected.")}
    >
      <Unplug /> Disconnect
    </ConfirmButton>
  );
}

/** Subscribes the Pages to comments and messages (all accounts, or one). */
export function TurnOnWebhooksButton({ subAccountId, accountIds, label }: { subAccountId: string; accountIds: string[] | null; label?: string }) {
  const { busy, run } = useRun();
  return (
    <Button size="sm" variant="secondary" disabled={busy} onClick={() => run(() => turnOnSocialWebhooksAction(subAccountId, accountIds), "Comments and messages are on.")}>
      <MessageSquare /> {label ?? "Turn on comments and messages"}
    </Button>
  );
}

export function RefreshInsightsButton({ subAccountId, postId }: { subAccountId: string; postId: string }) {
  const { busy, run } = useRun();
  return (
    <Button size="sm" variant="secondary" disabled={busy} onClick={() => run(() => refreshSocialInsightsAction(subAccountId, postId), "Numbers updated.")}>
      <BarChart3 /> Refresh numbers
    </Button>
  );
}
