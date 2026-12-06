"use client";

import { Pause, Play, Trash2 } from "lucide-react";
import { useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui";
import type { ActionState } from "@/lib/actions";
import { deleteRecurringAction, pauseRecurringAction } from "../actions";

function useAct() {
  const [pending, start] = useTransition();
  const act = (run: () => Promise<ActionState>) =>
    start(async () => {
      const r = await run();
      if (r?.error) toast.error(r.error);
      else if (r?.message) toast.success(r.message);
    });
  return { pending, act };
}

/** Pause or resume (resuming skips dates missed while paused). */
export function PauseRecurringButton({ subAccountId, id, paused }: { subAccountId: string; id: string; paused: boolean }) {
  const { pending, act } = useAct();
  return (
    <Button variant="ghost" size="sm" disabled={pending} onClick={() => act(() => pauseRecurringAction(subAccountId, id, paused))}>
      {paused ? <Play /> : <Pause />} {paused ? "Resume" : "Pause"}
    </Button>
  );
}

export function DeleteRecurringButton({ subAccountId, id, name }: { subAccountId: string; id: string; name: string }) {
  const { pending, act } = useAct();
  return (
    <Button
      variant="ghost"
      size="sm"
      disabled={pending}
      aria-label={`Remove recurring invoice for ${name}`}
      onClick={() => {
        if (confirm(`Stop and remove the recurring invoice for ${name}? The invoices it made stay.`)) act(() => deleteRecurringAction(subAccountId, id));
      }}
    >
      <Trash2 />
    </Button>
  );
}
